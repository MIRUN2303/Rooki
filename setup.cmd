@echo off
rem ROOKI one-click setup - shows what needs installing, asks approval, then
rem provisions everything inside this folder and creates the desktop shortcut.
setlocal
set "PS=powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\setup_gui.ps1" %*"
%PS%
if errorlevel 1 pause
