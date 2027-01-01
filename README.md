<p align="center">
  <img src="public/icon.png" alt="ROOKI AI Desktop Assistant logo" width="128" height="128" />
</p>

<h1 align="center">ROOKI — Voice-First AI Desktop Assistant for Windows</h1>

<p align="center">
  <strong>A local-first AI companion that listens, talks, remembers, researches, paints diagrams, controls your screen, manages your calendar and routes your map — then steps aside into a tiny floating card while it works.</strong>
</p>

<p align="center">
  <a href="https://github.com/MIRUN2303/Rooki/stargazers"><img src="https://img.shields.io/github/stars/MIRUN2303/Rooki?style=for-the-badge&logo=github&color=8b5cf6" alt="GitHub stars" /></a>
  <a href="https://github.com/MIRUN2303/Rooki/forks"><img src="https://img.shields.io/github/forks/MIRUN2303/Rooki?style=for-the-badge&logo=github&color=6d28d9" alt="GitHub forks" /></a>
  <a href="https://github.com/MIRUN2303/Rooki/issues"><img src="https://img.shields.io/github/issues/MIRUN2303/Rooki?style=for-the-badge&logo=github&color=a78bfa" alt="GitHub issues" /></a>
  <img src="https://img.shields.io/badge/Platform-Windows%2010%20%7C%2011-0ea5e9?style=for-the-badge&logo=windows" alt="Windows 10 and 11" />
</p>

<p align="center">
  <img src="https://img.shields.io/badge/React-18-61dafb?style=flat-square&logo=react&logoColor=black" alt="React 18" />
  <img src="https://img.shields.io/badge/TypeScript-5-3178c6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Vite-6-646cff?style=flat-square&logo=vite&logoColor=white" alt="Vite 6" />
  <img src="https://img.shields.io/badge/Electron-28-47848f?style=flat-square&logo=electron&logoColor=white" alt="Electron" />
  <img src="https://img.shields.io/badge/Speech-TinyASR-22c55e?style=flat-square" alt="Local speech-to-text" />
  <img src="https://img.shields.io/badge/LLM-Ollama%20%7C%20Groq%20%7C%20Gemini-f59e0b?style=flat-square" alt="AI providers: Ollama, Groq, Gemini" />
</p>

---

## What is ROOKI?

**ROOKI** is an open-source, voice-controlled **AI desktop assistant** built with **Electron, React, TypeScript and Vite**. It runs as a sleek Windows desktop app: always-on voice capture with local **speech-to-text (TinyASR, English + Tamil/Indic)**, natural spoken replies, persistent memory, and an AI agent that can actually operate tools on your computer.

Unlike a plain chatbot, ROOKI lives on your desktop with a real interface: a **research dock**, **image results**, **calendar & reminders**, **interactive map with live-location routing**, **YouTube Music/Video player with queueing**, **chart + diagram panels**, and a **minimized floating mini-card** that keeps a live audio wave, chat history and notifications visible while other windows are in use.

> **Keywords:** AI desktop assistant, voice assistant for Windows, open-source AI companion, local speech-to-text, Electron AI agent, React TypeScript AI app, personal AI assistant, local-first assistant.

---

## Key Features

- **Always-on voice conversation** — speaks, listens, supports barge-in ("stop"), and captures the first utterance after every reply without repeating yourself.
- **Local speech-to-text** — TinyASR 0.3.0 with English + Tamil/Telugu/Kannada/Malayalam packs in a local FastAPI server on port `8765`; Tamil and English are auto-detected, no cloud STT needed.
- **Configurable AI brain** — local **Ollama** or cloud **Groq / Gemini** through one provider layer, with tool calling, planning and structured output.
- **Long-term memory** — remembers facts, preferences, names and projects; recall, decay and session summaries across restarts.
- **AI diagram painter** — requests like *"draw a diagram of the water cycle"* fetch a reference image and paint the left panel with **reference-traced curved brush strokes** while showing the source reference on the right.
- **Research & sources** — live web research with process steps, AI summary, source links and validated image search shown in a dedicated dock.
- **AI-adjustable layout** — ROOKI can open, close, switch and resize panels per tab (`compact`, `medium`, `wide`, `full`) with arrangement commands like *"make the calendar wide"*; layout sizes persist between sessions.
- **Smart calendar & reminder scheduler** — one-shot, weekly and daily reminders, month/day/list views, task follow-up notifications and desktop alerts.
- **Interactive map** — Leaflet map with places, live-location permission flow, route planning and distances, and draggable overlay cards.
- **YouTube Music & video widget** — retro TV player with a queue; *"add X to the queue"* or *"play X next"* appends the next track without interrupting or reloading the current song.
- **Media-aware task confirmation** — if music is playing when you assign another task, ROOKI asks whether to keep the music playing in the background or stop and close the player (or acts immediately if you already said which).
- **Screen, cursor, apps & files tools** — can read the screen, move/click the cursor, scroll/drag, open/focus/close desktop apps, and browse/read/write files through a whitelisted local agent bridge.
- **Minimized floating card** — when a task sends ROOKI to the background it shrinks into a tiny always-on-top card with waveform rings (animated during listening and speaking), scrollable chat history and notifications.
- **Draggable popups & polished UI** — draggable map overlays, location cards and toast notifications; glass UI with dark violet theme, retro TV media panel and animated boot screen.

---

## Tech Stack

| Layer | Technology |
|---|---|
| Desktop shell | **Electron 28** (Windows tray, floating window, IPC, auto service orchestration) |
| UI | **React 18**, **TypeScript 5**, **Vite 6**, custom CSS |
| STT | **Python FastAPI + TinyASR 0.3.0** (`tinyasr`), verified English + Indic models in `tools/models/tinyasr` |
| LLM providers | **Ollama** (local), **Groq**, **Gemini** |
| Map | **Leaflet** + routing/geocoding |
| Agent bridge | **Node.js** local server on port `8766` + **Playwright** Chromium for browser/image work |
| Local storage | Browser `localStorage` + Electron userData for settings, memory, layout and scheduler state |

---

## Quick Start (Windows)

> Full fresh-device instructions live in **[SETUP.md](SETUP.md)**. Requirements: Windows 10/11, ~3 GB free disk. Node.js 20/22 and Python 3.12/3.13 are detected if present; if missing, setup installs portable copies inside the project folder.

```powershell
# 1. Clone
git clone https://github.com/MIRUN2303/Rooki.git
cd Rooki

# 2. Run the one-click setup
setup.cmd
```

`setup.cmd` opens a window listing what is already on your PC and what needs downloading (Node, Electron/Vite packages, Playwright Chromium, FFmpeg, Python venv + TinyASR model), waits for your approval, then installs everything inside the project folder and creates the **ROOKI** desktop shortcut. After setup, open ROOKI and in **Settings** connect **your own** model: either your own **Google Gemini API key** or **your own local model server** (e.g. Ollama running on your PC at `http://127.0.0.1:11434`). No server, key or account is bundled or shared — each user connects their own. That is the only manual step.

> CLI-only alternative (no window): `setup.cmd -Check` prints the detection report; `npm install`, `npx playwright install chromium`, and `powershell -ExecutionPolicy Bypass -File tools\setup.ps1` do the same steps manually.

```powershell
# 3. Launch the full desktop app (or double-click the ROOKI desktop shortcut)
start_services.cmd
```

### Developer commands

```powershell
npm run dev:desktop   # Vite UI :5173 + STT :8765 + agent :8766 + Electron
npm run selfcheck     # assertion-based project self-check
npm run build         # TypeScript check + production Vite build
npm run desktop:build # package a Windows installer via electron-builder
```

### Local port contract

| Port | Service |
|---|---|
| `5173` | Vite UI (dev) |
| `8765` | Local STT server |
| `8766` | Agent bridge (tools, browser, paint studio) |

---

## Project Structure

```text
src/                 React + TypeScript app (App, voice pipeline, scheduler,
                     map, panels, tools, memory, providers, UI control, layout)
electron/            Desktop shell (main.cjs, preload, floater mini-card)
stt_server.py        Local TinyASR speech-to-text server (English + Tamil/Indic)
tools/agent/         Local agent bridge (server.mjs, Playwright paint studio)
setup.cmd            One-click setup launcher (opens tools/setup_gui.ps1 window)
tools/setup_gui.ps1  Setup GUI: detects installed tools, asks approval, installs
tools/setup.ps1      Python venv + STT model provisioning (CLI)
tests/selfcheck.ts   Automated self-check suite
SETUP.md             Complete fresh-machine provisioning + gates
```

---

## How It Works

1. **Voice in** → mic analyser detects real speech → MediaRecorder captures the utterance → local STT server transcribes it.
2. **Understanding** → the assistant reasons over conversation, memory, working state and a live tool catalog.
3. **Action** → tools run inside the app (UI layout, research, images, calendar, map, music queue, diagrams) or through the whitelisted local bridge (apps, files, screen, cursor, browser).
4. **Reply** → answer is shown in chat, spoken aloud, mirrored to the minimized card, and persisted to memory when useful.

---

## Search & Topic Keywords

`ai-desktop-assistant` · `voice-assistant` · `windows-assistant` · `electron` · `react` · `typescript` · `vite` · `open-source-ai` · `local-first` · `speech-to-text` · `tinyasr` · `tamil-speech-recognition` · `ai-agent` · `tool-calling` · `ollama` · `groq` · `gemini` · `diagram-generator` · `calendar` · `reminders` · `leaflet-map` · `youtube-music-player` · `personal-assistant` · `productivity-app`

---

## Contributing

Issues and pull requests are welcome. Run `npx tsc --noEmit`, `npm run selfcheck` and `npm run build` before opening a PR.

If ROOKI helps you, a ⭐ on GitHub helps others discover the project.
