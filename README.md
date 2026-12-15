# 75 Hard Tracker

Une petite app web, pensée pour le téléphone, pour suivre le challenge **75 Hard** (ou 50 Hard : la durée est réglable).

## Ce qu'elle fait

- **Aujourd'hui** : checklist des règles du jour
  - entraînements (2 × 45 min, dont 1 dehors), avec la liste des séances
  - eau : boutons +250 mL / +500 mL / +1 L et jauge jusqu'à 3,8 L
  - lecture : compteur de pages et livre en cours
  - régime et zéro alcool : à cocher
  - photo de progression : prise avec l'appareil photo ou choisie dans la galerie
  - poids et note du jour (optionnels)
  - petite animation quand la journée est validée
- **La règle du reset** : si un jour passé n'est pas complet, l'app propose de recommencer au jour 1. On peut aussi corriger ce jour si on a simplement oublié de cocher. Les tentatives précédentes restent dans l'historique.
- **Calendrier** : une case par jour (validé / raté / aujourd'hui / à venir). Toucher un jour passé permet de le corriger.
- **Photos** : galerie, et comparaison avant/après avec un curseur.
- **Stats** : série en cours, record, litres d'eau, pages lues, séances, heures d'entraînement, courbe de poids.
- **Réglages** : durée, date de début, règles (modifier, supprimer, ajouter les tiennes), sauvegarde et restauration des données, remise à zéro.

## Les données

Les données sont toujours enregistrées **sur le téléphone** : les journées dans `localStorage`, les photos dans IndexedDB. L'app fonctionne donc hors ligne.

En plus, tu peux activer une **sauvegarde en ligne chiffrée de bout en bout** (voir plus bas). Tes données te suivent alors d'un téléphone à l'autre et survivent à une réinitialisation. Sans elle, pense à exporter un fichier de temps en temps : **⚙︎ → Sauvegarde complète**.

## Sauvegarde en ligne chiffrée (Supabase)

### Comment c'est protégé

- **Chiffrement sur le téléphone, avant l'envoi.** Une clé AES-GCM 256 bits est dérivée de ta *phrase secrète* (PBKDF2-SHA-256, 600 000 itérations, sel aléatoire). Supabase ne reçoit que des données illisibles : le challenge, les journées, le poids, les notes et les photos sont tous chiffrés.
- **La phrase secrète n'est jamais envoyée ni enregistrée.** Seule la clé dérivée, non exportable, est gardée sur chaque appareil. La phrase n'est donc demandée qu'une fois par téléphone.
- **Connexion sans mot de passe**, avec un code à usage unique reçu par e-mail.
- **Cloisonnement côté serveur.** Grâce aux règles d'accès (Row Level Security), chaque compte ne peut lire que ses propres données. Le stockage des photos est privé.
- **Politique de sécurité du contenu (CSP)** stricte : la page ne peut exécuter que ses propres scripts et ne parle qu'à Supabase.
- ⚠️ **Si tu oublies ta phrase secrète, la sauvegarde en ligne est perdue.** Personne ne peut la déchiffrer, ni toi, ni Supabase. Les données restent sur ton téléphone, et tu peux recréer une sauvegarde avec une nouvelle phrase.

Ce qui reste visible pour Supabase : ton adresse e-mail, les dates des photos (dans le nom des fichiers), la taille des données et les heures de synchronisation.

### Mise en place (une seule fois, ~5 min)

1. **Crée un projet** sur [supabase.com](https://supabase.com). L'offre gratuite suffit. Choisis une région en Europe, par exemple *Paris (eu-west-3)*.
2. **Prépare la base.** Si le dépôt est relié à Supabase (intégration GitHub), la migration [`supabase/migrations/20261215200000_init_75hard.sql`](supabase/migrations/20261215200000_init_75hard.sql) est appliquée automatiquement à chaque fusion dans `main`. Sinon, va dans **SQL Editor → New query**, colle le contenu de ce fichier, puis clique sur **Run**.
3. **Fais envoyer un code dans l'e-mail de connexion.** Dans **Authentication → Emails → Templates → Magic Link**, remplace le contenu par :
   ```html
   <h2>Ton code 75 Hard</h2>
   <p>Entre ce code dans l'app : <strong style="font-size:24px">{{ .Token }}</strong></p>
   <p>Ou touche ce lien : <a href="{{ .ConfirmationURL }}">me connecter</a></p>
   ```
   Le code est indispensable quand l'app est installée sur l'écran d'accueil, car le lien s'ouvrirait dans le navigateur et pas dans l'app.
4. **Indique l'adresse du site.** Dans **Authentication → URL Configuration**, mets **Site URL** = `https://hadhok.github.io/50hard/`.
5. **Récupère tes deux identifiants.** Dans **Project Settings → API** (ou le bouton **Connect**), copie la **Project URL** et la clé **anon / publishable**. Ces deux valeurs sont publiques par conception. Ne copie jamais la clé `service_role` / `secret`. Ensuite, au choix :
   - colle-les dans l'app : **⚙︎ → Sauvegarde en ligne chiffrée**. C'est à faire sur chaque téléphone ;
   - ou mets-les dans [`config.js`](config.js). Elles sont alors préremplies pour tous tes appareils.
6. Dans l'app : saisis ton e-mail, puis le code reçu, puis choisis ta phrase secrète.
7. **Ferme les inscriptions.** Une fois ton compte créé, va dans **Authentication → Sign In / Providers** et désactive **Allow new users to sign up**. Personne d'autre ne pourra alors utiliser ton projet.

### Sur un nouveau téléphone

Ouvre l'app, puis touche **« Déjà une sauvegarde ? Récupérer mes données »**. Connecte-toi avec ton e-mail et le code, puis entre ta phrase secrète. Tout revient, photos comprises.

La synchronisation est automatique : quelques secondes après chaque modification, à l'ouverture de l'app, et toutes les 5 minutes. Si deux téléphones modifient des jours différents, les deux modifications sont gardées. Si c'est le même jour, la modification la plus récente l'emporte. L'icône ☁︎ en haut de l'écran indique l'état : ⟳ en cours, ⚠︎ en cas de problème.

## La mettre en ligne (GitHub Pages, gratuit)

1. Fusionne cette branche dans `main`.
2. Sur GitHub : **Settings → Pages → Build and deployment → Deploy from a branch → `main` / `(root)`**.
3. Ouvre `https://<ton-pseudo>.github.io/50hard/` sur ton téléphone.
4. Pour l'installer comme une app :
   - **iPhone (Safari)** : Partager → *Sur l'écran d'accueil*
   - **Android (Chrome)** : menu ⋮ → *Installer l'application*

Une fois installée, l'app marche aussi hors ligne.

## Tester en local

```bash
python3 -m http.server 8000
# puis ouvrir http://localhost:8000
```

## Fichiers

| Fichier | Rôle |
|---|---|
| `index.html` | Structure de la page |
| `styles.css` | Thème sombre, adapté au téléphone |
| `app.js` | Logique de l'app : état, vues, photos, fusion des données |
| `sync.js` | Sauvegarde en ligne : connexion, chiffrement, synchronisation |
| `config.js` | Adresse et clé publique du projet Supabase (facultatif) |
| `supabase/migrations/` | Tables, stockage et règles d'accès, appliqués à Supabase |
| `vendor/` | Bibliothèque Supabase (supabase-js 2.120.1, licence MIT), incluse pour ne dépendre d'aucun CDN |
| `sw.js` | Cache hors ligne. Augmente `VERSION` après chaque modification des fichiers. |
| `manifest.webmanifest`, `icons/` | Installation sur l'écran d'accueil |
