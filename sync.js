'use strict';

/* =========================================================================
   Sauvegarde en ligne chiffrée de bout en bout (Supabase).

   - Connexion : code à usage unique reçu par e-mail (pas de mot de passe).
   - Chiffrement : une clé AES-GCM 256 bits est dérivée de ta phrase secrète
     (PBKDF2-SHA-256, 600 000 itérations, sel aléatoire). Tout est chiffré sur
     le téléphone avant l'envoi : Supabase ne stocke que des données illisibles.
   - La clé (non exportable) est gardée dans IndexedDB : la phrase secrète
     n'est demandée qu'une fois par appareil, et n'est jamais enregistrée.

   Ce fichier est chargé avant app.js et n'utilise `App` qu'à l'exécution.
   ========================================================================= */

const Sync = (() => {
  const CFG_KEY = 'hard75.sync.cfg';
  const DONE_KEY = 'hard75.sync.done';
  const ITERATIONS = 600000;
  const enc = new TextEncoder(), dec = new TextDecoder();

  let client = null, user = null, key = null, salt = null;
  let stage = 'off';        // off | email | code | create | unlock | ready
  let pendingEmail = '';
  let draft = { url: '', key: '' };
  let status = { kind: 'idle', msg: '', at: null }; // idle | syncing | ok | error
  let timer = null, running = null, again = false;

  /* ---------- Configuration ---------- */
  function config() {
    const c = window.HARD75_CONFIG || {};
    if (c.supabaseUrl && c.supabaseAnonKey) return { url: c.supabaseUrl, key: c.supabaseAnonKey, fixed: true };
    try { const s = JSON.parse(localStorage.getItem(CFG_KEY)); if (s && s.url && s.key) return { ...s, fixed: false }; } catch { /* rien */ }
    return null;
  }

  /* ---------- Base64 ---------- */
  const b64 = bytes => {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  };
  const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

  /* ---------- Chiffrement ---------- */
  async function deriveKey(pass, saltBytes) {
    const base = await crypto.subtle.importKey('raw', enc.encode(pass.normalize('NFKC')), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt: saltBytes, iterations: ITERATIONS, hash: 'SHA-256' },
      base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  // Format : [version=1][IV 12 octets][texte chiffré + tag]. Le libellé (AAD) lie
  // chaque bloc à son usage : on ne peut pas faire passer une photo pour une autre.
  async function encrypt(bytes, label, k = key) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(label) }, k, bytes));
    const out = new Uint8Array(13 + ct.length);
    out[0] = 1; out.set(iv, 1); out.set(ct, 13);
    return out;
  }
  async function decrypt(bytes, label, k = key) {
    if (bytes[0] !== 1) throw new Error('format');
    return new Uint8Array(await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: bytes.subarray(1, 13), additionalData: enc.encode(label) }, k, bytes.subarray(13)));
  }

  /* ---------- Clé gardée sur l'appareil ---------- */
  const KeyStore = (() => {
    let dbp;
    const db = () => dbp ||= new Promise((res, rej) => {
      const r = indexedDB.open('hard75-keys', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('keys');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    const tx = async (mode, fn) => {
      const d = await db();
      return new Promise((res, rej) => {
        const t = d.transaction('keys', mode);
        const req = fn(t.objectStore('keys'));
        t.oncomplete = () => res(req && req.result);
        t.onerror = () => rej(t.error);
      });
    };
    return {
      get: () => tx('readonly', s => s.get('vault')),
      put: v => tx('readwrite', s => s.put(v, 'vault')),
      clear: () => tx('readwrite', s => s.delete('vault')),
    };
  })();

  /* ---------- Démarrage & connexion ---------- */
  async function init() {
    const cfg = config();
    if (!cfg || !window.supabase) { stage = 'off'; return; }
    try {
      client = window.supabase.createClient(cfg.url, cfg.key, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, storageKey: 'hard75.auth' },
      });
    } catch {
      stage = 'off'; status = { kind: 'error', msg: 'Adresse ou clé Supabase invalide.' };
      return;
    }
    client.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_IN' && session) {
        // Différé : ne jamais appeler Supabase depuis ce rappel (risque de blocage).
        setTimeout(() => { if (!user || user.id !== session.user.id) afterLogin(session.user); }, 0);
      } else if (event === 'SIGNED_OUT') {
        user = null; key = null; stage = 'email'; refresh();
      }
    });
    const { data } = await client.auth.getSession();
    if (data.session) await afterLogin(data.session.user);
    else { stage = 'email'; refresh(); }
  }

  async function afterLogin(u) {
    user = u;
    try {
      const stored = await KeyStore.get();
      if (stored && stored.userId === user.id) {
        key = stored.key; salt = unb64(stored.salt);
        stage = 'ready'; refresh();
        schedule(0);
        return;
      }
      const { data: row, error } = await client.from('vault').select('salt').eq('user_id', user.id).maybeSingle();
      if (error) throw error;
      stage = row ? 'unlock' : 'create';
    } catch (err) {
      stage = 'unlock';
      status = { kind: 'error', msg: humanize(err) };
    }
    refresh(true);
  }

  async function sendCode(email) {
    const redirect = location.origin + location.pathname;
    const { error } = await client.auth.signInWithOtp({ email, options: { shouldCreateUser: true, emailRedirectTo: redirect } });
    if (error) throw error;
    pendingEmail = email;
    stage = 'code';
    refresh(true);
  }

  async function verifyCode(code) {
    const { data, error } = await client.auth.verifyOtp({ email: pendingEmail, token: code, type: 'email' });
    if (error) throw error;
    await afterLogin(data.user);
  }

  async function createVault(pass) {
    salt = crypto.getRandomValues(new Uint8Array(16));
    key = await deriveKey(pass, salt);
    await KeyStore.put({ userId: user.id, key, salt: b64(salt) });
    stage = 'ready';
    localStorage.setItem(DONE_KEY, user.id);
    refresh(true);
    await sync();
  }

  async function unlock(pass) {
    const { data: row, error } = await client.from('vault').select('salt,data').eq('user_id', user.id).single();
    if (error) throw error;
    const s = unb64(row.salt);
    const k = await deriveKey(pass, s);
    try { await decrypt(unb64(row.data), 'state', k); }
    catch { throw new Error('wrong-pass'); }
    key = k; salt = s;
    await KeyStore.put({ userId: user.id, key, salt: row.salt });
    stage = 'ready';
    refresh(true);
    await sync();
  }

  async function logout() {
    clearTimeout(timer);
    await KeyStore.clear().catch(() => {});
    localStorage.removeItem(DONE_KEY);
    if (client) await client.auth.signOut().catch(() => {});
    user = null; key = null; salt = null;
    stage = client ? 'email' : 'off';
    status = { kind: 'idle', msg: '', at: null };
    refresh(true);
  }

  /** Efface tout ce qui est en ligne (données + photos) pour ce compte. */
  async function deleteRemote() {
    if (!client || !user) return;
    const files = await listPhotos();
    if (files.length) await client.storage.from('photos').remove(files.map(f => `${user.id}/${f.name}`));
    await client.from('vault').delete().eq('user_id', user.id);
    await logout();
  }

  /* ---------- Synchronisation ---------- */
  function schedule(delay = 2500) {
    if (stage !== 'ready') return;
    clearTimeout(timer);
    timer = setTimeout(sync, delay);
  }

  async function sync() {
    if (stage !== 'ready') return;
    if (running) { again = true; return running; }
    running = (async () => {
      do { again = false; await syncOnce(); } while (again);
    })().finally(() => { running = null; });
    return running;
  }

  async function syncOnce() {
    setStatus('syncing');
    try {
      const { data: row, error } = await client.from('vault').select('data').eq('user_id', user.id).maybeSingle();
      if (error) throw error;

      let remoteJSON = null;
      if (row) {
        const remote = JSON.parse(dec.decode(await decrypt(unb64(row.data), 'state')));
        // Premier passage sur cet appareil : on reprend le challenge enregistré en ligne.
        const first = localStorage.getItem(DONE_KEY) !== user.id;
        App.applyRemote(remote, first);
        remoteJSON = JSON.stringify(remote);
      }
      localStorage.setItem(DONE_KEY, user.id);

      const state = App.getState();
      const json = JSON.stringify(state);
      if (json !== remoteJSON) {
        const data = b64(await encrypt(enc.encode(json), 'state'));
        const { error: e2 } = await client.from('vault')
          .upsert({ user_id: user.id, salt: b64(salt), data, updated_at: new Date().toISOString() });
        if (e2) throw e2;
      }

      await syncPhotos(App.getState());
      setStatus('ok');
    } catch (err) {
      setStatus('error', humanize(err));
    }
  }

  async function listPhotos() {
    const out = [];
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await client.storage.from('photos').list(user.id, { limit: 1000, offset });
      if (error) throw error;
      out.push(...data.filter(f => f.name.endsWith('.bin')));
      if (data.length < 1000) return out;
    }
  }

  // Une photo = un fichier « AAAA-MM-JJ_version.bin » chiffré. La version change
  // à chaque nouvelle photo pour ce jour-là.
  async function syncPhotos(state) {
    const bucket = client.storage.from('photos');
    const remote = new Map();
    for (const f of await listPhotos()) {
      const m = f.name.match(/^(\d{4}-\d{2}-\d{2})_(\d+)\.bin$/);
      if (m) (remote.get(m[1]) || remote.set(m[1], []).get(m[1])).push({ name: f.name, v: +m[2] });
    }
    const local = new Set(await App.PhotoDB.keys());
    const toRemove = [];
    let changed = false;

    for (const [date, day] of Object.entries(state.days)) {
      if (!day.photo) continue;
      const v = day.photo === true ? 1 : day.photo;
      const files = remote.get(date) || [];
      const same = files.find(f => f.v === v);
      if (same) {
        if (!local.has(date)) {
          const { data: blob, error } = await bucket.download(`${user.id}/${same.name}`);
          if (error) throw error;
          const plain = await decrypt(new Uint8Array(await blob.arrayBuffer()), `photo:${date}:${v}`);
          await App.PhotoDB.put(date, new Blob([plain], { type: 'image/jpeg' }));
          App.dropURL(date);
          changed = true;
        }
      } else if (local.has(date)) {
        const blob = await App.PhotoDB.get(date);
        const cipher = await encrypt(new Uint8Array(await blob.arrayBuffer()), `photo:${date}:${v}`);
        const { error } = await bucket.upload(`${user.id}/${date}_${v}.bin`, cipher,
          { upsert: true, contentType: 'application/octet-stream' });
        if (error) throw error;
      }
      // Anciennes versions de la photo de ce jour.
      for (const f of files) if (f.v !== v) toRemove.push(`${user.id}/${f.name}`);
      remote.delete(date);
    }
    // Photos supprimées (ici ou sur un autre appareil).
    for (const files of remote.values()) for (const f of files) toRemove.push(`${user.id}/${f.name}`);
    if (toRemove.length) {
      const { error } = await bucket.remove(toRemove);
      if (error) throw error;
    }
    for (const date of local) {
      if (!(state.days[date] && state.days[date].photo)) {
        await App.PhotoDB.del(date);
        App.dropURL(date);
        changed = true;
      }
    }
    if (changed && !document.querySelector('#app input:focus, #app textarea:focus')) App.render();
  }

  /* ---------- Affichage ---------- */
  function humanize(err) {
    const m = String((err && (err.message || err.error_description)) || err || '');
    if (m === 'wrong-pass') return 'Phrase secrète incorrecte.';
    if (/fetch|network|Failed to fetch|Load failed/i.test(m)) return 'Pas de connexion internet. Nouvel essai plus tard.';
    if (/expired|invalid.*token|otp/i.test(m)) return 'Code invalide ou expiré. Redemande un code.';
    if (/rate limit|too many/i.test(m)) return 'Trop de demandes. Patiente quelques minutes.';
    if (/relation .*vault|does not exist|schema cache/i.test(m)) return 'La base n\'est pas prête : la migration Supabase n\'a pas été appliquée.';
    if (/bucket/i.test(m)) return 'Le stockage photos n\'est pas prêt : la migration Supabase n\'a pas été appliquée.';
    if (/signups not allowed/i.test(m)) return 'Les inscriptions sont fermées sur ce projet Supabase.';
    if (/OperationError|decrypt/i.test(m)) return 'Impossible de déchiffrer : la phrase secrète a changé ? Déconnecte-toi puis reconnecte-toi.';
    return m || 'Erreur inconnue.';
  }

  function setStatus(kind, msg = '') {
    status = { kind, msg, at: kind === 'ok' ? Date.now() : status.at };
    paintStatus();
  }

  function ago(t) {
    if (!t) return 'jamais';
    const s = Math.round((Date.now() - t) / 1000);
    if (s < 60) return 'à l\'instant';
    if (s < 3600) return `il y a ${Math.round(s / 60)} min`;
    return new Date(t).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  }

  /** Met à jour l'icône du haut et la ligne d'état sans tout redessiner. */
  function paintStatus() {
    const dot = document.getElementById('sync-dot');
    if (dot) {
      const icons = { syncing: ['⟳', 'Synchronisation…'], ok: ['☁︎', 'Sauvegardé en ligne'], error: ['⚠︎', 'Problème de synchronisation'] };
      const [icon, label] = stage === 'ready' ? (icons[status.kind] || icons.ok) : ['', ''];
      dot.hidden = !icon;
      dot.textContent = icon;
      dot.title = label;
      dot.setAttribute('aria-label', label);
      dot.dataset.kind = status.kind;
    }
    const line = document.getElementById('sync-status');
    if (line) line.innerHTML = statusLine();
  }

  function statusLine() {
    if (status.kind === 'syncing') return 'Synchronisation…';
    if (status.kind === 'error') return `<span class="sync-err">⚠︎ ${App.esc(status.msg)}</span>`;
    return `Dernière synchro : ${ago(status.at)}`;
  }

  function refresh(full = false) {
    if (full && App.ui.tab === 'settings') App.render();
    else paintStatus();
  }

  const err = () => status.kind === 'error' && stage !== 'ready'
    ? `<p class="sync-err">⚠︎ ${App.esc(status.msg)}</p>` : '';

  function section() {
    const cfg = config();
    if (!cfg) {
      return `
        <p class="muted" style="margin-top:0">Pour retrouver tes données sur un autre téléphone ou après une réinitialisation, relie l'app à ton projet Supabase gratuit (voir le README du dépôt, ~5 min).</p>
        <label class="field"><span>URL du projet</span>
          <input id="sb-url" type="url" inputmode="url" autocomplete="off" placeholder="https://xxxx.supabase.co" value="${App.esc(draft.url)}"></label>
        <label class="field"><span>Clé publique (anon / publishable)</span>
          <input id="sb-key" type="text" autocomplete="off" spellcheck="false" placeholder="eyJ… ou sb_publishable_…" value="${App.esc(draft.key)}"></label>
        ${err()}
        <button class="btn block" data-act="syncConfig">Relier</button>`;
    }
    const unlink = cfg.fixed ? '' : `<button class="link" data-act="syncUnlink">Changer de projet Supabase</button>`;
    switch (stage) {
      case 'off':
        return `<p class="muted" style="margin-top:0">Connexion à Supabase impossible pour l'instant.</p>${err()}${unlink}`;
      case 'email':
        return `
          <p class="muted" style="margin-top:0">Connecte-toi avec ton e-mail : tu recevras un code à 6 chiffres. Pas de mot de passe.</p>
          <label class="field"><span>E-mail</span>
            <input id="sync-email" type="email" inputmode="email" autocomplete="email" value="${App.esc(pendingEmail)}"></label>
          ${err()}
          <button class="btn block" data-act="syncSend">Recevoir le code</button>
          ${unlink}`;
      case 'code':
        return `
          <p style="margin-top:0">Code envoyé à <strong>${App.esc(pendingEmail)}</strong>. Regarde aussi dans les spams.</p>
          <label class="field"><span>Code reçu par e-mail</span>
            <input id="sync-code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="10" placeholder="123456"></label>
          ${err()}
          <button class="btn block" data-act="syncVerify">Valider</button>
          <button class="link" data-act="syncBack">Changer d'e-mail</button>`;
      case 'create':
        return `
          <p style="margin-top:0">Choisis une <strong>phrase secrète</strong>. Elle chiffre tes données et tes photos sur ce téléphone avant l'envoi : personne d'autre ne peut les lire, pas même Supabase.</p>
          <p class="sync-warn">⚠︎ Si tu l'oublies, la sauvegarde en ligne est perdue : personne ne peut la récupérer. Note-la dans ton gestionnaire de mots de passe.</p>
          <label class="field"><span>Phrase secrète (12 caractères minimum)</span>
            <input id="sync-pass" type="password" autocomplete="new-password" minlength="12"></label>
          <label class="field"><span>Confirme la phrase secrète</span>
            <input id="sync-pass2" type="password" autocomplete="new-password"></label>
          ${err()}
          <button class="btn block" data-act="syncCreate">Activer la sauvegarde chiffrée</button>
          <button class="link" data-act="syncLogout">Se déconnecter</button>`;
      case 'unlock':
        return `
          <p style="margin-top:0">Une sauvegarde existe déjà pour <strong>${App.esc(user && user.email)}</strong>. Entre ta phrase secrète pour la déchiffrer sur ce téléphone.</p>
          <label class="field"><span>Phrase secrète</span>
            <input id="sync-pass" type="password" autocomplete="current-password"></label>
          ${err()}
          <button class="btn block" data-act="syncUnlock">Déverrouiller</button>
          <div class="btn-row">
            <button class="link" data-act="syncLogout">Se déconnecter</button>
            <button class="link danger" data-act="syncReset">Phrase oubliée ?</button>
          </div>`;
      case 'ready':
        return `
          <p style="margin-top:0">🔒 Connecté : <strong>${App.esc(user && user.email)}</strong><br>
          <small>Données et photos chiffrées de bout en bout, synchronisées automatiquement.</small></p>
          <p id="sync-status" class="muted">${statusLine()}</p>
          <div class="btn-row">
            <button class="btn ghost" data-act="syncNow">⟳ Synchroniser</button>
            <button class="btn ghost" data-act="syncLogout">Se déconnecter</button>
          </div>`;
    }
    return '';
  }

  /* ---------- Actions (boutons) ---------- */
  const val = id => (document.getElementById(id) || {}).value || '';
  const busy = async (fn) => {
    const btns = document.querySelectorAll('#sync-card button');
    btns.forEach(b => (b.disabled = true));
    try { status = { kind: 'idle', msg: '', at: status.at }; await fn(); }
    catch (e) { status = { kind: 'error', msg: humanize(e), at: status.at }; refresh(true); }
    finally { btns.forEach(b => (b.disabled = false)); }
  };

  const actions = {
    syncConfig: () => busy(async () => {
      const url = val('sb-url').trim().replace(/\/+$/, '');
      const k = val('sb-key').trim();
      draft = { url, key: k };
      if (!/^https:\/\/[a-z0-9-]+\.supabase\.(co|in)$/i.test(url)) throw new Error("L'URL doit ressembler à https://xxxx.supabase.co");
      if (k.length < 20) throw new Error('Clé publique manquante.');
      localStorage.setItem(CFG_KEY, JSON.stringify({ url, key: k }));
      await init();
      refresh(true);
    }),
    syncUnlink: () => busy(async () => {
      if (!confirm('Délier ce projet Supabase de ce téléphone ? Tes données locales restent.')) return;
      await logout();
      localStorage.removeItem(CFG_KEY);
      client = null; stage = 'off';
      refresh(true);
    }),
    syncSend: () => busy(async () => {
      const email = val('sync-email').trim();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Adresse e-mail invalide.');
      pendingEmail = email;
      await sendCode(email);
      App.toast('Code envoyé ✉︎');
    }),
    syncVerify: () => busy(async () => {
      const code = val('sync-code').replace(/\s/g, '');
      if (!/^\d{6,10}$/.test(code)) throw new Error('Le code contient 6 chiffres.');
      await verifyCode(code);
    }),
    syncBack: () => { stage = 'email'; status.kind = 'idle'; refresh(true); },
    syncCreate: () => busy(async () => {
      const p = val('sync-pass'), p2 = val('sync-pass2');
      if (p.length < 12) throw new Error('12 caractères minimum. Astuce : plusieurs mots, ex. « cactus-velo-orage-42 ».');
      if (p !== p2) throw new Error('Les deux phrases ne sont pas identiques.');
      App.toast('Création de la clé…');
      await createVault(p);
      App.toast('Sauvegarde chiffrée activée 🔒');
    }),
    syncUnlock: () => busy(async () => {
      const p = val('sync-pass');
      if (!p) throw new Error('Entre ta phrase secrète.');
      App.toast('Déchiffrement…');
      await unlock(p);
      App.toast('Données récupérées ✓');
    }),
    syncReset: () => busy(async () => {
      if (!confirm("Supprimer la sauvegarde en ligne (impossible à déchiffrer sans la phrase) et en créer une nouvelle à partir des données de CE téléphone ?")) return;
      const files = await listPhotos();
      if (files.length) await client.storage.from('photos').remove(files.map(f => `${user.id}/${f.name}`));
      const { error } = await client.from('vault').delete().eq('user_id', user.id);
      if (error) throw error;
      localStorage.removeItem(DONE_KEY);
      stage = 'create';
      refresh(true);
    }),
    syncNow: () => sync(),
    syncLogout: () => busy(async () => {
      if (stage === 'ready' && !confirm('Se déconnecter ? Tes données restent sur ce téléphone, mais ne seront plus sauvegardées en ligne.')) return;
      await logout();
    }),
  };

  // Réessaie régulièrement (ex. après une coupure réseau).
  setInterval(() => { if (stage === 'ready' && !document.hidden) schedule(0); }, 5 * 60 * 1000);
  window.addEventListener('online', () => schedule(0));

  return { init, schedule, section, paintStatus, actions, logout, deleteRemote, isReady: () => stage === 'ready' };
})();
