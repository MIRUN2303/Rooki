# ROOKI — Fresh-Device Setup (keep everything off C:)

This guide provisions the whole project on a **new Windows machine** so that every
part (React/Vite UI, Electron desktop launcher, local voice/STT, agent bridge,
scheduler/reminders) runs without touching C: except for unavoidable per-user
caches. Read it top to bottom before starting. Every command is copy-paste.

An `opencode` agent on the new device can execute this file end to end: open
`SETUP.md`, run the `PROVISION` block, then verify with the `GATES` block and
the final launch command. Repo root contains `AGENTS.md` that points agents at
this file on first run.

---

## 1. What this project is (the wiring map)

```
src/                React 18 + Vite 6 SPA (BootScreen, main UI, voice, the
                    scheduler/calendar/reminder dock, map panel, floater UI)
electron/main.cjs   Desktop shell. With ROOKI_DEV=1 it ITSELF spawns and owns:
                      · vite          → http://127.0.0.1:5173   (the UI)
                      · agent bridge  → http://127.0.0.1:8766   (tools/agent/server.mjs,
                                                                 whitelisted PowerShell)
                      · STT server    → http://127.0.0.1:8765   (stt_server.py,
                                                                 FastAPI + TinyASR ONNX via onnx-asr
                                                                 (en-ru-uk int4), English-only for now
                                                                 (ru/uk behind ROOKI_STT_ENGLISH_ONLY=0),
                                                                 model cache in tools/models/hf)
                      - TTS server -> http://127.0.0.1:8767   (tts_server.py,
                                                                 FastAPI + Piper ONNX, 8 English
                                                                 voices switchable in Settings ->
                                                                 Audio -> Voice, voices in
                                                                 tools/models/piper)
                    Also: tray icon, floating mini-mode window, IPC.
stt_server.py       Voice input server (TinyASR ONNX via onnx-asr). Model cache + venv live in tools/.
tts_server.py       Voice output server (Piper ONNX). Voice lives in tools/models/piper.
tools/setup.ps1     Builds tools/venv + installs onnx-asr[cpu,hub]/FastAPI/piper-tts +
                    verified models inside the project folder.
start_services.cmd  One-click launcher → just starts Electron; Electron wires
                    everything (no duplicate service spawns).
```

Port contract (do not change): `5173` UI, `8765` STT, `8766` agent, `8767` TTS.

---

## 2. Prerequisites on the new device

| Tool | Version | Why |
|---|---|---|
| Windows 10/11 | — | Electron + PowerShell bridges |
| Git | any recent | clone |
| Node.js | **20.x LTS or 22 LTS** (`node -v`) | Vite 6, Electron 28, Playwright |
| Python **3.12 or 3.13** (`python --version`) | — | `tools/setup.ps1` venv |

Free disk ~ **4 GB** (npm + Electron ~0.7 GB + onnx-asr/piper runtime ~0.35 GB +
TinyASR ONNX model ~46 MB + 8 Piper voices ~500 MB + Playwright Chromium). First run
downloads it all; everything it installs lands in the project folder
(see Env 1.1) - **not** C:\.

> If `python` isn't on PATH but `py` works: `py -3.12` / `py -3.13` are the
> equivalent for the provisioning step below.

---

## 3. PROVISION — one-click (recommended)

After cloning into the project folder, double-click **`setup.cmd`** (or run it from a terminal):

```powershell
setup.cmd
```

A setup window opens and checks your PC first:

- **Already installed** tools are reused: Node.js 20/22, Python 3.12–3.13, system FFmpeg, existing `node_modules`, Playwright Chromium, `tools\venv`, TinyASR models, desktop shortcut.
- **Missing** items are listed with what will be downloaded/installed and the approximate size. Nothing runs until you click **Install / Setup**.
- Everything is provisioned inside the project folder (`tools\node`, `tools\venv`, `tools\models`, `tools\uv`, `tools\cache`). Portable Node/uv are used when the system has none, so no admin rights are needed.
- At the end it creates the **ROOKI** desktop shortcut (with the ROOKI icon) and offers to launch the app.
- **Only manual step after setup:** open ROOKI → Settings → connect **your own** model: your own **Google Gemini API key** or **your own local model server** (Ollama running on your PC, default `http://127.0.0.1:11434`). No server, key or account is bundled or shared by the project.

Run `setup.cmd -Check` to print the detection report without installing anything.

### 3b. Manual PROVISION (optional / developers)

Pick a home folder on a non-C drive, e.g. `D:\rooki` or `E:\dev\rooki`. Replace
paths below with your choice.

### 3.0 Point the tool caches into the project folder (off C:)
```powershell
# Run these in the SAME PowerShell window you will use for the rest of the setup.
$env:ELECTRON_CACHE            = "$env:USERPROFILE\Downloads\rooki-electron-cache" # any non-C folder
# Playwright browsers install INTO the project folder instead of C:\Users\... :
$env:PLAYWRIGHT_BROWSERS_PATH  = "0"
```
- `ELECTRON_CACHE` → where the Electron binary is cached by `npm install`.
- `PLAYWRIGHT_BROWSERS_PATH=0` → browsers go to `node_modules/playwright-core/.local-browsers`
  (they are only needed for the agent's browser tooling; the desktop UI itself does not need them).
- Optional, if you want even npm's cache off C::
  `npm config set cache "$env:USERPROFILE\Downloads\rooki-npm-cache"`

### 3.1 Clone into the project folder (no admin needed)
```powershell
cd /d D:
git clone https://github.com/MIRUN2303/Rooki.git rooki
cd rooki
```

### 3.2 Node dependencies (project folder)
```powershell
npm install
npx playwright install chromium    # agent browser tool (downloads into the project folder)
```

### 3.3 Voice stack - venv + TinyASR (STT) + Piper (TTS) (in tools/)
```powershell
powershell -ExecutionPolicy Bypass -File tools\setup.ps1
```
This creates `tools\venv` (Python 3.12/3.13), installs `onnx-asr[cpu,hub] fastapi uvicorn soundfile python-multipart piper-tts`,
downloads/verifies the TinyASR ONNX model (`istupakov/tinyasr-onnx` en-ru-uk int4, ~46 MB)
into `tools\models\hf`, and 8 Piper English voices (4 female + 4 male, ~500 MB)
into `tools\models\piper`. STT is English-only for now; pick the reply voice in
Settings -> Audio -> Voice (or `system` for the browser Web Speech fallback).
The selected Piper voice is also used by the loading screen from the next launch.
Fast, idempotent: safe to re-run.

### 3.4 Sanity check the wiring
```powershell
setup.cmd -Check        # should report everything OK
npx tsc --noEmit        # must print nothing
npm run selfcheck       # must end with "selfcheck OK"
```

### 3.5 Desktop shortcut
`setup.cmd` creates `ROOKI.lnk` on your Desktop pointing at `start_services.cmd` with `public\rooki.ico`. Re-running setup refreshes it if missing.

---

## 4. GATES — verify services before first launch

```powershell
# 1) Start everything (minimized windows) from the project folder:
start_services.cmd
# 2) Wait ~15s (Electron boots vite, loads TinyASR in the background).
#    The UI should appear; the boot screen shows "stt warming · continues
#    in background", then resolves to green once TinyASR is loaded.
# 3) Service checks:
Get-NetTCPConnection -LocalPort 5173 | Select-Object -First 1 State   # Listen
Get-NetTCPConnection -LocalPort 8766 | Select-Object -First 1 State   # Listen (agent)
Get-NetTCPConnection -LocalPort 8765 | Select-Object -First 1 State   # Listen (STT)
Get-NetTCPConnection -LocalPort 8767 | Select-Object -First 1 State   # Listen (TTS)
Invoke-WebRequest http://127.0.0.1:8765/health -UseBasicParsing | Select-Object StatusCode  # 200
Invoke-WebRequest http://127.0.0.1:8767/health -UseBasicParsing | Select-Object StatusCode  # 200
```

If STT shows *degraded* forever: the venv/model step (3.3) didn't finish — run it
again and restart. The app runs fine without voice; voice just won't be available.

---

## 5. Run modes

| What you want | Command | Notes |
|---|---|---|
| Desktop app with everything wired | `start_services.cmd` | Double-click from anywhere; Electron owns all services |
| Console with live logs of all 4 processes | `npm run dev:desktop` | decor: VITE / STT / AGENT / ELECTRON |
| Just the UI in a browser (STT only) | `npm run dev` | open http://127.0.0.1:5173 |
| Voice backend alone | `npm run dev:stt` | needs the venv from 3.3 |

Quit the desktop app via tray → Quit (or close the window); Electron kills its
child services on exit.

---

## 6. Handoff notes for opencode on this device

- First run: read `AGENTS.md`, then follow this `SETUP.md` PROVISION → GATES → launch.
- The repo is `"type": "module"` — throwaway scripts must be `.cjs` (or valid ESM).
- Never "re-create" the services in scripts or launch strings: `electron/main.cjs`
  is the single owner of process wiring when `ROOKI_DEV=1`. `start_services.cmd`
  intentionally contains no service spawns anymore (this fixed a duplicate-spawn
  race from the old hardcoded launcher).
- The calendar container is width-locked to the right dock
  `clamp(300px, 24vw, 380px)`; the interior CSS uses `repeat(7, minmax(0,1fr))`
  grids and `.scheduler-panel { display:flex; flex-direction:column }` — that
  column is load-bearing (base `.panel-shell` sets no direction; dropping it
  recreates the "calendar glitch", see commit `cc93ace`).

---

## 7. Troubleshooting

| Symptom | Fix |
|---|---|
| Electron window stays dark / blank, relaunches | Vite was still starting; it retries every 700 ms. Give it 30s. |
| "stt warming" never resolves | Re-run `tools\setup.ps1`; confirm `tools\venv\Scripts\python.exe` is Python 3.12+ and `tools\models\hf\hub\models--istupakov--tinyasr-onnx` has the cached ONNX model files. |
| Port 8765/8766/8767 already listening | A stale run owns it; STT/TTS self-reuse :8765/:8767. Kill the extra node/python and relaunch. |
| Voice sounds robotic / old Web Speech voice | Check Settings -> Audio -> Voice (pick a Piper voice, not `system`), make sure TTS server (:8767) is loaded - run `tools\setup.ps1`, check `http://127.0.0.1:8767/health`; voice falls back to Web Speech until ready. |
| `python` not recognized in setup.ps1 | Install Python 3.12 and re-open the terminal; or run `py -3.12` equivalents manually. |
| Voice hears nothing | Check microphone permission in Windows + that :8765 answers (Section 4). |