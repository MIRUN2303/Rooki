# Installs the TinyASR speech-to-text stack entirely inside tools/ (no C: disk pollution).
# Usage:  powershell -ExecutionPolicy Bypass -File tools/setup.ps1
$ErrorActionPreference = "Stop"
$venv = Join-Path $PSScriptRoot "venv"
$py = Join-Path $venv "Scripts\python.exe"

if (-not (Test-Path $py)) {
    Write-Host "Creating venv at $venv ..."
    python -m venv $venv
}

Write-Host "Installing pip packages (TinyASR via onnx-asr + FastAPI) ..."
& $py -m pip install --upgrade pip
& $py -m pip install "onnx-asr[cpu,hub]" fastapi uvicorn
# TinyASR support is newer than the last PyPI release; install main until 0.14+ ships.
& $py -m pip install "git+https://github.com/istupakov/onnx-asr"

Write-Host ""
Write-Host "Installing Kokoro TTS ..."
& $py -m pip install kokoro soundfile

Write-Host ""
Write-Host "Downloading TinyASR model (~46MB int4) into tools\models ..."
$env:HF_HOME = Join-Path $PSScriptRoot "models\hf"
& $py -c "import onnx_asr; onnx_asr.load_model('istupakov/tinyasr-onnx', subfolder='en-ru-uk', quantization='int4')"

Write-Host ""
Write-Host "Done. Start the server with:  tools\venv\Scripts\python.exe stt_server.py"
Write-Host "Kokoro TTS will download its model on first run."