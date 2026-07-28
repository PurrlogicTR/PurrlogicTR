# AGENTS.md

## Scope

This project is the browser-based `tour` neuroevolution simulation.

## Invariants

- Keep simulation runs deterministic for a given genome and seed.
- Never use validation or final-test seeds for reproduction.
- Preserve exact `Float32Array` genomes across save, export, import, and resume.
- Changes to training behavior require deterministic tests and an equal-budget audit.

## Validation

Run from this directory:

```powershell
npm test
npm run build
node audit/audit.mjs --rapide
```
