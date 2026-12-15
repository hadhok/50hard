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

Tout reste **sur le téléphone** : les journées dans `localStorage`, les photos dans IndexedDB. Rien ne part sur un serveur.

⚠️ Si tu vides les données du navigateur, tout est perdu. Fais régulièrement une sauvegarde : **⚙︎ → Sauvegarde complète**. Ça crée un fichier JSON, et **Restaurer** le recharge.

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
| `app.js` | Toute la logique : état, vues, photos, sauvegardes |
| `sw.js` | Cache hors ligne. Augmente `VERSION` après chaque modification des fichiers. |
| `manifest.webmanifest`, `icons/` | Installation sur l'écran d'accueil |
