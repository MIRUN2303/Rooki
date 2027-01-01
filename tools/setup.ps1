# Installs the TinyASR ONNX speech-to-text stack entirely inside tools/ (no admin, no C: pollution).
# Usage:  powershell -ExecutionPolicy Bypass -File tools/setup.ps1 [-PythonExe <path>]
param([string]$PythonExe = "")
$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$root = Split-Path -Parent $PSScriptRoot
$venv = Join-Path $PSScriptRoot "venv"
$py = Join-Path $venv "Scripts\python.exe"

function Find-SystemPython {
    $candidates = @()
    if ($PythonExe) { $candidates += @{ exe = $PythonExe; pre = @() } }
    $candidates += @{ exe = "py"; pre = @("-3.12") }
    $candidates += @{ exe = "py"; pre = @("-3.13") }
    $candidates += @{ exe = "python"; pre = @() }
    foreach ($c in $candidates) {
        try {
            $ver = & $c.exe @($c.pre) -c "import sys; print(str(sys.version_info[0])+'.'+str(sys.version_info[1]))" 2>$null
            if ($LASTEXITCODE -ne 0 -or -not $ver) { continue }
            $parts = "$ver".Trim().Split(".")
            $maj = [int]$parts[0]; $min = [int]$parts[1]
            if ($maj -eq 3 -and $min -ge 12 -and $min -le 13) {
                return @{ exe = $c.exe; pre = $c.pre; ver = "$maj.$min" }
            }
        } catch { }
    }
    return $null
}

$needVenv = $true
if (Test-Path $py) {
    $venvVer = & $py -c "import sys; print(str(sys.version_info[0])+'.'+str(sys.version_info[1]))" 2>$null
    if ($LASTEXITCODE -eq 0 -and $venvVer -match '^3\.(12|13)$') {
        $needVenv = $false
    } else {
        Write-Host "Existing venv uses Python $venvVer; TinyASR needs 3.12+ - recreating ..."
        Remove-Item $venv -Recurse -Force
    }
}

if ($needVenv) {
    $p = Find-SystemPython
    if ($p) {
        Write-Host "Creating venv at $venv with Python $($p.ver) ..."
        & $p.exe @($p.pre) -m venv $venv
        if ($LASTEXITCODE -ne 0) { throw "Could not create venv with $($p.exe)" }
    } else {
        Write-Host "No Python 3.12-3.13 found - using uv to provision a project-local Python 3.12 ..."
        $uvDir = Join-Path $PSScriptRoot "uv"
        $uv = Join-Path $uvDir "uv.exe"
        if (-not (Test-Path $uv)) {
            New-Item -ItemType Directory -Force -Path $uvDir | Out-Null
            $zip = Join-Path $uvDir "uv.zip"
            Write-Host "Downloading uv ..."
            Invoke-WebRequest -Uri "https://github.com/astral-sh/uv/releases/latest/download/uv-x86_64-pc-windows-msvc.zip" -OutFile $zip -UseBasicParsing
            Expand-Archive -Path $zip -DestinationPath $uvDir -Force
            Remove-Item $zip -Force -ErrorAction SilentlyContinue
            if (-not (Test-Path $uv)) { throw "uv download failed" }
        }
        $env:UV_PYTHON_INSTALL_DIR = Join-Path $PSScriptRoot "python"
        & $uv python install 3.12
        if ($LASTEXITCODE -ne 0) { throw "uv could not install Python 3.12" }
        & $uv venv --seed --python 3.12 $venv
        if ($LASTEXITCODE -ne 0) { throw "uv could not create venv" }
    }
}

if (-not (Test-Path $py)) { throw "venv python missing at $py" }

Write-Host "Installing pip packages (TinyASR ONNX via onnx-asr + FastAPI + Piper TTS) ..."
& $py -m pip install --upgrade pip
& $py -m pip install "onnx-asr[cpu,hub]" fastapi uvicorn soundfile python-multipart piper-tts
if ($LASTEXITCODE -ne 0) { throw "pip install failed" }

Write-Host ""
Write-Host "Downloading/verifying TinyASR ONNX model (en-ru-uk int4, ~46 MB) into tools\models\hf ..."
& $py (Join-Path $root "stt_server.py") --download-models
if ($LASTEXITCODE -ne 0) { throw "TinyASR model download failed" }

Write-Host ""
Write-Host "Downloading/verifying Piper voice (~63 MB) into tools\models\piper ..."
& $py (Join-Path $root "tts_server.py") --download-models
if ($LASTEXITCODE -ne 0) { throw "Piper voice download failed" }

Write-Host ""
Write-Host "Done. Start the servers with:  tools\venv\Scripts\python.exe stt_server.py  and  tools\venv\Scripts\python.exe tts_server.py"
