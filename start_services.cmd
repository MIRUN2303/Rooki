@echo off
rem One-click desktop launcher. Works from any folder/device because it only
rem ever refers to its own directory (%~dp0). Everything else is wired by the
rem Electron main process (electron/main.cjs): with ROOKI_DEV=1 it starts
rem vite (5173), the agent bridge (8766) and the STT server (8765) itself, so
rem there is no duplicate-spawn race. Do not re-add services here.
setlocal
set ELECTRON_RUN_AS_NODE=
set ROOKI_DEV=1
if exist "%~dp0tools\node\node.exe" set "PATH=%~dp0tools\node;%PATH%"
cd /d "%~dp0"
start /min "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0."