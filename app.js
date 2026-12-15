'use strict';

/* =========================================================================
   75 Hard Tracker — tout est stocké sur l'appareil :
   - localStorage : réglages, journées, tentatives
   - IndexedDB    : photos (trop lourdes pour localStorage)
   ========================================================================= */

/* ---------- Petits utilitaires ---------- */
const KEY = 'hard75.v1';
const $ = (sel, el = document) => el.querySelector(sel);
const pad = n => String(n).padStart(2, '0');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parse = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const todayISO = () => iso(new Date());
const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return iso(d); };
const diff = (a, b) => Math.round((parse(b) - parse(a)) / 86400000);
const fmtLong = s => parse(s).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
const fmtShort = s => parse(s).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
const fmtNum = (n, d = 1) => n.toLocaleString('fr-FR', { maximumFractionDigits: d });
const liters = ml => fmtNum(ml / 1000, 2);
const toNum = (v, fallback = 0) => { const n = Number(String(v).replace(',', '.')); return Number.isFinite(n) ? n : fallback; };
const uid = () => Math.random().toString(36).slice(2, 9);
const plural = (n, w) => `${n} ${w}${Math.abs(n) > 1 ? 's' : ''}`;

/* ---------- Règles ---------- */
const DEFAULT_RULES = () => [
  { id: 'workout', kind: 'workout', label: 'Entraînements', count: 2, minutes: 45 },
  { id: 'diet', kind: 'check', label: 'Régime', desc: 'Suivre mon régime, aucun écart' },
  { id: 'alcohol', kind: 'check', label: 'Zéro alcool', desc: 'Pas une goutte' },
  { id: 'water', kind: 'water', label: 'Eau', target: 3800 },
  { id: 'reading', kind: 'reading', label: 'Lecture', target: 10, desc: 'Livre de développement perso' },
  { id: 'photo', kind: 'photo', label: 'Photo de progression' },
];

function workoutStatus(rule, day) {
  const long = (day.workouts || []).filter(w => w.min >= rule.minutes);
  const outdoor = long.some(w => w.outdoor);
  return { n: long.length, outdoor, ok: long.length >= rule.count && outdoor };
}

function ruleDone(rule, day) {
  switch (rule.kind) {
    case 'water': return (day.water || 0) >= rule.target;
    case 'reading': return (day.pages || 0) >= rule.target;
    case 'workout': return workoutStatus(rule, day).ok;
    case 'photo': return !!day.photo;
    default: return !!(day.checks && day.checks[rule.id]);
  }
}

/* ---------- État ---------- */
let state = load();
const ui = { tab: 'today', date: null };

function emptyState() {
  return { version: 1, challenge: null, attempts: [], days: {}, book: '', lastRules: null, lastDuration: 75 };
}
function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY));
    if (s && s.version === 1) return Object.assign(emptyState(), s);
  } catch { /* données corrompues : on repart de zéro */ }
  return emptyState();
}
/* Horodatage des modifications, pour fusionner les données entre appareils :
   - state.metaT : dernière modif du challenge, des règles, de l'historique ;
   - day._t      : dernière modif de chaque journée. */
const META_KEYS = ['challenge', 'attempts', 'book', 'lastRules', 'lastDuration'];
function snapshot(s) {
  const days = {};
  for (const [d, v] of Object.entries(s.days)) { const { _t, ...rest } = v; days[d] = JSON.stringify(rest); }
  return { meta: JSON.stringify(META_KEYS.map(k => s[k])), days };
}
let snap = snapshot(state);
function stamp() {
  const now = Date.now(), cur = snapshot(state);
  if (cur.meta !== snap.meta) state.metaT = now;
  for (const d in cur.days) if (cur.days[d] !== snap.days[d]) state.days[d]._t = now;
  snap = cur;
}
function persist() {
  try { localStorage.setItem(KEY, JSON.stringify(state)); }
  catch { toast("Impossible d'enregistrer : stockage plein ?"); }
}
function save() {
  stamp();
  persist();
  if (typeof Sync !== 'undefined') Sync.schedule();
}

/** Fusionne deux états : la journée (ou les réglages) la plus récemment modifiée gagne. */
function mergeStates(local, remote, preferRemoteMeta = false) {
  const out = { ...local, days: { ...local.days } };
  if (preferRemoteMeta || (remote.metaT || 0) > (local.metaT || 0)) {
    for (const k of META_KEYS) out[k] = remote[k];
    out.metaT = remote.metaT;
  }
  for (const [d, v] of Object.entries(remote.days || {})) {
    const mine = local.days[d];
    if (!mine || (v._t || 0) > (mine._t || 0)) out.days[d] = v;
  }
  return out;
}

const dayData = d => state.days[d] || {};
const mutDay = d => (state.days[d] ||= {});
const dayComplete = d => { const day = dayData(d); return state.challenge.rules.every(r => ruleDone(r, day)); };

function ctx() {
  const c = state.challenge;
  const today = todayISO();
  const dayNum = diff(c.start, today) + 1;
  const missed = firstMissed();
  const finished = !missed && dayNum > c.duration;
  return { c, today, dayNum, missed, finished };
}

/** Premier jour passé (avant aujourd'hui) qui n'a pas été validé. */
function firstMissed() {
  const c = state.challenge, today = todayISO();
  const n = Math.min(diff(c.start, today), c.duration);
  for (let i = 0; i < n; i++) {
    const d = addDays(c.start, i);
    if (!dayComplete(d) && !dayData(d).skipped) return { date: d, num: i + 1 };
  }
  return null;
}

/** Un jour « passé » : pas complet, mais on a choisi de continuer sans reset. */
const isSkipped = d => !dayComplete(d) && !!dayData(d).skipped;

/** Jours validés d'affilée, en remontant depuis aujourd'hui (ou hier si aujourd'hui n'est pas fini). */
function streak() {
  const dates = attemptDates();
  let i = dates.length - 1, n = 0;
  if (i >= 0 && !dayComplete(dates[i])) i--;
  for (; i >= 0 && dayComplete(dates[i]); i--) n++;
  return n;
}
/** Plus longue série de jours validés d'affilée dans la tentative en cours. */
function bestStreak() {
  let best = 0, cur = 0;
  for (const d of attemptDates()) { cur = dayComplete(d) ? cur + 1 : 0; best = Math.max(best, cur); }
  return best;
}
const validatedCount = () => attemptDates().filter(dayComplete).length;
const skippedCount = () => attemptDates().filter(isSkipped).length;
const record = () => Math.max(bestStreak(), ...state.attempts.map(a => a.best ?? a.days ?? 0));

/** Dates de la tentative en cours, du jour 1 jusqu'à aujourd'hui (max durée). */
function attemptDates() {
  const c = state.challenge, today = todayISO();
  const out = [];
  for (let i = 0; i < c.duration; i++) {
    const d = addDays(c.start, i);
    if (d > today) break;
    out.push(d);
  }
  return out;
}

/* ---------- Photos (IndexedDB) ---------- */
const PhotoDB = (() => {
  let dbp;
  const db = () => dbp ||= new Promise((res, rej) => {
    const r = indexedDB.open('hard75', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('photos');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  const tx = async (mode, fn) => {
    const d = await db();
    return new Promise((res, rej) => {
      const t = d.transaction('photos', mode);
      const req = fn(t.objectStore('photos'));
      t.oncomplete = () => res(req && req.result);
      t.onerror = () => rej(t.error);
    });
  };
  return {
    get: k => tx('readonly', s => s.get(k)),
    put: (k, v) => tx('readwrite', s => s.put(v, k)),
    del: k => tx('readwrite', s => s.delete(k)),
    clear: () => tx('readwrite', s => s.clear()),
    keys: () => tx('readonly', s => s.getAllKeys()),
  };
})();

const urlCache = new Map();
async function photoURL(date) {
  if (urlCache.has(date)) return urlCache.get(date);
  const blob = await PhotoDB.get(date);
  const url = blob ? URL.createObjectURL(blob) : null;
  urlCache.set(date, url);
  return url;
}
function dropURL(date) {
  const u = urlCache.get(date);
  if (u) URL.revokeObjectURL(u);
  urlCache.delete(date);
}
async function hydratePhotos(root = document) {
  for (const img of root.querySelectorAll('img[data-photo]')) {
    const url = await photoURL(img.dataset.photo);
    if (url) img.src = url;
  }
}

function resizeImage(file, max = 1280) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * k);
      c.height = Math.round(img.naturalHeight * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      c.toBlob(b => (b ? res(b) : rej(new Error('conversion'))), 'image/jpeg', 0.82);
    };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('image illisible')); };
    img.src = url;
  });
}

/* =========================================================================
   Vues
   ========================================================================= */

function render() {
  const app = $('#app');
  const c = state.challenge;
  $('#title').innerHTML = `<b>${c ? c.duration : state.lastDuration}</b> Hard`;
  $('#tabs').hidden = !c;
  if (!c) {
    app.innerHTML = ui.tab === 'settings' ? viewSettings() : viewSetup();
  } else {
    const views = { today: viewToday, calendar: viewCalendar, photos: viewPhotos, stats: viewStats, settings: viewSettings };
    app.innerHTML = (views[ui.tab] || viewToday)();
  }
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === ui.tab));
  hydratePhotos(app);
  setupChart(app);
  if (typeof Sync !== 'undefined') Sync.paintStatus();
}

/* ----- Démarrage ----- */
function viewSetup() {
  const rules = state.lastRules || DEFAULT_RULES();
  const dur = state.lastDuration || 75;
  const finishedBefore = state.attempts.some(a => a.result === 'done');
  return `
  <section class="hero">
    <h2 style="font-size:28px;margin:8px 0">${finishedBefore ? 'Un nouveau challenge ?' : 'Prêt pour le challenge ?'}</h2>
    <p class="muted">Chaque jour, toutes les règles. Un seul oubli et on recommence au jour 1.</p>
  </section>
  <form id="setup" class="card">
    <label class="field"><span>Durée</span>
      <div class="seg">
        ${[50, 75].map(n => `<button type="button" class="chip ${dur === n ? 'on' : ''}" data-act="setupDur" data-v="${n}">${n} jours</button>`).join('')}
        <input name="duration" type="number" inputmode="numeric" min="1" max="365" value="${dur}" aria-label="Durée en jours" style="width:90px">
      </div>
    </label>
    <label class="field"><span>Date du jour 1</span>
      <input name="start" type="date" value="${todayISO()}" required>
    </label>
    <div class="field"><span class="muted" style="font-size:14px">Règles (modifiables ensuite dans ⚙︎)</span>
      <div class="check-list">
        ${rules.map(r => `<label><input type="checkbox" name="rule" value="${esc(r.id)}" checked> ${esc(r.label)} <small>${esc(ruleMeta(r))}</small></label>`).join('')}
      </div>
    </div>
    <button class="btn block" type="submit">C'est parti 🔥</button>
    <button class="link" type="button" data-act="tab" data-tab="settings" style="display:block;margin:8px auto 0">Déjà une sauvegarde ? Récupérer mes données</button>
  </form>`;
}

function ruleMeta(r) {
  switch (r.kind) {
    case 'workout': return `${r.count} × ${r.minutes} min, dont 1 dehors`;
    case 'water': return `${liters(r.target)} L par jour`;
    case 'reading': return `${r.target} pages${r.desc ? ' · ' + r.desc : ''}`;
    default: return r.desc || '';
  }
}

/* ----- Aujourd'hui ----- */
function viewToday() {
  const { c, today, dayNum, missed, finished } = ctx();

  if (dayNum < 1) {
    return `<section class="card center" style="margin-top:24px">
      <p class="muted">Ton challenge commence</p>
      <h2 style="text-transform:capitalize">${fmtLong(c.start)}</h2>
      <p>dans ${plural(1 - dayNum, 'jour')}. Prépare ton plan 💪</p>
    </section>`;
  }
  if (finished && !ui.date) return viewFinished();

  const date = ui.date || (dayNum > c.duration && missed ? missed.date : today);
  const num = diff(c.start, date) + 1;
  const day = dayData(date);
  const doneRules = c.rules.filter(r => ruleDone(r, day)).length;
  const done = validatedCount();
  const skipped = skippedCount();
  const rec = record();
  const isToday = date === today;

  let html = `
  <section class="hero">
    <div class="hero-day"><span>Jour</span><b>${num}</b><span>/ ${c.duration}</span></div>
    <div class="bar" role="progressbar" aria-label="Progression du challenge" aria-valuemin="0" aria-valuemax="${c.duration}" aria-valuenow="${done}"><div style="width:${(done / c.duration) * 100}%"></div></div>
    <p class="muted">${doneRules}/${c.rules.length} règles aujourd'hui · Tentative ${c.attempt}${rec ? ` · Record ${rec}\u00a0j` : ''}${skipped ? ` · ${plural(skipped, 'jour')} passé${skipped > 1 ? 's' : ''}` : ''}</p>
  </section>`;

  if (missed && missed.date !== date) {
    const miss = c.rules.filter(r => !ruleDone(r, dayData(missed.date))).map(r => r.label.toLowerCase());
    html += `
    <section class="card banner">
      <strong>Jour ${missed.num} non validé</strong>
      <p>${fmtLong(missed.date)} : il manque ${esc(miss.join(', '))}. La règle officielle : on recommence au jour 1. Tu peux aussi passer ce jour et continuer.</p>
      <div class="btn-row">
        <button class="btn danger" data-act="restart">Recommencer au jour 1</button>
        <button class="btn ghost" data-act="skipDay" data-date="${missed.date}">Passer ce jour →</button>
      </div>
      <button class="link" data-act="openDay" data-date="${missed.date}">J'ai oublié de cocher : corriger ce jour</button>
    </section>`;
  }

  if (!isToday) {
    html += `<section class="card banner info">
      <strong>Tu modifies le ${fmtLong(date)}</strong>
      ${isSkipped(date) ? `<p>Ce jour est marqué « passé » : il n'est pas validé, mais le challenge continue.</p>` : ''}
      <div class="btn-row">
        <button class="btn ghost small" data-act="goToday">← Revenir à aujourd'hui</button>
        ${dayComplete(date) ? '' : isSkipped(date)
          ? `<button class="btn ghost small" data-act="unskipDay" data-date="${date}">Annuler « passé »</button>`
          : `<button class="btn ghost small" data-act="skipDay" data-date="${date}">Passer ce jour →</button>`}
      </div>
    </section>`;
  }

  if (num > c.duration) return html;

  html += c.rules.map(r => ruleCard(r, day, date)).join('');

  html += `
  <h3 class="section-title">Suivi perso (optionnel)</h3>
  <section class="card">
    <label class="field" style="margin-top:0"><span>Poids (kg)</span>
      <input type="number" inputmode="decimal" step="0.1" min="20" max="400" data-field="weight" value="${day.weight ?? ''}" placeholder="ex. 78,4">
    </label>
    <label class="field" style="margin-bottom:0"><span>Note du jour</span>
      <textarea data-field="note" placeholder="Comment ça s'est passé ?">${esc(day.note || '')}</textarea>
    </label>
  </section>`;
  return html;
}

function ruleCard(r, day, date) {
  const ok = ruleDone(r, day);
  const head = meta => `
    <div class="rule-head">
      <span class="tick ${ok ? 'on' : ''}" aria-hidden="true">${ok ? '✓' : ''}</span>
      <div class="rule-txt"><strong>${esc(r.label)}</strong>${meta ? `<small>${meta}</small>` : ''}</div>
    </div>`;

  switch (r.kind) {
    case 'water': {
      const v = day.water || 0;
      return `<section class="card rule ${ok ? 'ok' : ''}">
        ${head(`${liters(v)} / ${liters(r.target)} L`)}
        <div class="gauge" role="progressbar" aria-label="Eau bue" aria-valuemin="0" aria-valuemax="${r.target}" aria-valuenow="${v}"><div style="width:${Math.min(100, (v / r.target) * 100)}%"></div></div>
        <div class="btn-row">
          <button class="chip" data-act="water" data-v="-250" aria-label="Retirer 250 mL">−</button>
          <button class="chip" data-act="water" data-v="250">+250 mL</button>
          <button class="chip" data-act="water" data-v="500">+500 mL</button>
          <button class="chip" data-act="water" data-v="1000">+1 L</button>
        </div>
      </section>`;
    }
    case 'reading': {
      const p = day.pages || 0;
      return `<section class="card rule ${ok ? 'ok' : ''}">
        ${head(`${p} / ${r.target} pages${r.desc ? ' · ' + esc(r.desc) : ''}`)}
        <div class="stepper">
          <button class="chip" data-act="pages" data-v="-1" aria-label="Une page de moins">−</button>
          <input type="number" inputmode="numeric" min="0" data-field="pages" value="${p}" aria-label="Pages lues">
          <button class="chip" data-act="pages" data-v="1" aria-label="Une page de plus">+</button>
          <button class="chip wide" data-act="pages" data-v="${Math.max(0, r.target - p)}" ${p >= r.target ? 'disabled' : ''}>Fini ✓</button>
        </div>
        <label class="field" style="margin-bottom:0"><span>Livre en cours</span>
          <input type="text" data-field="book" value="${esc(state.book)}" placeholder="Titre du livre">
        </label>
      </section>`;
    }
    case 'workout': {
      const st = workoutStatus(r, day);
      const list = day.workouts || [];
      const outdoorDefault = list.length > 0 && !st.outdoor;
      return `<section class="card rule ${ok ? 'ok' : ''}">
        ${head(`${st.n}/${r.count} × ${r.minutes} min · ${st.outdoor ? 'dehors ✓' : 'dont 1 dehors'}`)}
        ${list.length ? `<ul class="wlist">${list.map((w, i) => `
          <li><span>${esc(w.type || 'Séance')} · ${w.min} min${w.outdoor ? ' · 🌳 dehors' : ''}</span>
          <button data-act="delWorkout" data-i="${i}" aria-label="Supprimer cette séance">✕</button></li>`).join('')}</ul>` : ''}
        ${st.n < r.count || !st.outdoor ? `
        <div class="wform">
          <input id="w-type" list="w-types" placeholder="Course, muscu…" aria-label="Type de séance">
          <input id="w-min" type="number" inputmode="numeric" min="1" value="${r.minutes}" aria-label="Durée en minutes">
          <div class="row2">
            <label class="toggle"><input id="w-out" type="checkbox" ${outdoorDefault ? 'checked' : ''}> 🌳 Dehors</label>
            <button class="btn small" data-act="addWorkout">Ajouter la séance</button>
          </div>
        </div>` : ''}
      </section>`;
    }
    case 'photo':
      return `<section class="card rule ${ok ? 'ok' : ''}">
        ${head(day.photo ? 'Photo prise' : 'Même tenue, même endroit, même lumière')}
        ${day.photo ? `<img class="thumb" data-photo="${date}" alt="Photo du ${fmtShort(date)}">` : ''}
        <div class="btn-row">
          <label class="btn ${day.photo ? 'ghost' : ''}">📷 ${day.photo ? 'Reprendre' : 'Prendre la photo'}
            <input type="file" accept="image/*" capture="environment" data-field="photo" hidden></label>
          <label class="btn ghost">🖼️ Galerie
            <input type="file" accept="image/*" data-field="photo" hidden></label>
        </div>
        ${day.photo ? `<button class="link danger" data-act="delPhoto">Supprimer la photo</button>` : ''}
      </section>`;
    default:
      return `<button class="card rule rule-check ${ok ? 'ok' : ''}" data-act="toggle" data-rule="${esc(r.id)}" aria-pressed="${ok}">
        ${head(esc(r.desc || ''))}
      </button>`;
  }
}

function viewFinished() {
  const c = state.challenge;
  return `<section class="card center" style="margin-top:24px">
    <div style="font-size:64px">🏆</div>
    <h2 style="font-size:28px">${c.duration} jours. Terminé.</h2>
    <p class="muted">${skippedCount()
      ? `${plural(validatedCount(), 'jour')} validé${validatedCount() > 1 ? 's' : ''} et ${plural(skippedCount(), 'jour')} passé${skippedCount() > 1 ? 's' : ''}, en ${plural(c.attempt, 'tentative')}. Bien joué.`
      : `Tu as tenu ${c.duration} jours d'affilée sans craquer, en ${plural(c.attempt, 'tentative')}. Respect.`}</p>
    <div class="btn-row">
      <button class="btn ghost" data-act="tab" data-tab="photos">Voir l'avant / après</button>
      <button class="btn" data-act="finish">Démarrer un nouveau challenge</button>
    </div>
  </section>`;
}

/* ----- Calendrier ----- */
function viewCalendar() {
  const { c, today } = ctx();
  const sel = ui.date || today;
  let cells = '';
  for (let i = 0; i < c.duration; i++) {
    const d = addDays(c.start, i);
    let cls, label;
    if (d > today) { cls = 'future'; label = 'à venir'; }
    else if (dayComplete(d)) { cls = 'done'; label = 'validé'; }
    else if (d === today) { cls = 'today'; label = 'en cours'; }
    else if (isSkipped(d)) { cls = 'skipped'; label = 'passé'; }
    else { cls = 'missed'; label = 'raté'; }
    if (d === today && cls === 'done') cls += ' today';
    if (d === sel) cls += ' sel';
    cells += `<button class="${cls}" ${d > today ? 'disabled' : `data-act="openDay" data-date="${d}"`} aria-label="Jour ${i + 1}, ${fmtShort(d)}, ${label}">${i + 1}</button>`;
  }

  const attempts = [...state.attempts].reverse().map(a => `
    <li><span>Tentative ${a.n} · ${fmtShort(a.start)} → ${fmtShort(a.end)}</span>
    <span>${a.result === 'done' ? '🏆' : '↺'} ${plural(a.days, 'jour')}</span></li>`).join('');

  return `
  <h3 class="section-title">Tentative ${c.attempt} · depuis le ${fmtShort(c.start)}</h3>
  <section class="card">
    <div class="cal">${cells}</div>
    <div class="legend">
      <span><i class="l-done"></i>Validé</span><span><i class="l-skipped"></i>Passé</span><span><i class="l-missed"></i>Raté</span>
      <span><i class="l-today"></i>Aujourd'hui</span><span><i></i>À venir</span>
    </div>
    <p class="muted" style="margin:12px 0 0;font-size:14px">Touche un jour passé pour le corriger.</p>
  </section>
  ${attempts ? `<h3 class="section-title">Tentatives précédentes</h3><section class="card"><ul class="attempts">${attempts}</ul></section>` : ''}`;
}

/* ----- Photos ----- */
function photoDates() {
  return Object.keys(state.days).filter(d => state.days[d].photo).sort();
}
function dayLabel(d) {
  const c = state.challenge;
  const n = diff(c.start, d) + 1;
  return n >= 1 && n <= c.duration ? `J${n}` : fmtShort(d);
}

function viewPhotos() {
  const dates = photoDates();
  if (!dates.length) {
    return `<section class="card center" style="margin-top:24px">
      <div style="font-size:48px">📷</div>
      <h2>Pas encore de photo</h2>
      <p class="muted">Prends ta photo de progression chaque jour depuis l'onglet Aujourd'hui.</p>
    </section>`;
  }
  ui.before = dates.includes(ui.before) ? ui.before : dates[0];
  ui.after = dates.includes(ui.after) ? ui.after : dates[dates.length - 1];
  const opts = cur => dates.map(d => `<option value="${d}" ${d === cur ? 'selected' : ''}>${dayLabel(d)} · ${fmtShort(d)}</option>`).join('');

  return `
  ${dates.length > 1 ? `
  <h3 class="section-title">Avant / après</h3>
  <section class="card">
    <div class="compare-pick">
      <select data-field="before" aria-label="Photo avant">${opts(ui.before)}</select>
      <select data-field="after" aria-label="Photo après">${opts(ui.after)}</select>
    </div>
    <div class="compare" id="compare">
      <img data-photo="${ui.after}" alt="Après : ${fmtShort(ui.after)}">
      <img class="before" data-photo="${ui.before}" alt="Avant : ${fmtShort(ui.before)}">
      <div class="divider"></div>
      <span class="tag l">${dayLabel(ui.before)}</span><span class="tag r">${dayLabel(ui.after)}</span>
    </div>
    <input class="compare-range" type="range" min="0" max="100" value="50" data-field="compare" aria-label="Glisser pour comparer">
  </section>` : ''}
  <h3 class="section-title">${plural(dates.length, 'photo')}</h3>
  <div class="gallery">
    ${[...dates].reverse().map(d => `<button data-act="viewPhoto" data-date="${d}" aria-label="Agrandir la photo du ${fmtShort(d)}">
      <img data-photo="${d}" alt="" loading="lazy"><span>${dayLabel(d)}</span></button>`).join('')}
  </div>`;
}

/* ----- Stats ----- */
function viewStats() {
  const { c } = ctx();
  const dates = attemptDates();
  const days = dates.map(dayData);
  const sum = f => days.reduce((a, d) => a + (f(d) || 0), 0);
  const water = sum(d => d.water);
  const pages = sum(d => d.pages);
  const workouts = days.flatMap(d => d.workouts || []);
  const outdoor = workouts.filter(w => w.outdoor).length;
  const minutes = workouts.reduce((a, w) => a + (w.min || 0), 0);
  const s = streak();

  const weights = Object.keys(state.days).sort()
    .filter(d => typeof state.days[d].weight === 'number')
    .map(d => ({ d, w: state.days[d].weight }));

  const tile = (v, unit, label) => `<div class="tile"><b>${v}${unit ? `<span class="unit">${unit}</span>` : ''}</b><small>${label}</small></div>`;

  let weightBlock = `<p class="muted" style="margin:0">Entre ton poids dans l'onglet Aujourd'hui pour voir ta courbe.</p>`;
  if (weights.length) {
    const first = weights[0].w, last = weights[weights.length - 1].w, delta = last - first;
    weightBlock = `
      <div class="tiles" style="margin-bottom:12px">
        ${tile(fmtNum(last), 'kg', 'Poids actuel')}
        ${weights.length > 1
          ? tile((delta > 0 ? '+' : delta < 0 ? '−' : '') + fmtNum(Math.abs(delta)), 'kg', `depuis le ${fmtShort(weights[0].d)}`)
          : tile('1', '', 'pesée pour l\'instant')}
      </div>
      ${weights.length > 1 ? weightChart(weights) : ''}
      <details><summary>Voir les données</summary>
        <table class="data"><thead><tr><th>Date</th><th>Poids</th></tr></thead><tbody>
        ${[...weights].reverse().map(p => `<tr><td>${fmtShort(p.d)}</td><td>${fmtNum(p.w)} kg</td></tr>`).join('')}
        </tbody></table>
      </details>`;
  }

  return `
  <h3 class="section-title">Tentative ${c.attempt}</h3>
  <div class="tiles">
    ${tile(validatedCount(), `/${c.duration}`, 'jours validés')}
    ${tile(s, 'j', `série en cours · record ${record()} j`)}
    ${tile(liters(water), 'L', 'd\'eau bue')}
    ${tile(pages, '', 'pages lues')}
    ${tile(workouts.length, '', `séances · ${outdoor} dehors`)}
    ${tile(fmtNum(minutes / 60), 'h', 'd\'entraînement')}
    ${skippedCount() ? tile(skippedCount(), '', `jour${skippedCount() > 1 ? 's' : ''} passé${skippedCount() > 1 ? 's' : ''}`) : ''}
  </div>
  <h3 class="section-title">Poids</h3>
  <section class="card">${weightBlock}</section>`;
}

/** Courbe de poids : une seule série, survol/toucher = repère + infobulle. */
function weightChart(pts) {
  const W = 320, H = 170, L = 34, R = 10, T = 12, B = 22;
  let lo = Math.min(...pts.map(p => p.w)), hi = Math.max(...pts.map(p => p.w));
  if (hi - lo < 1) { lo -= 0.5; hi += 0.5; }
  const padY = (hi - lo) * 0.12; lo -= padY; hi += padY;
  const t0 = parse(pts[0].d).getTime(), span = Math.max(1, parse(pts[pts.length - 1].d).getTime() - t0);
  const x = p => L + ((parse(p.d).getTime() - t0) / span) * (W - L - R);
  const y = v => T + ((hi - v) / (hi - lo)) * (H - T - B);
  const ticks = [0, 0.5, 1].map(k => lo + (hi - lo) * k);
  const xy = pts.map(p => ({ x: +x(p).toFixed(1), y: +y(p.w).toFixed(1), label: `${fmtShort(p.d)} · ${fmtNum(p.w)} kg` }));
  const showDots = pts.length <= 30;

  return `<div class="chart" data-points='${esc(JSON.stringify(xy))}' data-w="${W}">
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Courbe de poids de ${fmtNum(pts[0].w)} à ${fmtNum(pts[pts.length - 1].w)} kg">
      ${ticks.map(v => `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/>
        <text class="axis-label" x="${L - 6}" y="${y(v) + 3}" text-anchor="end">${fmtNum(v)}</text>`).join('')}
      <text class="axis-label" x="${L}" y="${H - 6}">${fmtShort(pts[0].d)}</text>
      <text class="axis-label" x="${W - R}" y="${H - 6}" text-anchor="end">${fmtShort(pts[pts.length - 1].d)}</text>
      <polyline class="line" points="${xy.map(p => `${p.x},${p.y}`).join(' ')}"/>
      ${showDots ? xy.map(p => `<circle class="dot" cx="${p.x}" cy="${p.y}" r="4"/>`).join('') : ''}
      <line class="cross" x1="0" x2="0" y1="${T}" y2="${H - B}" visibility="hidden"/>
      <circle class="dot hl" r="5" visibility="hidden"/>
    </svg>
    <div class="tip" hidden></div>
  </div>`;
}

function setupChart(root) {
  const el = root.querySelector('.chart');
  if (!el) return;
  const pts = JSON.parse(el.dataset.points);
  const W = +el.dataset.w;
  const svg = el.querySelector('svg'), cross = el.querySelector('.cross'), hl = el.querySelector('.hl'), tip = el.querySelector('.tip');
  const show = e => {
    const r = svg.getBoundingClientRect();
    const vx = ((e.clientX - r.left) / r.width) * W;
    const p = pts.reduce((a, b) => (Math.abs(b.x - vx) < Math.abs(a.x - vx) ? b : a));
    cross.setAttribute('x1', p.x); cross.setAttribute('x2', p.x); cross.setAttribute('visibility', 'visible');
    hl.setAttribute('cx', p.x); hl.setAttribute('cy', p.y); hl.setAttribute('visibility', 'visible');
    tip.hidden = false; tip.textContent = p.label;
    const px = (p.x / W) * r.width;
    tip.style.left = `${Math.min(Math.max(px, 60), r.width - 60)}px`;
  };
  const hide = () => { cross.setAttribute('visibility', 'hidden'); hl.setAttribute('visibility', 'hidden'); tip.hidden = true; };
  svg.addEventListener('pointermove', show);
  svg.addEventListener('pointerdown', show);
  svg.addEventListener('pointerleave', hide);
}

/* ----- Réglages ----- */
function viewSettings() {
  const c = state.challenge;
  const back = `<div class="btn-row" style="margin-top:0"><button class="btn ghost small" data-act="tab" data-tab="today" style="flex:0 0 auto">← Retour</button></div>`;
  const syncBlock = `
  <h3 class="section-title">Sauvegarde en ligne chiffrée</h3>
  <section class="card" id="sync-card">${typeof Sync !== 'undefined' ? Sync.section() : ''}</section>`;

  // Pas encore de challenge (nouveau téléphone) : seulement la récupération des données.
  if (!c) {
    return `${back}${syncBlock}
    <h3 class="section-title">Depuis un fichier</h3>
    <section class="card">
      <label class="btn ghost block">⬆︎ Restaurer une sauvegarde<input type="file" accept="application/json,.json" data-field="import" hidden></label>
    </section>`;
  }

  const rules = c.rules.map(r => `
    <div class="rule-edit">
      <input type="text" value="${esc(r.label)}" data-field="ruleLabel" data-rule="${esc(r.id)}" aria-label="Nom de la règle">
      <button class="icon-btn" data-act="delRule" data-rule="${esc(r.id)}" aria-label="Supprimer ${esc(r.label)}">✕</button>
      <div class="sub">${ruleSettings(r)}</div>
    </div>`).join('');

  return `${back}
  ${syncBlock}

  <h3 class="section-title">Challenge</h3>
  <section class="card">
    <label class="field" style="margin-top:0"><span>Durée (jours)</span>
      <input type="number" inputmode="numeric" min="1" max="365" value="${c.duration}" data-field="duration"></label>
    <label class="field" style="margin-bottom:0"><span>Date du jour 1</span>
      <input type="date" value="${c.start}" data-field="start"></label>
  </section>

  <h3 class="section-title">Règles</h3>
  <section class="card">
    ${rules || '<p class="muted">Aucune règle.</p>'}
    <div class="wform" style="grid-template-columns:1fr auto">
      <input id="new-rule" type="text" placeholder="Nouvelle règle (ex. Pas de sucre)" aria-label="Nouvelle règle">
      <button class="btn small" data-act="addRule">Ajouter</button>
    </div>
    <button class="link" data-act="resetRules">Remettre les règles officielles</button>
  </section>

  <h3 class="section-title">Mes données</h3>
  <section class="card">
    <p class="muted" style="margin-top:0">Tu peux aussi garder une copie dans un fichier, en plus ou à la place de la sauvegarde en ligne.</p>
    <div class="btn-row">
      <button class="btn ghost" data-act="export" data-photos="1">⬇︎ Sauvegarde complète</button>
      <button class="btn ghost" data-act="export">⬇︎ Sans les photos</button>
      <label class="btn ghost">⬆︎ Restaurer<input type="file" accept="application/json,.json" data-field="import" hidden></label>
    </div>
    <div class="btn-row">
      <button class="btn ghost" data-act="restart">↺ Recommencer au jour 1</button>
      <button class="btn danger" data-act="wipe">Tout effacer</button>
    </div>
  </section>`;
}

function ruleSettings(r) {
  const n = (field, val, label, attrs = '') => `<label style="display:flex;gap:8px;align-items:center">${label}
    <input type="number" inputmode="numeric" value="${val}" data-field="ruleNum" data-key="${field}" data-rule="${esc(r.id)}" ${attrs}></label>`;
  switch (r.kind) {
    case 'water': return n('target', r.target, 'Objectif (mL)', 'min="250" step="100"');
    case 'reading': return n('target', r.target, 'Pages', 'min="1"');
    case 'workout': return n('count', r.count, 'Séances', 'min="1" max="5"') + n('minutes', r.minutes, 'Min.', 'min="5"');
    case 'photo': return 'Validée quand une photo est ajoutée';
    default: return `<input class="full" type="text" value="${esc(r.desc || '')}" placeholder="Description (optionnel)" data-field="ruleDesc" data-rule="${esc(r.id)}" aria-label="Description">`;
  }
}

/* =========================================================================
   Actions
   ========================================================================= */

function activeDate() {
  return ui.date || todayISO();
}

/** Applique une modification à une journée, sauvegarde et fête la validation. */
function changeDay(date, fn) {
  const before = dayComplete(date);
  fn(mutDay(date));
  save();
  render();
  if (!before && dayComplete(date)) celebrate(diff(state.challenge.start, date) + 1);
}

function restart() {
  const c = state.challenge, today = todayISO();
  if (!confirm(`Recommencer au jour 1 aujourd'hui ?\nTa tentative ${c.attempt} (${plural(validatedCount(), 'jour')} validé${validatedCount() > 1 ? 's' : ''}) sera gardée dans l'historique.`)) return;
  state.attempts.push({ n: c.attempt, start: c.start, end: today, days: validatedCount(), best: bestStreak(), result: 'reset' });
  c.start = today;
  c.attempt++;
  ui.date = null; ui.tab = 'today';
  save(); render();
  toast('Jour 1. On ne lâche rien 💪');
}

function finish() {
  const c = state.challenge;
  state.attempts.push({ n: c.attempt, start: c.start, end: todayISO(), days: validatedCount(), best: bestStreak(), skipped: skippedCount(), result: 'done' });
  state.lastRules = c.rules;
  state.lastDuration = c.duration;
  state.challenge = null;
  ui.date = null; ui.tab = 'today';
  save(); render();
}

const actions = {
  tab(el) { ui.tab = el.dataset.tab; if (ui.tab !== 'today' && ui.tab !== 'calendar') ui.date = null; render(); scrollTo(0, 0); },
  goToday() { ui.date = null; render(); scrollTo(0, 0); },
  openDay(el) { const d = el.dataset.date; ui.date = d === todayISO() ? null : d; ui.tab = 'today'; render(); scrollTo(0, 0); },
  restart,
  finish,
  skipDay(el) {
    const date = el.dataset.date;
    const num = diff(state.challenge.start, date) + 1;
    changeDay(date, d => { d.skipped = true; });
    toast(`Jour ${num} passé. On continue 💪`);
  },
  unskipDay(el) {
    changeDay(el.dataset.date, d => { delete d.skipped; });
  },
  toggle(el) {
    const id = el.dataset.rule;
    changeDay(activeDate(), d => { d.checks ||= {}; d.checks[id] = !d.checks[id]; });
  },
  water(el) { changeDay(activeDate(), d => { d.water = Math.max(0, (d.water || 0) + toNum(el.dataset.v)); }); },
  pages(el) { changeDay(activeDate(), d => { d.pages = Math.max(0, (d.pages || 0) + toNum(el.dataset.v)); }); },
  addWorkout() {
    const type = $('#w-type').value.trim();
    const min = Math.round(toNum($('#w-min').value));
    const outdoor = $('#w-out').checked;
    if (min <= 0) return toast('Indique la durée de la séance');
    changeDay(activeDate(), d => { (d.workouts ||= []).push({ type, min, outdoor }); });
  },
  delWorkout(el) { changeDay(activeDate(), d => { d.workouts.splice(+el.dataset.i, 1); }); },
  async delPhoto() {
    if (!confirm('Supprimer cette photo ?')) return;
    const date = activeDate();
    await PhotoDB.del(date);
    dropURL(date);
    changeDay(date, d => { delete d.photo; });
  },
  viewPhoto(el) {
    const o = $('#overlay');
    o.innerHTML = `<img data-photo="${el.dataset.date}" alt="Photo du ${fmtShort(el.dataset.date)}">`;
    o.hidden = false;
    hydratePhotos(o);
  },
  setupDur(el) { $('#setup [name=duration]').value = el.dataset.v; document.querySelectorAll('#setup .seg .chip').forEach(b => b.classList.toggle('on', b === el)); },
  addRule() {
    const label = $('#new-rule').value.trim();
    if (!label) return;
    state.challenge.rules.push({ id: 'c_' + uid(), kind: 'check', label, desc: '' });
    save(); render();
  },
  delRule(el) {
    const c = state.challenge;
    if (c.rules.length <= 1) return toast('Il faut au moins une règle');
    const r = c.rules.find(x => x.id === el.dataset.rule);
    if (!confirm(`Supprimer la règle « ${r.label} » ?`)) return;
    c.rules = c.rules.filter(x => x !== r);
    save(); render();
  },
  resetRules() {
    if (!confirm('Remplacer tes règles par les 6 règles officielles ?')) return;
    state.challenge.rules = DEFAULT_RULES();
    save(); render();
  },
  export: el => exportData(!!el.dataset.photos),
  async wipe() {
    if (!confirm('Effacer TOUTES les données (journées, photos, historique) ? Impossible à annuler.')) return;
    if (!confirm('Vraiment sûr ?')) return;
    if (typeof Sync !== 'undefined' && Sync.isReady()) {
      if (confirm('Effacer aussi la sauvegarde en ligne ?\nOK : tout effacer partout.\nAnnuler : déconnecter seulement ce téléphone.')) await Sync.deleteRemote();
      else await Sync.logout();
    }
    localStorage.removeItem(KEY);
    await PhotoDB.clear();
    urlCache.forEach(u => u && URL.revokeObjectURL(u));
    urlCache.clear();
    state = emptyState();
    ui.tab = 'today'; ui.date = null;
    render();
  },
};

document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]');
  if (el && !el.disabled) { e.preventDefault(); actions[el.dataset.act]?.(el); }
});

$('#overlay').addEventListener('click', () => { $('#overlay').hidden = true; $('#overlay').innerHTML = ''; });

document.addEventListener('submit', e => {
  if (e.target.id !== 'setup') return;
  e.preventDefault();
  const f = new FormData(e.target);
  const chosen = new Set(f.getAll('rule'));
  const rules = (state.lastRules || DEFAULT_RULES()).filter(r => chosen.has(r.id));
  if (!rules.length) return toast('Choisis au moins une règle');
  const duration = Math.min(365, Math.max(1, Math.round(toNum(f.get('duration'), 75))));
  const start = f.get('start') || todayISO();
  state.challenge = { start, duration, rules, attempt: (state.attempts.length ? Math.max(...state.attempts.map(a => a.n)) : 0) + 1 };
  if (state.attempts.length && state.attempts[state.attempts.length - 1].result === 'done') state.challenge.attempt = 1;
  save(); render();
});

/* Champs : on enregistre sur « change » pour ne pas perdre le focus en tapant. */
document.addEventListener('change', async e => {
  const el = e.target, f = el.dataset.field;
  if (!f) return;
  const c = state.challenge;
  const rule = el.dataset.rule && c ? c.rules.find(r => r.id === el.dataset.rule) : null;

  switch (f) {
    case 'pages': return changeDay(activeDate(), d => { d.pages = Math.max(0, Math.round(toNum(el.value))); });
    case 'book': state.book = el.value.trim(); return save();
    case 'weight': {
      const v = toNum(el.value, NaN);
      changeDay(activeDate(), d => { if (el.value === '' || !Number.isFinite(v)) delete d.weight; else d.weight = Math.round(v * 10) / 10; });
      return;
    }
    case 'note': mutDay(activeDate()).note = el.value; return save();
    case 'photo': {
      const file = el.files && el.files[0];
      if (!file) return;
      const date = activeDate();
      try {
        toast('Enregistrement de la photo…');
        const blob = await resizeImage(file);
        await PhotoDB.put(date, blob);
        dropURL(date);
        changeDay(date, d => { d.photo = Date.now(); });
        toast('Photo enregistrée ✓');
      } catch (err) {
        toast("Impossible d'enregistrer la photo");
      }
      return;
    }
    case 'before': ui.before = el.value; return render();
    case 'after': ui.after = el.value; return render();
    case 'duration': c.duration = Math.min(365, Math.max(1, Math.round(toNum(el.value, c.duration)))); save(); return render();
    case 'start': if (el.value) { c.start = el.value; save(); render(); } return;
    case 'ruleLabel': if (rule && el.value.trim()) { rule.label = el.value.trim(); save(); } return;
    case 'ruleDesc': if (rule) { rule.desc = el.value.trim(); save(); } return;
    case 'ruleNum': if (rule) { const v = Math.round(toNum(el.value)); if (v > 0) { rule[el.dataset.key] = v; save(); } } return;
    case 'import': return importData(el.files && el.files[0]);
  }
});

/* Le curseur avant/après réagit en direct. */
document.addEventListener('input', e => {
  if (e.target.dataset.field === 'compare') $('#compare').style.setProperty('--pos', e.target.value + '%');
});

/* ---------- Sauvegarde / restauration ---------- */
const blobToDataURL = b => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(b); });

async function exportData(withPhotos) {
  const out = { app: 'hard75-tracker', version: 1, exportedAt: new Date().toISOString(), state };
  if (withPhotos) {
    toast('Préparation de la sauvegarde…');
    out.photos = {};
    for (const d of photoDates()) {
      const b = await PhotoDB.get(d);
      if (b) out.photos[d] = await blobToDataURL(b);
    }
  }
  const blob = new Blob([JSON.stringify(out)], { type: 'application/json' });
  const name = `75hard-${todayISO()}${withPhotos ? '-complet' : ''}.json`;
  const file = new File([blob], name, { type: 'application/json' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return; } catch { /* annulé : on télécharge */ }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

async function importData(file) {
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (data.app !== 'hard75-tracker' || !data.state || data.state.version !== 1) throw new Error('format');
    if (!confirm('Remplacer les données actuelles par cette sauvegarde ?')) return;
    state = Object.assign(emptyState(), data.state);
    if (data.photos) {
      for (const [d, url] of Object.entries(data.photos)) {
        await PhotoDB.put(d, await (await fetch(url)).blob());
        dropURL(d);
      }
    }
    save();
    ui.tab = 'today'; ui.date = null;
    render();
    toast('Sauvegarde restaurée ✓');
  } catch {
    toast("Ce fichier n'est pas une sauvegarde valide");
  }
}

/* ---------- Retours visuels ---------- */
let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 2400);
}

function celebrate(n) {
  const o = $('#overlay');
  const colors = ['#ff7a3d', '#34c759', '#5ac8fa', '#ffd60a', '#ff5a4f', '#bf5af2'];
  const bits = Array.from({ length: 40 }, () =>
    `<i class="confetti" style="left:${Math.random() * 100}%;background:${colors[Math.floor(Math.random() * colors.length)]};animation-delay:${Math.random() * 0.6}s;animation-duration:${1.8 + Math.random()}s"></i>`).join('');
  const last = n === state.challenge.duration;
  o.innerHTML = `${bits}<div class="celebrate"><div class="big">${last ? '🏆' : '🔥'}</div><h2>Jour ${n} validé !</h2><p class="muted">${last ? 'Challenge terminé. Légende.' : `Plus que ${plural(state.challenge.duration - n, 'jour')}.`}</p></div>`;
  o.hidden = false;
  navigator.vibrate?.(60);
  setTimeout(() => { if (!o.hidden && o.querySelector('.celebrate')) { o.hidden = true; o.innerHTML = ''; } }, 2600);
}

/* ---------- Interface pour sync.js ---------- */
const App = {
  getState: () => state,
  /** Intègre des données venues d'un autre appareil, sans les ré-horodater. */
  applyRemote(remote, preferRemoteMeta) {
    const merged = mergeStates(state, remote, preferRemoteMeta);
    if (JSON.stringify(merged) === JSON.stringify(state)) return false;
    state = merged;
    snap = snapshot(state);
    persist();
    if (!document.querySelector('#app input:focus, #app textarea:focus')) render();
    return true;
  },
  PhotoDB, dropURL, render, toast, esc, ui,
};
if (typeof Sync !== 'undefined') Object.assign(actions, Sync.actions);

/* ---------- Démarrage ---------- */
let lastDay = todayISO();
function checkDayChange() {
  if (todayISO() !== lastDay) { lastDay = todayISO(); ui.date = null; render(); }
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  checkDayChange();
  if (typeof Sync !== 'undefined') Sync.schedule(0);
});
setInterval(checkDayChange, 60000);

render();
if (typeof Sync !== 'undefined') Sync.init();
navigator.storage?.persist?.();
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
