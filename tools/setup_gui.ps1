# ROOKI one-click setup (GUI). Detects what is already on the machine, shows
# what needs installing/downloading, waits for approval, then provisions
# everything inside the project folder and creates the desktop shortcut.
# Usage:  setup.cmd            (GUI)
#         setup.cmd -Check     (print the detection report, install nothing)
param([switch]$Check, [switch]$SelfTest)

$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$ProgressPreference = "SilentlyContinue"

$Root = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path (Join-Path $Root "package.json"))) { $Root = $PSScriptRoot }
$NodeDir = Join-Path $Root "tools\node"
$VenvPy = Join-Path $Root "tools\venv\Scripts\python.exe"
$Ffmpeg = Join-Path $Root "tools\sona\ffmpeg.exe"
$ModelDir = Join-Path $Root "tools\models\hf\hub\models--istupakov--tinyasr-onnx"
$NodeVersion = "v22.12.0"
$FfmpegUrl = "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip"

function Get-NodeInfo {
    $portable = Join-Path $NodeDir "node.exe"
    $cands = @()
    if (Test-Path $portable) { $cands += $portable }
    $sys = Get-Command node.exe -ErrorAction SilentlyContinue
    if ($sys) { $cands += $sys.Source }
    foreach ($exe in $cands) {
        try {
            $v = (& $exe -v 2>$null)
            if ($LASTEXITCODE -eq 0 -and $v -match "^v(\d+)\.") {
                if ([int]$Matches[1] -ge 20) {
                    return @{ ok = $true; exe = $exe; dir = (Split-Path -Parent $exe); ver = "$v".Trim() }
                }
            }
        } catch { }
    }
    return @{ ok = $false }
}

function Get-PythonInfo {
    $cands = @(
        @{ exe = "py"; pre = @("-3.12") },
        @{ exe = "py"; pre = @("-3.13") },
        @{ exe = "python"; pre = @() }
    )
    foreach ($c in $cands) {
        try {
            $ver = & $c.exe @($c.pre) -c "import sys; print(str(sys.version_info[0])+'.'+str(sys.version_info[1]))" 2>$null
            if ($LASTEXITCODE -ne 0 -or -not $ver) { continue }
            $parts = "$ver".Trim().Split(".")
            $maj = [int]$parts[0]; $min = [int]$parts[1]
            if ($maj -eq 3 -and $min -ge 12 -and $min -le 13) {
                return @{ ok = $true; exe = $c.exe; pre = $c.pre; ver = "$maj.$min" }
            }
        } catch { }
    }
    return @{ ok = $false }
}

function Test-VenvReady {
    if (-not (Test-Path $VenvPy)) { return $false }
    try {
        & $VenvPy -c "import onnx_asr, fastapi, uvicorn, soundfile, python_multipart, piper_tts" 2>$null | Out-Null
        return ($LASTEXITCODE -eq 0)
    } catch { return $false }
}

function Test-TtsModelReady {
    $dir = Join-Path $Root "tools\models\piper"
    if (-not (Test-Path $dir)) { return $false }
    $f = @(Get-ChildItem $dir -File -Filter "*.onnx" -ErrorAction SilentlyContinue | Where-Object { $_.Length -gt 10MB })
    return ($f.Count -gt 0)
}

function Test-ModelReady {
    if (-not (Test-Path $ModelDir)) { return $false }
    $f = @(Get-ChildItem $ModelDir -Recurse -File -Filter "*.onnx" -ErrorAction SilentlyContinue | Where-Object { $_.Length -gt 1MB })
    return ($f.Count -ge 3)
}

function Test-Ffmpeg {
    if (Test-Path $Ffmpeg) { return @{ ok = $true; how = "bundled tools\sona\ffmpeg.exe" } }
    $sys = Get-Command ffmpeg.exe -ErrorAction SilentlyContinue
    if ($sys) { return @{ ok = $true; how = "system ffmpeg" } }
    return @{ ok = $false }
}

function Test-Playwright {
    $local = Join-Path $Root "node_modules\playwright-core\.local-browsers"
    if (Test-Path $local) {
        $f = Get-ChildItem $local -Directory -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($f) { return $true }
    }
    $ms = Join-Path $env:LOCALAPPDATA "ms-playwright"
    if (Test-Path $ms) {
        $f = Get-ChildItem $ms -Directory -Filter "chromium*" -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($f) { return $true }
    }
    return $false
}

function Test-NpmDeps {
    return (Test-Path (Join-Path $Root "node_modules\electron\dist\electron.exe")) -and
           (Test-Path (Join-Path $Root "node_modules\vite\bin\vite.js"))
}

function Get-ShortcutPath {
    $desktop = [Environment]::GetFolderPath("Desktop")
    if (-not $desktop) { $desktop = Join-Path $env:USERPROFILE "Desktop" }
    $desktop = [Environment]::ExpandEnvironmentVariables($desktop)
    return (Join-Path $desktop "ROOKI.lnk")
}

function Test-Shortcut {
    $lnk = Get-ShortcutPath
    if (-not (Test-Path $lnk)) { return $false }
    try {
        $ws = New-Object -ComObject WScript.Shell
        $s = $ws.CreateShortcut($lnk)
        $target = Join-Path $Root "start_services.cmd"
        return ($s.TargetPath -ieq $target)
    } catch { return $false }
}

function Build-Plan {
    $node = Get-NodeInfo
    $py = Get-PythonInfo
    $venv = Test-VenvReady
    $model = (Test-ModelReady) -and (Test-TtsModelReady)
    $ff = Test-Ffmpeg
    $pw = Test-Playwright
    $deps = Test-NpmDeps
    $shortcut = Test-Shortcut

    $items = @()
    $items += @{
        id = "node"; name = "Node.js 20/22"
        status = if ($node.ok) { "Found: $($node.ver) ($(Split-Path -Leaf (Split-Path -Parent $node.exe))\$(Split-Path -Leaf $node.exe))" } else { "Not found" }
        plan = if ($node.ok) { "Use existing" } else { "Download portable Node $NodeVersion into tools\node (~30 MB)" }
        need = (-not $node.ok); size = 30
    }
    $items += @{
        id = "deps"; name = "Node packages (Electron, Vite, React)"
        status = if ($deps) { "Installed" } else { "Not installed" }
        plan = if ($deps) { "Use existing" } else { "npm install (~450 MB)" }
        need = (-not $deps); size = 450
    }
    $items += @{
        id = "playwright"; name = "Playwright Chromium (agent browser)"
        status = if ($pw) { "Installed" } else { "Not installed" }
        plan = if ($pw) { "Use existing" } else { "Download Chromium into project (~150 MB)" }
        need = (-not $pw); size = 150
    }
    $items += @{
        id = "ffmpeg"; name = "FFmpeg (voice audio conversion)"
        status = if ($ff.ok) { "Found: $($ff.how)" } else { "Not found" }
        plan = if ($ff.ok) { "Use existing" } else { "Download portable ffmpeg into tools\sona (~100 MB)" }
        need = (-not $ff.ok); size = 100
    }
    $items += @{
        id = "python"; name = "Python 3.12-3.13"
        status = if ($venv) { "Found: project venv" } elseif ($py.ok) { "Found: Python $($py.ver)" } else { "Not found" }
        plan = if ($venv) { "Use existing venv" } elseif ($py.ok) { "Create venv from system Python" } else { "Download uv + project-local Python 3.12 (~40 MB)" }
        need = ((-not $venv) -and (-not $py.ok)); size = 40
    }
    $items += @{
        id = "stt"; name = "Voice stack (TinyASR + Piper TTS + models)"
        status = if ($venv -and $model) { "Installed" } elseif ($venv) { "Packages OK, model missing" } else { "Not installed" }
        plan = if ($venv -and $model) { "Use existing" } else { "Install packages + download models (~550 MB)" }
        need = (-not ($venv -and $model)); size = 550
    }
    $items += @{
        id = "shortcut"; name = "Desktop shortcut (ROOKI.lnk)"
        status = if ($shortcut) { "Present" } else { "Not created" }
        plan = if ($shortcut) { "Use existing" } else { "Create desktop shortcut with ROOKI icon" }
        need = (-not $shortcut); size = 0
    }
    return $items
}

$plan = Build-Plan

if ($Check) {
    "ROOKI SETUP REPORT  root=$Root"
    foreach ($it in $plan) {
        "{0,-8} {1,-38} {2}" -f $(if ($it.need) { "INSTALL" } else { "OK" }), $it.name, $it.status
        if ($it.need) { "         -> $($it.plan)" }
    }
    $todo = $plan | Where-Object { $_.need }
    if ($todo) {
        $mb = 0
        foreach ($t in $todo) { $mb += $t.size }
        "TOTAL download ~$mb MB"
    } else {
        "Everything is ready."
    }
    exit 0
}

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

$form = New-Object System.Windows.Forms.Form
$form.Text = "ROOKI Setup"
$form.Size = New-Object System.Drawing.Size(780, 640)
$form.StartPosition = "CenterScreen"
$form.FormBorderStyle = "FixedDialog"
$form.MaximizeBox = $false
$form.BackColor = [System.Drawing.Color]::FromArgb(15, 20, 32)
$form.ForeColor = [System.Drawing.Color]::FromArgb(230, 237, 255)
$form.Font = New-Object System.Drawing.Font("Segoe UI", 9)

$head = New-Object System.Windows.Forms.Label
$head.Text = "ROOKI Setup - review what will be installed"
$head.Font = New-Object System.Drawing.Font("Segoe UI", 13, [System.Drawing.FontStyle]::Bold)
$head.Location = New-Object System.Drawing.Point(16, 14)
$head.Size = New-Object System.Drawing.Size(740, 28)
$form.Controls.Add($head)

$sub = New-Object System.Windows.Forms.Label
$sub.Text = "Already-installed tools are reused. Missing items are installed inside this project folder. Nothing runs until you click Install."
$sub.Location = New-Object System.Drawing.Point(18, 44)
$sub.Size = New-Object System.Drawing.Size(740, 32)
$sub.ForeColor = [System.Drawing.Color]::FromArgb(160, 180, 215)
$form.Controls.Add($sub)

$list = New-Object System.Windows.Forms.ListView
$list.Location = New-Object System.Drawing.Point(16, 82)
$list.Size = New-Object System.Drawing.Size(736, 260)
$list.View = "Details"
$list.FullRowSelect = $true
$list.GridLines = $true
$list.BackColor = [System.Drawing.Color]::FromArgb(22, 30, 48)
$list.ForeColor = [System.Drawing.Color]::FromArgb(230, 237, 255)
[void]$list.Columns.Add("Component", 200)
[void]$list.Columns.Add("Detected on your system", 220)
[void]$list.Columns.Add("What setup will do", 300)
$form.Controls.Add($list)

$rowByItem = @{}
foreach ($it in $plan) {
    $lvi = New-Object System.Windows.Forms.ListViewItem($it.name)
    [void]$lvi.SubItems.Add($it.status)
    [void]$lvi.SubItems.Add($it.plan)
    if ($it.need) { $lvi.ForeColor = [System.Drawing.Color]::FromArgb(255, 196, 120) }
    else { $lvi.ForeColor = [System.Drawing.Color]::FromArgb(140, 230, 170) }
    [void]$list.Items.Add($lvi)
    $rowByItem[$it.id] = $lvi
}

$todo = @($plan | Where-Object { $_.need })
$totalMb = 0
foreach ($t in $todo) { $totalMb += $t.size }
if ($todo.Count -eq 0) {
    $summary = "Everything is already installed. You can create/refresh the shortcut or close this window."
} else {
    $summary = "Will install: " + (($todo | ForEach-Object { $_.name }) -join ", ") + "  (~$totalMb MB download)"
}
$sumLbl = New-Object System.Windows.Forms.Label
$sumLbl.Text = $summary
$sumLbl.Location = New-Object System.Drawing.Point(18, 350)
$sumLbl.Size = New-Object System.Drawing.Size(736, 22)
$sumLbl.ForeColor = [System.Drawing.Color]::FromArgb(255, 210, 140)
$form.Controls.Add($sumLbl)

$note = New-Object System.Windows.Forms.Label
$note.Text = "After setup: open ROOKI, go to Settings and connect YOUR OWN model - either your Google Gemini API key or your own local model server (e.g. Ollama running on your PC at http://127.0.0.1:11434). Nothing is bundled or shared."
$note.Location = New-Object System.Drawing.Point(18, 374)
$note.Size = New-Object System.Drawing.Size(736, 32)
$note.ForeColor = [System.Drawing.Color]::FromArgb(160, 180, 215)
$form.Controls.Add($note)

$log = New-Object System.Windows.Forms.TextBox
$log.Location = New-Object System.Drawing.Point(16, 414)
$log.Size = New-Object System.Drawing.Size(736, 128)
$log.Multiline = $true
$log.ReadOnly = $true
$log.ScrollBars = "Vertical"
$log.BackColor = [System.Drawing.Color]::FromArgb(8, 12, 20)
$log.ForeColor = [System.Drawing.Color]::FromArgb(190, 210, 240)
$log.Font = New-Object System.Drawing.Font("Consolas", 8.5)
$form.Controls.Add($log)

$btnInstall = New-Object System.Windows.Forms.Button
$btnInstall.Text = "Install / Setup"
$btnInstall.Location = New-Object System.Drawing.Point(516, 556)
$btnInstall.Size = New-Object System.Drawing.Size(140, 34)
$btnInstall.BackColor = [System.Drawing.Color]::FromArgb(80, 110, 220)
$btnInstall.ForeColor = [System.Drawing.Color]::White
$btnInstall.FlatStyle = "Flat"
$form.Controls.Add($btnInstall)

$btnClose = New-Object System.Windows.Forms.Button
$btnClose.Text = "Cancel"
$btnClose.Location = New-Object System.Drawing.Point(662, 556)
$btnClose.Size = New-Object System.Drawing.Size(90, 34)
$btnClose.FlatStyle = "Flat"
$form.Controls.Add($btnClose)
$btnClose.Add_Click({ $form.Close() })

function Add-Log([string]$text) {
    $log.AppendText("$text`r`n")
    $log.SelectionStart = $log.TextLength
    $log.ScrollToCaret()
    [System.Windows.Forms.Application]::DoEvents()
}

function Set-Row([string]$id, [string]$state) {
    $rowByItem[$id].SubItems[2].Text = $state
    $rowByItem[$id].ForeColor = [System.Drawing.Color]::FromArgb(140, 230, 170)
    [System.Windows.Forms.Application]::DoEvents()
}

function Invoke-Step([string]$id, [string]$label, [scriptblock]$body) {
    Add-Log "== $label =="
    $ErrorActionPreference = "Continue"
    $global:LASTEXITCODE = 0
    try {
        & $body 2>&1 | ForEach-Object { Add-Log "$_" }
        if ($global:LASTEXITCODE -ne 0) { throw "exit code $global:LASTEXITCODE" }
        Set-Row $id "Done"
    } catch {
        Add-Log "FAILED: $($_.Exception.Message)"
        Set-Row $id "Failed: $($_.Exception.Message)"
        throw
    }
}

function Get-InstallNode {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $url = "https://nodejs.org/dist/$NodeVersion/node-$NodeVersion-win-x64.zip"
    $tmp = Join-Path $env:TEMP "rooki-node.zip"
    $tmpDir = Join-Path $env:TEMP "rooki-node-extract"
    Add-Log "Downloading $url ..."
    Invoke-WebRequest -Uri $url -OutFile $tmp -UseBasicParsing
    if (Test-Path $tmpDir) { Remove-Item $tmpDir -Recurse -Force }
    [System.IO.Compression.ZipFile]::ExtractToDirectory($tmp, $tmpDir)
    $inner = Get-ChildItem $tmpDir -Directory | Select-Object -First 1
    if (-not $inner) { throw "Node archive layout unexpected" }
    if (Test-Path $NodeDir) { Remove-Item $NodeDir -Recurse -Force }
    New-Item -ItemType Directory -Force -Path $NodeDir | Out-Null
    Copy-Item (Join-Path $inner.FullName "*") $NodeDir -Recurse -Force
    Remove-Item $tmp -Force -ErrorAction SilentlyContinue
    Remove-Item $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
}

function Get-NpmExe {
    $inNode = Join-Path $NodeDir "npm.cmd"
    if (Test-Path $inNode) { return $inNode }
    $sys = Get-Command npm.cmd -ErrorAction SilentlyContinue
    if ($sys) { return $sys.Source }
    throw "npm not found"
}

$script:NodeExe = $null
$script:NodeBin = $null

function Install-Everything {
    $btnInstall.Enabled = $false
    $btnClose.Enabled = $false
    try {
        # Node first so npm/npx exist for later steps
        $node = Get-NodeInfo
        if (-not $node.ok) {
            Invoke-Step "node" "Installing portable Node.js $NodeVersion" { Get-InstallNode }
            $node = Get-NodeInfo
        } else {
            Set-Row "node" "Using $($node.ver)"
        }
        if (-not $node.ok) { throw "Node.js is still not available" }
        $script:NodeExe = $node.exe
        $script:NodeBin = $node.dir
        $env:PATH = "$($node.dir);$env:PATH"

        $npm = Get-NpmExe

        if (-not (Test-NpmDeps)) {
            Invoke-Step "deps" "Installing Node packages (npm install)" {
                Push-Location $Root
                try {
                    $env:ELECTRON_CACHE = Join-Path $Root "tools\cache\electron"
                    & $npm install --no-audit --no-fund
                } finally { Pop-Location }
            }
        } else { Set-Row "deps" "Already installed" }

        if (-not (Test-Playwright)) {
            Invoke-Step "playwright" "Installing Playwright Chromium into project" {
                Push-Location $Root
                try {
                    $env:PLAYWRIGHT_BROWSERS_PATH = "0"
                    $nodeCmd = if ($script:NodeExe) { $script:NodeExe } else { "node" }
                    & $nodeCmd (Join-Path $Root "node_modules\playwright\cli.js") install chromium
                } finally { Pop-Location }
            }
        } else { Set-Row "playwright" "Already installed" }

        if (-not (Test-Ffmpeg).ok) {
            Invoke-Step "ffmpeg" "Downloading portable FFmpeg" {
                Add-Type -AssemblyName System.IO.Compression.FileSystem
                $tmp = Join-Path $env:TEMP "rooki-ffmpeg.zip"
                $dir = Join-Path $env:TEMP "rooki-ffmpeg-extract"
                Invoke-WebRequest -Uri $FfmpegUrl -OutFile $tmp -UseBasicParsing
                if (Test-Path $dir) { Remove-Item $dir -Recurse -Force }
                [System.IO.Compression.ZipFile]::ExtractToDirectory($tmp, $dir)
                $exe = Get-ChildItem $dir -Recurse -Filter "ffmpeg.exe" | Select-Object -First 1
                if (-not $exe) { throw "ffmpeg.exe not found in archive" }
                $dstDir = Split-Path -Parent $Ffmpeg
                New-Item -ItemType Directory -Force -Path $dstDir | Out-Null
                Copy-Item $exe.FullName $Ffmpeg -Force
                Remove-Item $tmp -Force -ErrorAction SilentlyContinue
                Remove-Item $dir -Recurse -Force -ErrorAction SilentlyContinue
            }
        } else { Set-Row "ffmpeg" "Already available" }

        $needStt = -not ((Test-VenvReady) -and (Test-ModelReady))
        if ($needStt) {
            $py = Get-PythonInfo
            $venvReady = Test-VenvReady
            if (-not $venvReady) {
                if (Test-Path $VenvPy) { Remove-Item (Join-Path $Root "tools\venv") -Recurse -Force }
                if ($py.ok) {
                    Invoke-Step "python" "Creating Python venv from system Python $($py.ver)" {
                        & $py.exe @($py.pre) -m venv (Join-Path $Root "tools\venv")
                    }
                } else {
                    Set-Row "python" "No system Python - using uv portable Python"
                }
            } else {
                Set-Row "python" "Using existing venv"
            }
            Invoke-Step "stt" "Installing voice stack + TinyASR model" {
                & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $Root "tools\setup.ps1")
            }
        } else {
            Set-Row "python" "Already installed"
            Set-Row "stt" "Already installed"
        }

        if (-not (Test-Shortcut)) {
            Invoke-Step "shortcut" "Creating desktop shortcut ROOKI.lnk" {
                $ws = New-Object -ComObject WScript.Shell
                $lnk = $ws.CreateShortcut((Get-ShortcutPath))
                $lnk.TargetPath = Join-Path $Root "start_services.cmd"
                $lnk.WorkingDirectory = $Root
                $lnk.IconLocation = (Join-Path $Root "public\rooki.ico") + ",0"
                $lnk.Description = "ROOKI AI desktop assistant"
                $lnk.Save()
            }
        } else { Set-Row "shortcut" "Already present" }

        Add-Log ""
        Add-Log "SETUP COMPLETE."
        $btnClose.Enabled = $true
        $btnClose.Text = "Close"
        $ans = [System.Windows.Forms.MessageBox]::Show(
            "Setup is complete.`n`nROOKI is on your Desktop. Open it, go to Settings and connect your own Google Gemini API key or your own local model server (Ollama).`n`nLaunch ROOKI now?",
            "ROOKI Setup",
            [System.Windows.Forms.MessageBoxButtons]::YesNo,
            [System.Windows.Forms.MessageBoxIcon]::Information
        )
        if ($ans -eq [System.Windows.Forms.DialogResult]::Yes) {
            Start-Process -FilePath (Join-Path $Root "start_services.cmd")
            $form.Close()
        }
    } catch {
        Add-Log ""
        Add-Log "SETUP FAILED: $($_.Exception.Message)"
        Add-Log "Fix the issue above and run setup again (already-installed parts are skipped)."
        $btnInstall.Enabled = $true
        $btnClose.Enabled = $true
        [void][System.Windows.Forms.MessageBox]::Show(
            "Setup failed: $($_.Exception.Message)`n`nSee the log in the setup window.",
            "ROOKI Setup",
            [System.Windows.Forms.MessageBoxButtons]::OK,
            [System.Windows.Forms.MessageBoxIcon]::Error
        )
    }
}

$btnInstall.Add_Click({
    if ($todo.Count -eq 0) {
        Add-Log "Everything is already installed - nothing to do."
        Start-Process -FilePath (Join-Path $Root "start_services.cmd")
        $form.Close()
        return
    }
    Add-Log "Approved - starting installation..."
    Install-Everything
})

if ($SelfTest) {
    $script:stTimer = New-Object System.Windows.Forms.Timer
    $script:stTimer.Interval = 400
    $script:stTimer.Add_Tick({
        $script:stTimer.Stop()
        [System.IO.File]::WriteAllText((Join-Path $env:TEMP "rooki-setup-selftest.txt"), "rows=$($list.Items.Count) todo=$($todo.Count)")
        $form.Close()
    })
    $script:stTimer.Start()
}
[void]$form.ShowDialog()
