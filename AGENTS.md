# ROOKI — notes for agents

## First run on a new machine (PROVISIONING)
Before doing any other work in this checkout, follow `SETUP.md` end to end:
1. read the wiring map (§1) and prerequisites (§2),
2. run the PROVISION block (§3: clone is done — run npm install, tools/setup.ps1,
   playwright chromium),
3. run the GATES block (§4) and launch with `start_services.cmd` (§5).

The machine may have no services running and no `tools/venv` yet — that is
expected and NOT a bug.

## Boundaries
- `electron/main.cjs` is the single owner of service wiring when `ROOKI_DEV=1`
  (vite :5173, agent :8766, stt :8765). Do not wrap or duplicate those spawns in
  new scripts/launchers. `start_services.cmd` is intentionally minimal.
- Keep the installed stack self-contained in the project folder (venv, models,
  node_modules, playwright browsers). Nothing in the repo may write to C:\
  besides per-user caches and Electron userData.
- The scheduler interior CSS depends on
  `.scheduler-panel { display:flex; flex-direction:column }` and
  `repeat(7, minmax(0,1fr))` grid tracks — the dock width is
  `clamp(300px, 24vw, 380px)`. See commit `cc93ace`.

## Gates (run before finishing any task)
- `npx tsc --noEmit`   → clean
- `npm run selfcheck`  → ends "selfcheck OK"
- `npm run build`      → green (chunk-size warning is expected)