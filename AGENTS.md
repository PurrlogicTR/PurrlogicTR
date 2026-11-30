# AGENTS.md — PrestoOneGit

## Projet

Ce dépôt regroupe trois simulations 3D dans le navigateur : `tour`, `arene`
et `vallon`. Le travail demandé dans cette conversation concerne `arene`.

## Arène

- JavaScript ESM, Vite 7 et Three.js.
- Simulation déterministe et moteur isolé dans `arene/src/sim/engine.js`.
- Les héros sont pilotés par neuro-évolution : ne pas ajouter de comportement
  tactique écrit à la main sans demande explicite.
- Préserver la reproductibilité à graines fixes et le fonctionnement dans les
  Web Workers.

## Commandes

Depuis la racine du dépôt :

```powershell
npm run arene
npm --prefix arene run build
```

## Validation

- Pour un changement de logique : vérifier le résultat avec une exécution
  reproductible, pas seulement une lecture du code.
- Pour un changement visuel : lancer l'application et contrôler le rendu dans
  le navigateur, sur mobile et desktop si l'interface est concernée.
- Garder les changements limités à `arene` sauf nécessité explicitement
  établie.
