param(
  [string]$tool,
  [string]$argsJson = "{}"
)
$ErrorActionPreference = "Stop"
$args_ = $argsJson | ConvertFrom-Json

$Workspace = if ($env:ROOKI_WORKSPACE) { $env:ROOKI_WORKSPACE } else { Split-Path -Parent (Split-Path -Parent $PSScriptRoot) }

function Out-J($obj) {
  Write-Output ($obj | ConvertTo-Json -Compress -Depth 6)
  exit 0
}
function Fail($msg, $unsupported = $false) {
  Out-J ([ordered]@{ ok = $false; error = "$msg"; unsupported = $unsupported })
}

# ---------- native interop ----------
Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class Native {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] public struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public INPUTUNION u; }
  [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  public static void TypeUnicode(string text) {
    int size = Marshal.SizeOf(typeof(INPUT));
    foreach (char ch in text) {
      INPUT[] k = new INPUT[2];
      k[0].type = 1; k[1].type = 1;
      if (ch == '\r' || ch == '\n') { k[0].u.ki.wVk = 0x0D; k[1].u.ki.wVk = 0x0D; k[1].u.ki.dwFlags = 0x0002; }
      else if (ch == '\t') { k[0].u.ki.wVk = 0x09; k[1].u.ki.wVk = 0x09; k[1].u.ki.dwFlags = 0x0002; }
      else {
        k[0].u.ki.wScan = (ushort)ch; k[0].u.ki.dwFlags = 0x0004;
        k[1].u.ki.wScan = (ushort)ch; k[1].u.ki.dwFlags = 0x0004 | 0x0002;
      }
      SendInput(2, k, size);
      System.Threading.Thread.Sleep(5);
    }
  }
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int cmd);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int idx);
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr SetFocus(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, ref POINT p);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll", SetLastError = true)] public static extern bool OpenClipboard(IntPtr h);
  [DllImport("user32.dll", SetLastError = true)] public static extern bool EmptyClipboard();
  [DllImport("user32.dll", SetLastError = true)] public static extern IntPtr SetClipboardData(uint fmt, IntPtr h);
  [DllImport("user32.dll")] public static extern bool CloseClipboard();
  [DllImport("kernel32.dll")] public static extern IntPtr GlobalAlloc(uint flags, UIntPtr bytes);
  [DllImport("kernel32.dll")] public static extern IntPtr GlobalLock(IntPtr h);
  [DllImport("kernel32.dll")] public static extern bool GlobalUnlock(IntPtr h);
  public static bool SetClipboardText(string text) {
    try {
      byte[] bytes = Encoding.Unicode.GetBytes(text + "\0");
      IntPtr h = GlobalAlloc(0x0002, (UIntPtr)bytes.Length);
      if (h == IntPtr.Zero) return false;
      IntPtr p = GlobalLock(h);
      Marshal.Copy(bytes, 0, p, bytes.Length);
      GlobalUnlock(h);
      if (!OpenClipboard(IntPtr.Zero)) return false;
      EmptyClipboard();
      IntPtr r = SetClipboardData(13, h);
      CloseClipboard();
      return r != IntPtr.Zero;
    } catch { return false; }
  }
  public static bool SetClipboardFiles(string[] paths) {
    try {
      StringBuilder sb = new StringBuilder();
      foreach (string path in paths) { sb.Append(path); sb.Append('\0'); }
      sb.Append('\0');
      byte[] chars = Encoding.Unicode.GetBytes(sb.ToString());
      int size = 20 + chars.Length;
      IntPtr h = GlobalAlloc(0x0002, (UIntPtr)size);
      if (h == IntPtr.Zero) return false;
      IntPtr p = GlobalLock(h);
      byte[] buf = new byte[size];
      BitConverter.GetBytes((int)20).CopyTo(buf, 0);
      BitConverter.GetBytes((int)0).CopyTo(buf, 4);
      BitConverter.GetBytes((int)0).CopyTo(buf, 8);
      BitConverter.GetBytes(0).CopyTo(buf, 12);
      BitConverter.GetBytes((int)1).CopyTo(buf, 16);
      chars.CopyTo(buf, 20);
      Marshal.Copy(buf, 0, p, size);
      GlobalUnlock(h);
      if (!OpenClipboard(IntPtr.Zero)) return false;
      EmptyClipboard();
      IntPtr r = SetClipboardData(15, h);
      CloseClipboard();
      return r != IntPtr.Zero;
    } catch { return false; }
  }
  public static void EnableDpiAwareness() {
    try { if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return; } catch { }
    try { SetProcessDPIAware(); } catch { }
  }
  public static int[] Pos() { POINT p; GetCursorPos(out p); return new int[] { p.X, p.Y }; }
  public static int[] ScreenSize() { return new int[] { GetSystemMetrics(0), GetSystemMetrics(1) }; }
  public static string ForegroundTitle() { var sb = new StringBuilder(512); GetWindowText(GetForegroundWindow(), sb, 512); return sb.ToString(); }
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  public static string[] ListWindows() {
    var list = new List<string>();
    EnumWindows((h, l) => {
      try {
        if (!IsWindowVisible(h)) return true;
        var sb = new StringBuilder(512);
        GetWindowText(h, sb, 512);
        string title = sb.ToString();
        if (title.Length == 0) return true;
        uint pid; GetWindowThreadProcessId(h, out pid);
        list.Add(h.ToInt64() + "|" + pid + "|" + title);
      } catch { }
      return true;
    }, IntPtr.Zero);
    return list.ToArray();
  }
}
"@
[Native]::EnableDpiAwareness()

$script:HasDrawing = $false
try { Add-Type -AssemblyName System.Windows.Forms, System.Drawing -ErrorAction Stop; $script:HasDrawing = $true } catch { }
$script:HasUia = $false
try { Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes -ErrorAction Stop; $script:HasUia = $true } catch { }

function Arg-Value($a, [string[]]$keys) {
  foreach ($k in $keys) {
    $p = $a.PSObject.Properties[$k]
    if ($null -ne $p -and $null -ne $p.Value -and "$($p.Value)".Trim() -ne '') { return $p.Value }
  }
  return $null
}
function Arg-Int($a, [string[]]$keys) {
  $v = Arg-Value $a $keys
  if ($null -eq $v) { return $null }
  try {
    $n = [double]("$v").Trim()
    if ([double]::IsNaN($n) -or [double]::IsInfinity($n)) { return $null }
    return [int][Math]::Round($n)
  } catch { return $null }
}
function Clamp-Val([int]$v, [int]$lo, [int]$hi) {
  return [Math]::Max($lo, [Math]::Min($hi, $v))
}
function Get-NamedPosition([string]$name, [int]$w, [int]$h) {
  $k = ($name.ToLower() -replace '[\s_]+', '-').Trim('-') -replace 'centre', 'center'
  switch ($k) {
    'top-left' { return @(0, 0) }
    'top-center' { return @([int]($w / 2), 0) }
    'top-right' { return @($w - 1, 0) }
    'middle-left' { return @(0, [int]($h / 2)) }
    'center' { return @([int]($w / 2), [int]($h / 2)) }
    'middle-right' { return @($w - 1, [int]($h / 2)) }
    'bottom-left' { return @(0, $h - 1) }
    'bottom-center' { return @([int]($w / 2), $h - 1) }
    'bottom-right' { return @($w - 1, $h - 1) }
    default { return $null }
  }
}
function Invoke-MouseButton([string]$button, [int]$clicks) {
  $down = 0x0002; $up = 0x0004
  if ($button -eq 'right') { $down = 0x0008; $up = 0x0010 }
  elseif ($button -eq 'middle') { $down = 0x0020; $up = 0x0040 }
  $n = Clamp-Val $clicks 1 3
  for ($i = 0; $i -lt $n; $i++) {
    [Native]::mouse_event([uint32]$down, 0, 0, [BitConverter]::ToUInt32([BitConverter]::GetBytes([int]0), 0), [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 30
    [Native]::mouse_event([uint32]$up, 0, 0, [BitConverter]::ToUInt32([BitConverter]::GetBytes([int]0), 0), [UIntPtr]::Zero)
    if ($i -lt $n - 1) { Start-Sleep -Milliseconds 80 }
  }
  return $n
}
function Get-UiElements([int]$max = 240) {
  $out = New-Object System.Collections.ArrayList
  if (-not $script:HasUia) { return $out }
  $seen = New-Object 'System.Collections.Generic.HashSet[string]'
  $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
  $sz = [Native]::ScreenSize(); $sw = [int]$sz[0]; $sh = [int]$sz[1]
  $roots = New-Object System.Collections.ArrayList
  $fgHandle = [IntPtr]::Zero
  try {
    $fgHandle = [Native]::GetForegroundWindow()
    if ($fgHandle -ne [IntPtr]::Zero) {
      $el = [System.Windows.Automation.AutomationElement]::FromHandle($fgHandle)
      if ($el) { [void]$roots.Add($el) }
    }
  } catch { }
  try {
    $root = [System.Windows.Automation.AutomationElement]::RootElement
    if ($root) {
      $tops = $root.FindAll(
        [System.Windows.Automation.TreeScope]::Children,
        [System.Windows.Automation.Condition]::TrueCondition
      )
      foreach ($t in $tops) {
        try {
          if ($roots.Count -ge 8) { break }
          if ($t.Current.IsOffscreen) { continue }
          $tr = $t.Current.BoundingRectangle
          if ($tr.Width -lt 8 -or $tr.Height -lt 8) { continue }
          if ($tr.X -gt $sw -or $tr.Y -gt $sh -or ($tr.X + $tr.Width) -lt 0 -or ($tr.Y + $tr.Height) -lt 0) { continue }
          $dup = $false
          foreach ($e in $roots) {
            try { if ($e.Current.NativeWindowHandle -eq $t.Current.NativeWindowHandle) { $dup = $true; break } } catch { }
          }
          if (-not $dup) { [void]$roots.Add($t) }
        } catch { }
      }
    }
  } catch { }
  $visited = 0
  $isFgRoot = ($fgHandle -ne [IntPtr]::Zero)
  # bound the UIA walk: heavy Chromium/Electron trees can stall a whole read past the bridge timeout
  $budget = [Diagnostics.Stopwatch]::StartNew()
  foreach ($start in $roots) {
    if ($out.Count -ge $max -or $budget.ElapsedMilliseconds -gt 3500) { break }
    $queue = New-Object System.Collections.Queue
    $queue.Enqueue($start)
    $rootVisited = 0
    while ($queue.Count -gt 0 -and $rootVisited -lt 1100 -and $visited -lt 3200 -and $out.Count -lt $max) {
      if (($visited -band 31) -eq 0 -and $budget.ElapsedMilliseconds -gt 3500) { break }
      $node = $queue.Dequeue(); $rootVisited++; $visited++
      try {
        $cur = $node.Current
        $r = $cur.BoundingRectangle
        if (-not $cur.IsOffscreen -and $r.Width -gt 0 -and $r.Height -gt 0) {
          $name = ("$($cur.Name)" -replace '[\x00-\x1F\x7F]+', ' ' -replace '\s+', ' ').Trim()
          if ($name.Length -gt 120) { $name = $name.Substring(0, 120) }
          $type = "$($cur.ControlType.ProgrammaticName)" -replace '^ControlType\.', ''
          if ($name -and $type -ne 'ToolTip' -and $name -notmatch '^(System\.|Desktop|Program Manager)$') {
            $cx = [int]($r.X + $r.Width / 2); $cy = [int]($r.Y + $r.Height / 2)
            if ($cx -ge 0 -and $cy -ge 0 -and $cx -lt $sw -and $cy -lt $sh) {
              $key = "$name|$type|$([int]$r.X)|$([int]$r.Y)|$([int]$r.Width)|$([int]$r.Height)"
              if ($seen.Add($key)) {
                [void]$out.Add([ordered]@{ name = $name; type = $type; x = $cx; y = $cy; w = [int]$r.Width; h = [int]$r.Height; fg = $isFgRoot })
              }
            }
          }
        }
        $c = $walker.GetFirstChild($node)
        while ($c) { $queue.Enqueue($c); $c = $walker.GetNextSibling($c) }
      } catch { }
    }
    $isFgRoot = $false
  }
  return $out
}
function Find-UiElement([string]$query) {
  $q0 = ($query.ToLower() -replace '[^\p{L}\p{N}]+', ' ').Trim()
  if (-not $q0) { return $null }
  $filler = @('button', 'buttons', 'link', 'links', 'tab', 'item', 'menu', 'field', 'the', 'a', 'an', 'on', 'my', 'screen', 'please', 'click', 'select', 'choose', 'pick', 'press', 'this', 'that')
  $q = (@($q0 -split '\s+' | Where-Object { $_ -and $filler -notcontains $_ }) -join ' ').Trim()
  if (-not $q) { $q = $q0 }
  $qt = @($q -split '\s+' | Where-Object { $_.Length -gt 0 })
  $els = @(Get-UiElements 260)
  $best = $null; $bestScore = 0
  $interactive = @('Button','RadioButton','CheckBox','ListItem','MenuItem','TabItem','ComboBox','SplitButton','TreeItem','Hyperlink','Edit','DataItem')
  foreach ($e in $els) {
    $n = ($e.name.ToLower() -replace '[^\p{L}\p{N}]+', ' ').Trim()
    if (-not $n) { continue }
    $nt = @($n -split '\s+' | Where-Object { $_.Length -gt 0 })
    $allWords = (@($qt | Where-Object { $nt -notcontains $_ }).Count -eq 0)
    $score = 0
    if ($n -eq $q) { $score = 130 }
    elseif ($n.StartsWith($q)) { $score = 100 }
    elseif ($allWords) { $score = 90 }
    elseif ($n.Contains($q)) { $score = 75 }
    elseif ($q.Contains($n) -and $n.Length -ge 2) { $score = 55 }
    else {
      $hits = @($qt | Where-Object { $nt -contains $_ }).Count
      if ($hits -gt 0) { $score = 25 + [int](45 * $hits / [Math]::Max($qt.Count, 1)) }
    }
    if ($score -gt 0) {
      if ($interactive -contains "$($e.type)") { $score += 25 }
      if ($n -eq $q) { $score += 15 }
      if ($qt.Count -eq 1 -and $nt -contains $q) { $score += 20 }
      $w = [int]$e.w; $h = [int]$e.h
      if ($w -gt 0 -and $h -gt 0) {
        if ($w -le 420 -and $h -le 140) { $score += 15 }
        elseif ($w -ge 650 -or $h -ge 260) { $score -= 30 }
      }
      if ($e.fg -eq $true) { $score += 35 }
      if ($score -gt $bestScore) { $bestScore = $score; $best = $e }
    }
  }
  if ($bestScore -lt 20 -or $null -eq $best) { return $null }
  return @{ element = $best; score = $bestScore }
}
function Get-CaptureJpeg {
  if (-not $script:HasDrawing) { return $null }
  try {
    $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $bmp = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
    $maxW = 1024
    if ($bounds.Width -gt $maxW) {
      $nh = [int]($bounds.Height * $maxW / $bounds.Width)
      $small = New-Object System.Drawing.Bitmap $maxW, $nh
      $g2 = [System.Drawing.Graphics]::FromImage($small)
      $g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $g2.DrawImage($bmp, 0, 0, $maxW, $nh)
      $g2.Dispose(); $g.Dispose(); $bmp.Dispose()
      $bmp = $small; $g = $null
    }
    $ms = New-Object System.IO.MemoryStream
    $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Jpeg)
    $bytes = $ms.ToArray()
    if ($null -ne $g) { $g.Dispose() }
    $bmp.Dispose(); $ms.Dispose()
    return "data:image/jpeg;base64," + [Convert]::ToBase64String($bytes)
  } catch { return $null }
}

# ---------- volume (Core Audio, pure C# helper) ----------
# ---------- volume ----------
# ponytail: exact get/set via Core Audio COM fails on this .NET 10 runtime
# (BadImageFormat from dynamic ComImport interop). Relative steps + mute via
# media keys work everywhere; exact levels are reported unsupported and the
# AI explains naturally. Upgrade path: ship a precompiled CoreAudio helper.

function Send-MediaKey($vk) {
  [Native]::keybd_event([byte]$vk, 0, 0, [UIntPtr]::Zero)
  [Native]::keybd_event([byte]$vk, 0, 2, [UIntPtr]::Zero)
}

# ---------- helpers ----------
function Test-SafePath($p) {
  try {
    $full = [IO.Path]::GetFullPath($p)
    $user = [IO.Path]::GetFullPath($env:USERPROFILE)
    $ws = [IO.Path]::GetFullPath($Workspace)
    return $full.StartsWith($user, [StringComparison]::OrdinalIgnoreCase) -or
           $full.StartsWith($ws, [StringComparison]::OrdinalIgnoreCase)
  } catch { return $false }
}
# Read-only file tools may inspect any readable path on the machine. Resolve
# ~ and %ENV% and normalize drive roots ("C:" -> "C:\\") before IO.
function Resolve-FullPath($p) {
  if ($null -eq $p) { return $null }
  $s = "$p".Trim().Trim('"').Trim("'")
  if (-not $s) { return $null }
  if ($s -eq '~') { $s = $env:USERPROFILE }
  elseif ($s.StartsWith('~\') -or $s.StartsWith('~/')) { $s = Join-Path $env:USERPROFILE $s.Substring(2) }
  $s = [Environment]::ExpandEnvironmentVariables($s)
  if ($s -match '^[A-Za-z]:$') { $s = $s + '\' }
  try { return [IO.Path]::GetFullPath($s) } catch { return $null }
}
function Resolve-TargetPath($src, $destRaw) {
  $s = "$destRaw".Trim().Trim('"').Trim("'")
  if (-not $s) { return $null }
  if ($s -notmatch '[\\/]' -and $s -notmatch '^[A-Za-z]:') {
    try { return [IO.Path]::GetFullPath((Join-Path (Split-Path -Parent $src) $s)) } catch { return $null }
  }
  return Resolve-FullPath $s
}
function Expand-Destination($src, $dst) {
  if (Test-Path -LiteralPath $dst -PathType Container) { return (Join-Path $dst (Split-Path -Leaf $src)) }
  return $dst
}
function Test-SafeDeletePath($p) {
  try {
    $full = [IO.Path]::GetFullPath($p).TrimEnd('\')
    $root = [IO.Path]::GetPathRoot($full).TrimEnd('\')
    if ($full -ieq $root) { return $false }
    $blocked = @($env:WINDIR, $env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:ProgramData, $env:USERPROFILE, (Join-Path $env:USERPROFILE 'AppData'))
    foreach ($b in $blocked) {
      if (-not $b) { continue }
      try {
        $bf = [IO.Path]::GetFullPath($b).TrimEnd('\')
        if ($full -ieq $bf) { return $false }
      } catch { }
    }
    return $true
  } catch { return $false }
}
# ---------- keyboard (type + press keys on the focused window) ----------
function Send-Vk([int]$vk, [int]$holdMs = 45) {
  [Native]::keybd_event([byte]$vk, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds $holdMs
  [Native]::keybd_event([byte]$vk, 0, 2, [UIntPtr]::Zero)
}
function Get-KeyVk([string]$name) {
  $k = $name.Trim().ToLower()
  $map = @{
    enter = 0x0D; return = 0x0D; tab = 0x09; esc = 0x1B; escape = 0x1B; space = 0x20
    backspace = 0x08; delete = 0x2E; del = 0x2E; insert = 0x2D; ins = 0x2D
    up = 0x26; down = 0x28; left = 0x25; right = 0x27
    pageup = 0x21; pgup = 0x21; pagedown = 0x22; pgdn = 0x22; home = 0x24; end = 0x23
    minus = 0xBD; equal = 0xBB; comma = 0xBC; period = 0xBE; slash = 0xBF
    semicolon = 0xBA; apostrophe = 0xDE; bracketleft = 0xDB; backslash = 0xDC
    bracketright = 0xDD; grave = 0xC0
  }
  if ($map.ContainsKey($k)) { return [int]$map[$k] }
  if ($k -match '^f([1-9]|1[0-2])$') { return 0x70 + ([int]$Matches[1] - 1) }
  if ($k.Length -eq 1) {
    $c = [int][char]($k.ToUpper()[0])
    if (($c -ge 48 -and $c -le 57) -or ($c -ge 65 -and $c -le 90)) { return $c }
    $punct = @{ '-' = 0xBD; '=' = 0xBB; ',' = 0xBC; '.' = 0xBE; '/' = 0xBF; ';' = 0xBA; "'" = 0xDE; '[' = 0xDB; '\' = 0xDC; ']' = 0xDD; '`' = 0xC0 }
    if ($punct.ContainsKey($k)) { return [int]$punct[$k] }
  }
  return $null
}
function Send-KeyCombo([string]$combo) {
  $parts = @($combo -split '\+' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
  if (-not $parts.Count) { return $false }
  $mods = @()
  if ($parts.Count -gt 1) {
    foreach ($p in $parts[0..($parts.Count - 2)]) {
      switch ($p.ToLower()) {
        'ctrl' { $mods += 0x11 }
        'control' { $mods += 0x11 }
        'shift' { $mods += 0x10 }
        'alt' { $mods += 0x12 }
        'win' { $mods += 0x5B }
        'meta' { $mods += 0x5B }
        default { return $false }
      }
    }
  }
  $vk = Get-KeyVk $parts[-1]
  if ($null -eq $vk) { return $false }
  foreach ($m in $mods) { [Native]::keybd_event([byte]$m, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 25 }
  Send-Vk ([int]$vk)
  for ($i = $mods.Count - 1; $i -ge 0; $i--) {
    [Native]::keybd_event([byte]$mods[$i], 0, 2, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 20
  }
  return $true
}
function Search-Files($roots, $pattern, $max = 25, $maxDepth = 5, $excludeNames = $null, [int]$budgetMs = 9000) {
  $results = New-Object System.Collections.ArrayList
  $queue = New-Object System.Collections.Queue
  foreach ($r in $roots) { $queue.Enqueue(@($r, 0)) }
  $visited = 0
  $sw = [Diagnostics.Stopwatch]::StartNew()
  while ($queue.Count -gt 0 -and $results.Count -lt $max -and $sw.ElapsedMilliseconds -lt $budgetMs) {
    $node = $queue.Dequeue()
    $dir = $node[0]; $depth = [int]$node[1]
    $entries = $null
    try { $entries = [IO.Directory]::GetFileSystemEntries($dir) } catch { continue }
    foreach ($e in $entries) {
      $visited++
      $name = [IO.Path]::GetFileName($e)
      if ($name -like $pattern) {
        [void]$results.Add($e)
        if ($results.Count -ge $max) { break }
      }
    }
    if ($depth -lt $maxDepth -and $results.Count -lt $max -and $sw.ElapsedMilliseconds -lt $budgetMs) {
      foreach ($e in $entries) {
        try {
          if (([IO.File]::GetAttributes($e) -band [IO.FileAttributes]::Directory) -ne 0) {
            $name = [IO.Path]::GetFileName($e)
            if ($excludeNames -and $name -match $excludeNames) { continue }
            $queue.Enqueue(@($e, $depth + 1))
          }
        } catch { }
      }
    }
  }
  return $results
}
function Get-DirItems($p, [int]$max = 300) {
  $all = @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Sort-Object { -not $_.PSIsContainer }, Name)
  $items = @($all | Select-Object -First $max | ForEach-Object { Get-FileEntry $_ })
  return @{ total = $all.Count; items = $items }
}
function Read-TextFile($p) {
  $fi = Get-Item -LiteralPath $p -Force -ErrorAction Stop
  if ($fi.PSIsContainer) { return $null }
  if ($fi.Length -eq 0) { return [ordered]@{ content = ""; size = 0; truncated = $false; encoding = "utf8" } }
  $maxBytes = 24000
  $take = [int][Math]::Min([long]$fi.Length, [long]$maxBytes)
  $fs = [IO.File]::Open($p, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
  try {
    $buf = New-Object byte[] $take
    $read = $fs.Read($buf, 0, $take)
  } finally { $fs.Dispose() }
  if ($read -le 0) { return [ordered]@{ content = ""; size = $fi.Length; truncated = $false; encoding = "utf8" } }
  $enc = "utf8"
  $skip = 0
  if ($read -ge 2 -and $buf[0] -eq 0xFF -and $buf[1] -eq 0xFE) { $enc = "utf16le"; $skip = 2 }
  elseif ($read -ge 2 -and $buf[0] -eq 0xFE -and $buf[1] -eq 0xFF) { $enc = "utf16be"; $skip = 2 }
  elseif ($read -ge 3 -and $buf[0] -eq 0xEF -and $buf[1] -eq 0xBB -and $buf[2] -eq 0xBF) { $skip = 3 }
  $slice = if ($skip -gt 0) { $buf[$skip..($read - 1)] } else { $buf[0..($read - 1)] }
  $nul = 0; $ctrl = 0
  if ($enc -eq "utf8") {
    foreach ($b in $slice) {
      if ($b -eq 0) { $nul++ }
      elseif ($b -lt 9 -or ($b -gt 13 -and $b -lt 32)) { $ctrl++ }
    }
  }
  if ($enc -eq "utf8" -and ($nul -gt 0 -or ($slice.Count -gt 0 -and ($ctrl / $slice.Count) -gt 0.05))) {
    return [ordered]@{ binary = $true; size = $fi.Length; content = ""; truncated = $false; encoding = "binary" }
  }
  $text = if ($enc -eq "utf16le") { [Text.Encoding]::Unicode.GetString([byte[]]$slice) }
          elseif ($enc -eq "utf16be") { [Text.Encoding]::BigEndianUnicode.GetString([byte[]]$slice) }
          else { [Text.Encoding]::UTF8.GetString([byte[]]$slice) }
  $truncated = ([long]$fi.Length -gt [long]$read)
  if ($truncated) {
    $cut = $text.LastIndexOf("`n")
    if ($cut -gt [int]($text.Length * 0.6)) { $text = $text.Substring(0, $cut) }
  }
  return [ordered]@{ content = $text; size = $fi.Length; truncated = $truncated; encoding = $enc }
}
$SearchRoots = @(
  (Join-Path $env:USERPROFILE "Desktop"),
  (Join-Path $env:USERPROFILE "Documents"),
  (Join-Path $env:USERPROFILE "Downloads"),
  $Workspace
) | Where-Object { Test-Path $_ }

function Get-FileEntry($f) {
  [ordered]@{ name = $f.Name; path = $f.FullName; kind = if ($f.PSIsContainer) { "folder" } else { "file" }; size = if ($f.PSIsContainer) { $null } else { $f.Length }; modified = $f.LastWriteTime.ToString("yyyy-MM-dd HH:mm") }
}
function Find-Apps($name) {
  $match = ($name -replace '\.exe$', '').Trim()
  if (-not $match) { return @() }
  $procMap = @{}
  try { Get-Process -ErrorAction SilentlyContinue | ForEach-Object { $procMap[[int]$_.Id] = $_ } } catch { }
  $hits = @()
  foreach ($s in [Native]::ListWindows()) {
    $parts = $s -split '\|', 3
    if ($parts.Count -lt 3) { continue }
    $p = $procMap[[int]$parts[1]]
    if (-not $p) { continue }
    $title = $parts[2]
    if ($p.ProcessName -like "*$match*" -or $title -like "*$match*") {
      $hits += [pscustomobject]@{ ProcessName = $p.ProcessName; Id = $p.Id; MainWindowHandle = [IntPtr][int64]$parts[0]; MainWindowTitle = $title }
    }
  }
  return @($hits | Sort-Object `
    @{ Expression = { if ($_.ProcessName -like "*$match*") { 0 } else { 1 } } }, `
    @{ Expression = { if ($_.MainWindowTitle -match "^$([regex]::Escape($match))(\s|$)") { 0 } else { 1 } } })
}

# ---------- exact volume via Core Audio (IAudioEndpointVolume) ----------
# ponytail: single Add-Type CoreAudio helper; if compile/COM fails on a given
# runtime we fall back to the media-key path and report honestly.
if (-not ("RookiCoreAudio" -as [type])) {
  try { Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume {
    int RegisterControlChangeNotify(IntPtr n);
    int UnregisterControlChangeNotify(IntPtr n);
    int GetChannelCount(out uint c);
    int SetMasterVolumeLevel(float db, Guid ctx);
    int SetMasterVolumeLevelScalar(float level, Guid ctx);
    int GetMasterVolumeLevel(out float db);
    int GetMasterVolumeLevelScalar(out float level);
    int SetChannelVolumeLevel(uint ch, float db, Guid ctx);
    int SetChannelVolumeLevelScalar(uint ch, float level, Guid ctx);
    int GetChannelVolumeLevel(uint ch, out float db);
    int GetChannelVolumeLevelScalar(uint ch, out float level);
    int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, Guid ctx);
    int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
}
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice { int Activate(ref Guid iid, int cls, IntPtr p, out IAudioEndpointVolume epv); }
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator {
    int EnumAudioEndpoints(int df, int mask, out IntPtr devs);
    int GetDefaultAudioEndpoint(int df, int role, out IMMDevice dev);
}
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumerator {}
public static class RookiCoreAudio {
    static IAudioEndpointVolume Vol() {
        var en = (IMMDeviceEnumerator)new MMDeviceEnumerator();
        IMMDevice d; Marshal.ThrowExceptionForHR(en.GetDefaultAudioEndpoint(0, 1, out d));
        var g = new Guid("5CDF2C82-841E-4546-9722-0CF74078229A");
        IAudioEndpointVolume v; Marshal.ThrowExceptionForHR(d.Activate(ref g, 0x17, IntPtr.Zero, out v));
        return v;
    }
    public static double Get() { float l; Marshal.ThrowExceptionForHR(Vol().GetMasterVolumeLevelScalar(out l)); return Math.Round(l * 100.0); }
    public static void Set(double pct) { Marshal.ThrowExceptionForHR(Vol().SetMasterVolumeLevelScalar((float)(Math.Max(0, Math.Min(100, pct)) / 100.0), Guid.Empty)); }
    public static bool Muted() { bool m; Marshal.ThrowExceptionForHR(Vol().GetMute(out m)); return m; }
    public static void SetMute(bool m) { Marshal.ThrowExceptionForHR(Vol().SetMute(m, Guid.Empty)); }
}
"@ -ErrorAction Stop } catch { }
}
function Test-CoreAudio { return ("RookiCoreAudio" -as [type]) -ne $null }
function Get-PercentArg($a) {
  $raw = $null
  foreach ($k in @('pct', 'value', 'percent', 'percentage', 'level')) {
    $prop = $a.PSObject.Properties[$k]
    if ($null -ne $prop -and $null -ne $prop.Value -and "$($prop.Value)".Trim() -ne '') { $raw = $prop.Value; break }
  }
  if ($null -eq $raw) { return $null }
  try { $n = [double]("$raw".Trim()) } catch { return $null }
  if ([double]::IsNaN($n) -or [double]::IsInfinity($n)) { return $null }
  return [Math]::Max(0, [Math]::Min(100, $n))
}

# ---------- window focus + screen OCR + WhatsApp ----------
function Focus-Window([IntPtr]$h) {
  if ($h -eq [IntPtr]::Zero) { return $false }
  try {
    if ([Native]::IsIconic($h)) { [void][Native]::ShowWindow($h, 9) }
    if ([Native]::GetForegroundWindow() -eq $h) { return $true }
    $fg = [Native]::GetForegroundWindow()
    $fgPid = 0
    $fgThread = if ($fg -ne [IntPtr]::Zero) { [Native]::GetWindowThreadProcessId($fg, [ref]$fgPid) } else { 0 }
    $cur = [Native]::GetCurrentThreadId()
    if ($fgThread -ne 0 -and $fgThread -ne $cur) { [void][Native]::AttachThreadInput($cur, $fgThread, $true) }
    [void][Native]::BringWindowToTop($h)
    [void][Native]::SetForegroundWindow($h)
    [void][Native]::SetFocus($h)
    if ($fgThread -ne 0 -and $fgThread -ne $cur) { [void][Native]::AttachThreadInput($cur, $fgThread, $false) }
    Start-Sleep -Milliseconds 120
    if ([Native]::GetForegroundWindow() -eq $h) { return $true }
    # foreground lock: tap Alt then retry
    [Native]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 40
    [Native]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
    [void][Native]::SetForegroundWindow($h)
    Start-Sleep -Milliseconds 150
    return ([Native]::GetForegroundWindow() -eq $h)
  } catch { return $false }
}
function Get-WhatsAppWindow {
  $hits = @(Find-Apps "WhatsApp" | Where-Object { $_.ProcessName -like 'WhatsApp*' -or $_.MainWindowTitle -match '^WhatsApp(\s|$)' })
  if (-not $hits.Count) { return $null }
  return $hits[0]
}
function Start-WhatsAppWindow {
  $launched = $false
  try {
    $sa = @(Get-StartApps | Where-Object { "$($_.Name)" -match '^WhatsApp$' } | Select-Object -First 1)
    if ($sa.Count -gt 0) { Start-Process "explorer.exe" ("shell:AppsFolder\" + $sa[0].AppID); $launched = $true }
  } catch { }
  if (-not $launched) {
    try { Start-Process "explorer.exe" "shell:AppsFolder\5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App"; $launched = $true } catch { }
  }
  for ($i = 0; $i -lt 24; $i++) {
    Start-Sleep -Milliseconds 500
    $p = Get-WhatsAppWindow
    if ($p) { return $p }
  }
  return $null
}
function Get-OcrLinesFromFile([string]$Path) {
  try {
    if (-not (Test-Path -LiteralPath $Path)) { return @() }
    $ocr = Join-Path $PSScriptRoot "ocr.ps1"
    $raw = & powershell.exe -NoProfile -Sta -ExecutionPolicy Bypass -File $ocr -Path $Path 2>$null
    $txt = (@($raw) -join "`n").Trim()
    if (-not $txt) { return @() }
    $parsed = ConvertFrom-Json -InputObject $txt
    if ($null -eq $parsed) { return @() }
    return @($parsed | ForEach-Object { $_ })
  } catch { return @() }
}
function Get-ScreenOcrLines {
  try {
    if (-not $script:HasDrawing) { return $null }
    $sz = [Native]::ScreenSize(); $w = [int]$sz[0]; $h = [int]$sz[1]
    if ($w -lt 10 -or $h -lt 10) { return $null }
    $bmp = New-Object System.Drawing.Bitmap $w, $h
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    try { $g.CopyFromScreen(0, 0, 0, 0, $bmp.Size) } finally { $g.Dispose() }
    $tmp = Join-Path $env:TEMP ("rooki-ocr-" + [Guid]::NewGuid().ToString("N") + ".png")
    $bmp.Save($tmp, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
    $lines = @(Get-OcrLinesFromFile $tmp)
    Remove-Item -LiteralPath $tmp -ErrorAction SilentlyContinue
    if (-not $lines.Count) { return $null }
    return $lines
  } catch { return $null }
}
# Read a window's own pixels via PrintWindow (works while another ROOKI
# overlay is on top and for WebView2 apps whose UIA tree is empty). Lines are
# mapped to screen coordinates so they match cursor/click regions.
function Get-WindowOcrData([IntPtr]$h) {
  if (-not $script:HasDrawing -or $h -eq [IntPtr]::Zero) { return $null }
  try {
    $wr = New-Object Native+RECT
    if (-not [Native]::GetWindowRect($h, [ref]$wr)) { return $null }
    $ww = [int]($wr.Right - $wr.Left); $wh = [int]($wr.Bottom - $wr.Top)
    if ($ww -lt 120 -or $wh -lt 120 -or $ww -gt 8000 -or $wh -gt 8000) { return $null }
    $bmp = New-Object System.Drawing.Bitmap $ww, $wh
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $hdc = $g.GetHdc()
    $ok = $false
    try { $ok = [Native]::PrintWindow($h, $hdc, 2) } finally { $g.ReleaseHdc($hdc); $g.Dispose() }
    if (-not $ok) { $bmp.Dispose(); return $null }
    $tmp = Join-Path $env:TEMP ("rooki-win-" + [Guid]::NewGuid().ToString("N") + ".png")
    $bmp.Save($tmp, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
    $raw = @(Get-OcrLinesFromFile $tmp)
    Remove-Item -LiteralPath $tmp -ErrorAction SilentlyContinue
    $lines = @()
    foreach ($l in $raw) {
      if ($null -eq $l) { continue }
      $lx = 0; $ly = 0; $lw = 0; $lh = 0
      try { $lx = [int]$l.x; $ly = [int]$l.y; $lw = [int]$l.w; $lh = [int]$l.h } catch { continue }
      $lines += [ordered]@{ x = $lx + [int]$wr.Left; y = $ly + [int]$wr.Top; w = $lw; h = $lh; text = "$($l.text)" }
    }
    $ordered = @($lines | Sort-Object @{ Expression = { [int]$_.y } }, @{ Expression = { [int]$_.x } })
    $text = (@($ordered | ForEach-Object { $_.text }) -join "`n").Trim()
    return [ordered]@{ left = [int]$wr.Left; top = [int]$wr.Top; width = $ww; height = $wh; lines = @($ordered); text = $text }
  } catch { return $null }
}
function Get-WaOcrLines([IntPtr]$h) {
  $d = Get-WindowOcrData $h
  if ($null -ne $d) {
    $ls = @($d.lines)
    if ($ls.Count -gt 0) { return $ls }
  }
  return Get-ScreenOcrLines
}
function Get-NormText([string]$s) {
  return (("$s".ToLower() -replace '[^\p{L}\p{N}]+', ' ').Trim())
}
function Get-OcrRegionText($lines, [int]$x0, [int]$y0, [int]$x1, [int]$y1) {
  $parts = @()
  foreach ($l in @($lines)) {
    if ($null -eq $l) { continue }
    $cx = [int]$l.x + [int]([int]$l.w / 2); $cy = [int]$l.y + [int]([int]$l.h / 2)
    if ($cx -ge $x0 -and $cx -le $x1 -and $cy -ge $y0 -and $cy -le $y1) { $parts += "$($l.text)" }
  }
  return ($parts -join " ")
}
function Get-EditDistance([string]$a, [string]$b) {
  if ($a -eq $b) { return 0 }
  if (-not $a) { return $b.Length }
  if (-not $b) { return $a.Length }
  $prev = New-Object int[] ($b.Length + 1)
  $cur = New-Object int[] ($b.Length + 1)
  for ($j = 0; $j -le $b.Length; $j++) { $prev[$j] = $j }
  for ($i = 1; $i -le $a.Length; $i++) {
    $cur[0] = $i
    for ($j = 1; $j -le $b.Length; $j++) {
      $cost = if ($a[$i - 1] -eq $b[$j - 1]) { 0 } else { 1 }
      $cur[$j] = [Math]::Min([Math]::Min($cur[$j - 1] + 1, $prev[$j] + 1), $prev[$j - 1] + $cost)
    }
    $tmp = $prev; $prev = $cur; $cur = $tmp
  }
  return $prev[$b.Length]
}
function Get-WaContactScore([string]$candidate, [string]$contact) {
  $a = Get-NormText $candidate
  $b = Get-NormText $contact
  if (-not $a -or -not $b) { return 0 }
  if ($a -eq $b) { return 100 }
  $an = $a -replace ' ', ''
  $bn = $b -replace ' ', ''
  if ($an -eq $bn) { return 98 }
  if ($an.StartsWith($bn) -or $an.Contains($bn)) {
    $diff = [Math]::Abs($an.Length - $bn.Length)
    return [Math]::Max(70, 94 - [Math]::Min(20, $diff * 2))
  }
  if ($bn.Length -ge 3 -and $bn.StartsWith($an)) {
    $diff = [Math]::Abs($bn.Length - $an.Length)
    return [Math]::Max(60, 88 - [Math]::Min(20, $diff * 2))
  }
  $d = Get-EditDistance $an $bn
  $maxLen = [Math]::Max($an.Length, $bn.Length)
  if ($maxLen -gt 0) {
    $sim = 1.0 - ($d / [double]$maxLen)
    if ($sim -ge 0.70) { return [int]($sim * 85) }
  }
  $ntoks = @($b -split ' ' | Where-Object { $_.Length -ge 2 })
  $ctoks = @($a -split ' ' | Where-Object { $_.Length -ge 2 })
  if ($ntoks.Count -and $ctoks.Count) {
    $matched = 0
    foreach ($t in $ntoks) {
      foreach ($c in $ctoks) {
        if ($c -eq $t -or ($t.Length -ge 4 -and $c.Length -ge 4 -and (Get-EditDistance $t $c) -le 1) -or ($t.Length -ge 4 -and $c.StartsWith($t))) { $matched++; break }
      }
    }
    if ($matched -eq $ntoks.Count) { return 68 }
  }
  return 0
}
function Test-WaStaticText([string]$text) {
  $n = Get-NormText $text
  if (-not $n) { return $true }
  if ($n -match '^(?:\d{1,4}(?: \d{1,2})?(?: am| pm)?|\d{1,2} \d{1,2} \d{2,4}|am|pm|today|yesterday|mon|tue|wed|thu|fri|sat|sun|monday|tuesday|wednesday|thursday|friday|saturday|sunday)$') { return $true }
  if ($n -match '^(?:chats|archived|archive|all|unread|favourites|favorites|groups|communities|status|channels|calls|you|settings|profile|new chat|search|search or start a new chat|type a message|message|online|typing|last seen|recording audio|attach|emoji|menu|back|close|minimise|maximize|restore|messages|whatsapp|meta ai|business|pinned|muted|draft|photo|video|voice message|document|sticker|gif)$') { return $true }
  if ($n -match '^\d+$') { return $true }
  if ($n -match '^(?:message|search)\b' -and $n.Length -lt 40) { return $true }
  return $false
}
function Test-OcrContact($lines, [string]$contact, [int]$x0, [int]$y0, [int]$x1, [int]$y1) {
  $need = Get-NormText $contact
  if (-not $need) { return $false }
  $best = 0
  $regionParts = @()
  foreach ($l in @($lines)) {
    if ($null -eq $l) { continue }
    $lw = [int]$l.w; $lh = [int]$l.h
    $cx = [int]$l.x + [int]($lw / 2); $cy = [int]$l.y + [int]($lh / 2)
    if ($cx -lt $x0 -or $cx -gt $x1 -or $cy -lt $y0 -or $cy -gt $y1) { continue }
    $t = "$($l.text)".Trim()
    if (-not $t) { continue }
    $regionParts += $t
    $s = Get-WaContactScore $t $contact
    if ($s -gt $best) { $best = $s }
  }
  if (-not $regionParts.Count) { return $false }
  $whole = Get-WaContactScore (($regionParts -join ' ')) $contact
  if ($whole -gt $best) { $best = $whole }
  if ($best -lt 65) {
    $header = Get-NormText ($regionParts -join ' ')
    $ntoks = @($need -split ' ' | Where-Object { $_.Length -ge 2 })
    $htoks = @($header -split ' ' | Where-Object { $_ })
    if ($ntoks.Count) {
      $all = $true
      foreach ($t in $ntoks) {
        $found = $false
        foreach ($h in $htoks) {
          if ($h -eq $t -or ($t.Length -ge 4 -and $h.Length -ge 4 -and (Get-EditDistance $t $h) -le 1)) { $found = $true; break }
        }
        if (-not $found) { $all = $false; break }
      }
      if ($all) { return $true }
    }
    return $false
  }
  return $true
}
function Find-WaContactLine($lines, [string]$contact, [int]$x0, [int]$x1, [int]$y0, [int]$y1) {
  $best = $null; $bestScore = 0
  foreach ($l in @($lines)) {
    if ($null -eq $l) { continue }
    $lw = [int]$l.w; $lh = [int]$l.h
    $cx = [int]$l.x + [int]($lw / 2); $cy = [int]$l.y + [int]($lh / 2)
    if ($cx -lt $x0 -or $cx -gt $x1 -or $cy -lt $y0 -or $cy -gt $y1) { continue }
    $t = "$($l.text)".Trim()
    if ($t.Length -lt 2 -or (Test-WaStaticText $t)) { continue }
    $score = Get-WaContactScore $t $contact
    if ($score -gt $bestScore) {
      $bestScore = $score
      $best = [ordered]@{ score = $score; text = $t; x = $cx; y = $cy; width = $lw; height = $lh }
    }
  }
  if ($bestScore -lt 55) { return $null }
  return $best
}
function Get-WaVisibleNames($lines, [int]$x0, [int]$x1, [int]$y0, [int]$y1) {
  $seen = @{}; $out = @()
  $items = @()
  foreach ($l in @($lines)) {
    if ($null -eq $l) { continue }
    $lw = [int]$l.w; $lh = [int]$l.h
    $cx = [int]$l.x + [int]($lw / 2); $cy = [int]$l.y + [int]($lh / 2)
    if ($cx -lt $x0 -or $cx -gt $x1 -or $cy -lt $y0 -or $cy -gt $y1) { continue }
    $t = "$($l.text)".Trim()
    if ($t.Length -lt 2 -or (Test-WaStaticText $t)) { continue }
    if ($t.Length -gt 64) { continue }
    $items += [ordered]@{ text = $t; y = $cy }
  }
  foreach ($it in ($items | Sort-Object y)) {
    $k = Get-NormText $it.text
    if (-not $k -or $seen.ContainsKey($k)) { continue }
    $seen[$k] = $true
    $out += $it.text
  }
  return @($out)
}
function Invoke-WaScroll([int]$x, [int]$y, [string]$direction, [int]$amount) {
  [void][Native]::SetCursorPos($x, $y)
  Start-Sleep -Milliseconds 90
  $delta = if ($direction -eq 'up') { 120 } else { -120 }
  $wheel = [BitConverter]::ToUInt32([BitConverter]::GetBytes([int]$delta), 0)
  for ($i = 0; $i -lt $amount; $i++) {
    [Native]::mouse_event([uint32]0x0800, 0, 0, $wheel, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 55
  }
  Start-Sleep -Milliseconds 280
}
function Invoke-WaClick([int]$x, [int]$y) {
  [void][Native]::SetCursorPos($x, $y)
  Start-Sleep -Milliseconds 60
  [void](Invoke-MouseButton "left" 1)
  Start-Sleep -Milliseconds 140
}
function Invoke-PasteText([string]$text) {
  if (-not [Native]::SetClipboardText($text)) { return $false }
  Start-Sleep -Milliseconds 80
  [void](Send-KeyCombo "ctrl+v")
  Start-Sleep -Milliseconds 140
  return $true
}
function Test-WhatsAppLatestSpec([string]$raw) {
  $s = "$raw".Trim().Trim('"').Trim("'")
  if (-not $s) { return $false }
  $hasPath = ($s -match '[\\/]' -or $s -match '^[A-Za-z]:')
  $looksNamed = ($s -match '\.[A-Za-z0-9]{2,5}$')
  if ($hasPath -or $looksNamed) { return $false }
  $generic = ($s -match '^(?i)(?:the\s+)?(?:image|photo|picture|file|it)$')
  return ($generic -or $s -match '(?i)\b(?:latest|recent|newest|last|downloaded|shared)\b')
}
function Resolve-WhatsAppFile($rawArg, $since = $null, $maxAgeMinutes = 360) {
  $s = "$rawArg".Trim().Trim('"').Trim("'")
  if (-not $s) { return $null }
  if (Test-WhatsAppLatestSpec $s) {
    $dl = Join-Path $env:USERPROFILE 'Downloads'
    if (-not (Test-Path -LiteralPath $dl)) { return $null }
    $cutoff = $null
    if ($null -ne $since -and "$since".Trim() -ne '') {
      try {
        $n = [double]("$since".Trim())
        if (-not [double]::IsNaN($n) -and -not [double]::IsInfinity($n) -and $n -gt 0) {
          $cutoff = if ($n -gt 1e11) { [DateTimeOffset]::FromUnixTimeMilliseconds([int64]$n).LocalDateTime }
                    else { [DateTimeOffset]::FromUnixTimeSeconds([int64]$n).LocalDateTime }
        }
      } catch { $cutoff = $null }
    }
    if ($null -eq $cutoff) {
      $mins = 360
      try {
        $m = [double]("$maxAgeMinutes")
        if (-not [double]::IsNaN($m) -and -not [double]::IsInfinity($m) -and $m -gt 0) { $mins = $m }
      } catch { }
      $cutoff = (Get-Date).AddMinutes(-$mins)
    }
    $skipExt = @('.crdownload', '.tmp', '.part', '.partial')
    $all = @(Get-ChildItem -LiteralPath $dl -File -ErrorAction SilentlyContinue | Where-Object {
      $_.Length -gt 0 -and $_.LastWriteTime -ge $cutoff -and ($skipExt -notcontains $_.Extension.ToLower())
    })
    if (-not $all.Count) { return $null }
    $wantImg = ($s -match '(?i)\b(?:image|photo|picture|img|pic)\b')
    $exts = @('.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp')
    if ($wantImg) { $all = @($all | Where-Object { $exts -contains $_.Extension.ToLower() }) }
    $best = $all | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if ($best) { return $best.FullName }
    return $null
  }
  $p = Resolve-FullPath $s
  if (-not $p -and $s -notmatch '^[A-Za-z]:' -and $s -notmatch '^[\\/]') {
    try { $p = [IO.Path]::GetFullPath((Join-Path $Workspace $s)) } catch { $p = $null }
  }
  if ($p -and (Test-Path -LiteralPath $p -PathType Leaf)) { return [IO.Path]::GetFullPath($p) }
  $leaf = Split-Path -Leaf $s
  if ($leaf) {
    foreach ($d in @((Join-Path $env:USERPROFILE 'Downloads'), (Join-Path $env:USERPROFILE 'Desktop'), (Join-Path $env:USERPROFILE 'Pictures'), $Workspace)) {
      if (-not (Test-Path -LiteralPath $d)) { continue }
      $hit = Get-ChildItem -LiteralPath $d -File -Filter $leaf -ErrorAction SilentlyContinue | Select-Object -First 1
      if ($hit) { return $hit.FullName }
    }
  }
  return $null
}

switch ($tool) {
  "system.volume_get" {
    if (Test-CoreAudio) {
      try { $v = [RookiCoreAudio]::Get(); $m = $null; try { $m = [RookiCoreAudio]::Muted() } catch {}; Out-J ([ordered]@{ ok = $true; data = [ordered]@{ volume = $v; muted = $m } }) }
      catch { Fail "Core Audio read failed: $_" $false }
    } else { Fail "exact volume level is not readable on this system (Core Audio interop unavailable)" $true }
  }
  "system.volume_set" {
    if (Test-CoreAudio) {
      $pct = Get-PercentArg $args_
      if ($null -eq $pct) { Fail "volume percent (0-100) is required" $false }
      try {
        [RookiCoreAudio]::Set([double]$pct)
        Start-Sleep -Milliseconds 150
        $got = [RookiCoreAudio]::Get()
        $ok = [Math]::Abs($got - $pct) -le 2
        Out-J ([ordered]@{ ok = $ok; data = [ordered]@{ volume = $got; requested = $pct }; verified = $ok; error = if ($ok) { $null } else { "system reports $got% instead of $pct%" } })
      } catch { Fail "Core Audio set failed: $_" $false }
    } else { Fail "exact volume cannot be set on this system (Core Audio interop unavailable)" $true }
  }
  "system.volume_delta" {
    if (Test-CoreAudio) {
      try {
        $delta = [double]$args_.delta
        if ([double]::IsNaN($delta) -or [double]::IsInfinity($delta) -or $delta -eq 0) { throw "bad delta" }
        try {
          $cur = [RookiCoreAudio]::Get()
          $target = [Math]::Max(0, [Math]::Min(100, $cur + $delta))
          [RookiCoreAudio]::Set([double]$target)
          Start-Sleep -Milliseconds 150
          $got = [RookiCoreAudio]::Get()
          $ok = [Math]::Abs($got - $target) -le 2
          Out-J ([ordered]@{ ok = $ok; data = [ordered]@{ volume = $got }; verified = $ok; error = if ($ok) { $null } else { "system reports $got%" } })
        } catch { }
      } catch { Fail "delta is required" $false }
    }
    $steps = [Math]::Min(20, [Math]::Max(1, [Math]::Abs([int]$args_.delta)))
    $vk = if ([int]$args_.delta -gt 0) { 0xAF } else { 0xAE }
    for ($i = 0; $i -lt $steps; $i++) {
      [Native]::keybd_event([byte]$vk, 0, 0, [UIntPtr]::Zero)
      [Native]::keybd_event([byte]$vk, 0, 2, [UIntPtr]::Zero)
      Start-Sleep -Milliseconds 60
    }
    Out-J ([ordered]@{ ok = $true; data = [ordered]@{ applied = $steps; note = "relative steps; exact level may not match on this system" } })
  }
  "system.volume_mute" {
    if (Test-CoreAudio) {
      try {
        $cur = [RookiCoreAudio]::Muted()
        $want = if ($null -eq $args_.mute) { -not $cur } else { [bool]$args_.mute }
        [RookiCoreAudio]::SetMute($want)
        Start-Sleep -Milliseconds 100
        $now = [RookiCoreAudio]::Muted()
        $ok = ($now -eq $want)
        Out-J ([ordered]@{ ok = $ok; data = [ordered]@{ muted = $now }; verified = $ok; error = if ($ok) { $null } else { "mute state did not change" } })
      } catch {
        [Native]::keybd_event(0xAD, 0, 0, [UIntPtr]::Zero)
        [Native]::keybd_event(0xAD, 0, 2, [UIntPtr]::Zero)
        Out-J ([ordered]@{ ok = $true; data = [ordered]@{ action = "mute toggled via media key (driver does not expose exact mute state)" } })
      }
    } else {
      [Native]::keybd_event(0xAD, 0, 0, [UIntPtr]::Zero)
      [Native]::keybd_event(0xAD, 0, 2, [UIntPtr]::Zero)
      Out-J ([ordered]@{ ok = $true; data = [ordered]@{ action = "volume mute toggle key sent" } })
    }
  }
  "system.brightness_get" {
    try {
      $b = Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness -ErrorAction Stop
      Out-J ([ordered]@{ ok = $true; data = [ordered]@{ brightness = $b.CurrentBrightness } })
    } catch { Fail "brightness not exposed by this display" $true }
  }
  "system.brightness_set" {
    try {
      $pct = Get-PercentArg $args_
      if ($null -eq $pct) { Fail "brightness percent (0-100) is required" $false }
      $m = Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightnessMethods -ErrorAction Stop
      Invoke-CimMethod -InputObject $m -MethodName WmiSetBrightness -Arguments @{ Timeout = 0; Brightness = [int]$pct }
      Start-Sleep -Milliseconds 300
      $b = Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness
      $ok = ([Math]::Abs($b.CurrentBrightness - $pct) -le 5)
      Out-J ([ordered]@{ ok = $ok; data = [ordered]@{ brightness = $b.CurrentBrightness; requested = $pct }; verified = $ok; error = if ($ok) { $null } else { "display reports $($b.CurrentBrightness)% instead of $pct%" } })
    } catch { Fail "brightness not supported on this display" $true }
  }
  "wifi.status" {
    $i = netsh wlan show interfaces | Select-String "SSID|State|Signal"
    if (-not $i) { Fail "Wi-Fi is off or no wireless adapter present" $false }
    Out-J ([ordered]@{ ok = $true; data = [ordered]@{ raw = @($i -join "`n") } })
  }
  "wifi.list" {
    $n = netsh wlan show networks | Select-String "SSID" | ForEach-Object { ($_ -split ':',2)[1].Trim() } | Where-Object { $_ } | Select-Object -Unique
    Out-J ([ordered]@{ ok = $true; data = @($n) })
  }
  "wifi.connect" {
    $ssid = "$($args_.ssid)".Trim()
    if (-not $ssid) { Fail "ssid required" $false }
    $p = netsh wlan show profiles | Select-String "\:\s*(.+)$" | ForEach-Object { ($_ -split ':',2)[1].Trim() }
    if ($p -notcontains $ssid) { Fail "no saved profile for '$ssid' — connect once manually so Windows stores it, then I can reconnect" $false }
    $r = netsh wlan connect name="$ssid"
    Start-Sleep -Seconds 4
    $ok = (netsh wlan show interfaces | Select-String "State") -match "connected"
    Out-J ([ordered]@{ ok = $true; data = [ordered]@{ ssid = $ssid; connected = [bool]$ok; detail = ($r -join " ") }; verified = [bool]$ok })
  }
  "wifi.toggle" {
    $on = ($args_.enabled -ne $false)
    $adapters = Get-NetAdapter | Where-Object { $_.MediaType -eq "802.11" }
    if (-not $adapters) { Fail "no Wi-Fi adapter found" $false }
    foreach ($a in $adapters) { if ($on) { Enable-NetAdapter -Name $a.Name -Confirm:$false } else { Disable-NetAdapter -Name $a.Name -Confirm:$false } }
    Start-Sleep -Seconds 2
    $now = Get-NetAdapter | Where-Object { $_.MediaType -eq "802.11" } | Select-Object -First 1
    Out-J ([ordered]@{ ok = $true; data = [ordered]@{ enabled = ($now.Status -eq "Up"); note = "requires admin rights if this failed" } })
  }
  "bt.status" {
    $devs = Get-PnpDevice -Class Bluetooth -PresentOnly -ErrorAction SilentlyContinue
    if (-not $devs) { Fail "no Bluetooth radio/devices found" $true }
    Out-J ([ordered]@{ ok = $true; data = [ordered]@{
      radio = ($devs | Where-Object FriendlyName -like "*Bluetooth*").Count -gt 0
      devices = @($devs | ForEach-Object { [ordered]@{ name = $_.FriendlyName; status = $_.Status } })
    } })
  }
  "bt.list" {
    $d = Get-PnpDevice -Class Bluetooth -ErrorAction SilentlyContinue | Where-Object { $_.FriendlyName -notlike "*Bluetooth*Generic*" }
    Out-J ([ordered]@{ ok = $true; data = @($d | ForEach-Object { [ordered]@{ name = $_.FriendlyName; status = $_.Status; connected = ($_.Status -eq "OK") } }) })
  }
  "bt.toggle" {
    $on = ($args_.enabled -ne $false)
    $radio = Get-PnpDevice -Class Bluetooth -PresentOnly -ErrorAction SilentlyContinue | Where-Object FriendlyName -match "Bluetooth" | Select-Object -First 1
    if (-not $radio) { Fail "no Bluetooth radio found" $false }
    try {
      if ($on) { Enable-PnpDevice -InstanceId $radio.InstanceId -Confirm:$false -ErrorAction Stop }
      else { Disable-PnpDevice -InstanceId $radio.InstanceId -Confirm:$false -ErrorAction Stop }
      Out-J ([ordered]@{ ok = $true; data = [ordered]@{ enabled = $on }; verified = $true })
    } catch { Fail "toggling Bluetooth requires admin rights — run Rooki's agent elevated for this" $false }
  }
  "system.info" {
    $os = Get-CimInstance Win32_OperatingSystem
    $cs = Get-CimInstance Win32_ComputerSystem
    $drives = Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" | ForEach-Object {
      [ordered]@{ drive = $_.DeviceID; free = [Math]::Round($_.FreeSpace / 1GB, 1); total = [Math]::Round($_.Size / 1GB, 1) }
    }
    Out-J ([ordered]@{ ok = $true; data = [ordered]@{
      os = $os.Caption; version = $os.Version; uptimeDays = [Math]::Round(((Get-Date) - $os.LastBootUpTime).TotalDays, 1)
      cpu = $cs.Name; ramGB = [Math]::Round($cs.TotalPhysicalMemory / 1GB, 1)
      drives = @($drives)
    } })
  }
  "storage.usage" {
    $roots = @("Desktop", "Documents", "Downloads", "Pictures", "Videos", "Music") | ForEach-Object { Join-Path $env:USERPROFILE $_ } | Where-Object { Test-Path $_ }
    $folders = foreach ($r in $roots) {
      $size = (Get-ChildItem $r -Recurse -File -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum
      [ordered]@{ name = Split-Path $r -Leaf; path = $r; sizeGB = [Math]::Round($size / 1GB, 2) }
    }
    $d = Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" | Select-Object -First 1
    Out-J ([ordered]@{ ok = $true; data = [ordered]@{
      drive = $d.DeviceID; freeGB = [Math]::Round($d.FreeSpace / 1GB, 1); totalGB = [Math]::Round($d.Size / 1GB, 1)
      folders = @($folders)
    } })
  }
  "app.list" {
    $apps = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle } |
      Select-Object @{n = "name"; e = { $_.ProcessName } }, @{n = "title"; e = { $_.MainWindowTitle } }, @{n = "id"; e = { $_.Id } } |
      Sort-Object name | ForEach-Object { [ordered]@{ name = $_.name; title = $_.title; id = $_.id } }
    Out-J ([ordered]@{ ok = $true; data = @($apps) })
  }
  "app.open" {
    $target = "$($args_.name)".Trim()
    $running = Find-Apps $target
    if ($running) {
      $h = $running[0].MainWindowHandle
      $okFocus = if ($h -ne 0) { Focus-Window $h } else { $false }
      Out-J ([ordered]@{ ok = $true; data = [ordered]@{ action = "focused"; name = $running[0].ProcessName; id = $running[0].Id }; verified = [bool]$okFocus })
    }
    $lnkDirs = @((Join-Path $env:ProgramData "Microsoft\Windows\Start Menu\Programs"), (Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs"))
    $lnk = $null
    foreach ($d in $lnkDirs) {
      if (Test-Path $d) {
        $cand = Get-ChildItem $d -Recurse -Filter *.lnk -ErrorAction SilentlyContinue |
          Where-Object { $_.BaseName -like "*$target*" } | Select-Object -First 1
        if ($cand) { $lnk = $cand.FullName; break }
      }
    }
    if ($lnk) {
      Start-Process $lnk
      $proc = $null
      for ($i = 0; $i -lt 12 -and -not $proc; $i++) { Start-Sleep -Milliseconds 500; $proc = Find-Apps $target }
      $okFocus = $false
      if ($proc) { $okFocus = Focus-Window ([IntPtr]$proc[0].MainWindowHandle) }
      Out-J ([ordered]@{ ok = $true; data = [ordered]@{ action = "launched"; app = $target; running = [bool]$proc }; verified = [bool]($proc -and $okFocus) })
    }
    $storeApp = $null
    try { $storeApp = @(Get-StartApps | Where-Object { "$($_.Name)" -like "*$target*" } | Select-Object -First 1) } catch { $storeApp = @() }
    if ($storeApp.Count -gt 0) {
      Start-Process "explorer.exe" ("shell:AppsFolder\" + $storeApp[0].AppID)
      $proc = $null
      for ($i = 0; $i -lt 16 -and -not $proc; $i++) { Start-Sleep -Milliseconds 500; $proc = Find-Apps $target }
      $okFocus = $false
      if ($proc) { $okFocus = Focus-Window ([IntPtr]$proc[0].MainWindowHandle) }
      Out-J ([ordered]@{ ok = $true; data = [ordered]@{ action = "launched"; app = $target; running = [bool]$proc }; verified = [bool]($proc -and $okFocus) })
    }
    try {
      Start-Process -FilePath $target -ErrorAction Stop
      $proc = $null
      for ($i = 0; $i -lt 12 -and -not $proc; $i++) { Start-Sleep -Milliseconds 500; $proc = Find-Apps $target }
      $okFocus = $false
      if ($proc) { $okFocus = Focus-Window ([IntPtr]$proc[0].MainWindowHandle) }
      Out-J ([ordered]@{ ok = $true; data = [ordered]@{ action = "launched"; app = $target; running = [bool]$proc }; verified = [bool]($proc -and $okFocus) })
    } catch { Fail "no app named '$target' found on this system" $false }
  }
  "app.close" {
    $target = "$($args_.name)".Trim()
    $procs = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -like "*$target*" -or $_.MainWindowTitle -like "*$target*" }
    if (-not $procs) { Fail "no app named '$target' is running" $false }
    foreach ($p in $procs) {
      if ($p.MainWindowHandle -ne 0) { [void]$p.CloseMainWindow() } else { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue }
    }
    Start-Sleep -Seconds 2
    $still = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -like "*$target*" -and $_.MainWindowTitle }
    if ($still) { foreach ($p in $still) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } }
    Out-J ([ordered]@{ ok = $true; data = [ordered]@{ action = "closed"; app = $target; remaining = @($still).Count }; verified = (@($still).Count -eq 0) })
  }
  "app.focus" {
    $target = "$($args_.name)".Trim()
    $running = Find-Apps $target
    if (-not $running) { Fail "no running window matches '$target'" $false }
    $h = [IntPtr]$running[0].MainWindowHandle
    if ($h -eq [IntPtr]::Zero) { Fail "'$target' has no focusable window" $false }
    $okFocus = Focus-Window $h
    Out-J ([ordered]@{ ok = $true; data = [ordered]@{ action = "focused"; name = $running[0].ProcessName; id = $running[0].Id }; verified = [bool]$okFocus })
  }
  "files.desktop" {
    $p = Join-Path $env:USERPROFILE "Desktop"
    try { $r = Get-DirItems $p 300 } catch { Fail "cannot list desktop: $($_.Exception.Message)" $false }
    Out-J ([ordered]@{ ok = $true; data = [ordered]@{ path = $p; items = @($r.items); total = $r.total; truncated = ($r.total -gt $r.items.Count) } })
  }
  "files.drives" {
    $drives = @([IO.DriveInfo]::GetDrives() | Where-Object { $_.IsReady -and $_.DriveType -ne 'NoRootDirectory' } | ForEach-Object {
      $gb = [Math]::Round($_.TotalSize / 1GB, 1)
      $free = [Math]::Round($_.AvailableFreeSpace / 1GB, 1)
      [ordered]@{ name = $_.Name; root = if ($_.Name -match '^[A-Za-z]:$') { $_.Name + '\' } else { $_.Name }; label = $_.VolumeLabel; type = "$($_.DriveType)"; totalGB = $gb; freeGB = $free }
    })
    Out-J ([ordered]@{ ok = $true; data = [ordered]@{ drives = @($drives) } })
  }
  "files.list" {
    $p = Resolve-FullPath (Arg-Value $args_ @('path', 'folder', 'dir', 'directory'))
    if (-not $p) { Fail "needs a folder path (for example C:\\Users\\name\\Documents)" $false }
    if (-not (Test-Path -LiteralPath $p)) { Fail "path not found: $p" $false }
    if (-not (Test-Path -LiteralPath $p -PathType Container)) { Fail "'$p' is a file, not a folder - use files.read to read it" $false }
    try { $r = Get-DirItems $p 500 } catch { Fail "cannot list '$p': $($_.Exception.Message)" $false }
    Out-J ([ordered]@{ ok = $true; data = [ordered]@{ path = $p; items = @($r.items); total = $r.total; truncated = ($r.total -gt $r.items.Count) } })
  }
  "files.search" {
    $q = "$(Arg-Value $args_ @('query', 'name', 'pattern', 'q'))".Trim()
    if (-not $q) { Fail "search query required (file or folder name)" $false }
    $rootArg = Arg-Value $args_ @('path', 'folder', 'dir', 'directory')
    $roots = @()
    $depth = 5
    if ($rootArg) {
      $rp = Resolve-FullPath $rootArg
      if (-not $rp -or -not (Test-Path -LiteralPath $rp)) { Fail "path not found: $rootArg" $false }
      $roots = @($rp)
      $depth = 12
    } else {
      $roots = @([IO.DriveInfo]::GetDrives() | Where-Object { $_.IsReady -and ($_.DriveType -eq 'Fixed' -or $_.DriveType -eq 'Removable') } | ForEach-Object {
        if ($_.Name -match '^[A-Za-z]:$') { $_.Name + '\' } else { $_.Name }
      })
    }
    $pat = "*" + [Management.Automation.WildcardPattern]::Escape($q) + "*"
    $exclude = '^(Windows|Program Files|Program Files \(x86\)|ProgramData|AppData|node_modules|\.git|\.venv|venv|\$Recycle\.Bin|System Volume Information)$'
    $hits = Search-Files $roots $pat 25 $depth $(if ($rootArg) { $null } else { $exclude })
    $items = @($hits | Select-Object -First 25 | ForEach-Object {
      try { Get-FileEntry (Get-Item -LiteralPath $_ -Force -ErrorAction Stop) } catch { $null }
    } | Where-Object { $null -ne $_ })
    Out-J ([ordered]@{ ok = $true; data = [ordered]@{ query = $q; hits = $items; count = $items.Count; roots = $roots; scoped = [bool]$rootArg } })
  }
  "files.recent" {
    $daysRaw = Arg-Int $args_ @('days', 'day')
    $days = [Math]::Min(30, [Math]::Max(1, $(if ($null -ne $daysRaw) { [int]$daysRaw } else { 1 })))
    $since = (Get-Date).AddDays(-$days)
    $rootArg = Arg-Value $args_ @('path', 'folder', 'dir', 'directory')
    $roots = if ($rootArg) { $rp = Resolve-FullPath $rootArg; if (-not $rp -or -not (Test-Path -LiteralPath $rp)) { Fail "path not found: $rootArg" $false }; @($rp) } else { $SearchRoots }
    $skipExt = @('.crdownload', '.tmp', '.part', '.partial')
    $hits = foreach ($r in $roots) {
      Get-ChildItem -LiteralPath $r -Recurse -File -ErrorAction SilentlyContinue -Force |
        Where-Object {
          $_.FullName -notmatch '\\(node_modules|\.git|\.venv|venv|AppData)\\' -and
          $_.LastWriteTime -gt $since -and
          ($skipExt -notcontains $_.Extension.ToLower())
        } |
        Sort-Object LastWriteTime -Descending | Select-Object -First 20
    }
    $items = $hits | Sort-Object LastWriteTime -Descending | Select-Object -First 15 | ForEach-Object { Get-FileEntry $_ }
    Out-J ([ordered]@{ ok = $true; data = [ordered]@{ days = $days; files = @($items) } })
  }
  "files.read" {
    $p = Resolve-FullPath (Arg-Value $args_ @('path', 'file', 'folder', 'dir'))
    if (-not $p) { Fail "needs a file or folder path" $false }
    if (-not (Test-Path -LiteralPath $p)) { Fail "path not found: $p" $false }
    if (Test-Path -LiteralPath $p -PathType Container) {
      try { $r = Get-DirItems $p 500 } catch { Fail "cannot list '$p': $($_.Exception.Message)" $false }
      Out-J ([ordered]@{ ok = $true; data = [ordered]@{ path = $p; isDirectory = $true; items = @($r.items); total = $r.total; truncated = ($r.total -gt $r.items.Count) } })
    }
    try { $info = Read-TextFile $p } catch { Fail "could not read '$p': $($_.Exception.Message)" $false }
    if ($null -eq $info) { Fail "'$p' is not a readable file" $false }
    if ($info.binary) { Fail "'$p' is a binary file ($([Math]::Round($info.size / 1KB, 1)) KB) - cannot read it as text" $false }
    $out = [ordered]@{ path = $p; content = "$($info.content)"; size = $info.size; truncated = [bool]$info.truncated; encoding = $info.encoding }
    Out-J ([ordered]@{ ok = $true; data = $out })
  }
  "files.mkdir" {
    $p = Resolve-FullPath (Arg-Value $args_ @('path', 'folder', 'dir', 'directory', 'name'))
    if (-not $p) { Fail "needs a folder path" $false }
    if (Test-Path -LiteralPath $p -PathType Leaf) { Fail "'$p' is a file, not a folder" $false }
    $existed = Test-Path -LiteralPath $p -PathType Container
    try {
      [void][IO.Directory]::CreateDirectory($p)
      $item = Get-Item -LiteralPath $p -Force -ErrorAction Stop
    } catch { Fail "could not create folder '$p': $($_.Exception.Message)" $false }
    Out-J ([ordered]@{ ok = $true; data = [ordered]@{ action = $(if ($existed) { "exists" } else { "created" }); path = $p; kind = "folder"; modified = $item.LastWriteTime.ToString("yyyy-MM-dd HH:mm") }; verified = $true })
  }
  "files.write" {
    $p = Resolve-FullPath (Arg-Value $args_ @('path', 'file', 'filename', 'target'))
    if (-not $p) { Fail "needs a file path" $false }
    if (Test-Path -LiteralPath $p -PathType Container) { Fail "'$p' is a folder, not a file" $false }
    $content = $null
    foreach ($k in @('content', 'text', 'body', 'data')) {
      $prop = $args_.PSObject.Properties[$k]
      if ($null -ne $prop -and $null -ne $prop.Value) { $content = "$($prop.Value)"; break }
    }
    if ($null -eq $content) { Fail "write needs content" $false }
    $append = $false
    foreach ($k in @('append', 'mode')) {
      $v = "$($args_.$k)".Trim().ToLower()
      if ($v -eq 'true' -or $v -eq 'append' -or $v -eq 'a') { $append = $true }
    }
    try {
      $parent = Split-Path -Parent $p
      if ($parent -and -not (Test-Path -LiteralPath $parent -PathType Container)) { [void][IO.Directory]::CreateDirectory($parent) }
      $enc = New-Object System.Text.UTF8Encoding($false)
      if ($append) { [IO.File]::AppendAllText($p, $content, $enc) } else { [IO.File]::WriteAllText($p, $content, $enc) }
      $fi = Get-Item -LiteralPath $p -Force -ErrorAction Stop
    } catch { Fail "could not write '$p': $($_.Exception.Message)" $false }
    Out-J ([ordered]@{ ok = $true; data = [ordered]@{ action = $(if ($append) { "appended" } else { "wrote" }); path = $p; bytes = $fi.Length; size = $fi.Length }; verified = $true })
  }
  "files.move" {
    $src = Resolve-FullPath (Arg-Value $args_ @('path', 'from', 'source', 'file', 'folder'))
    $rawDest = Arg-Value $args_ @('destination', 'dest', 'to', 'newPath', 'newpath', 'newName', 'newname', 'target')
    if (-not $src) { Fail "needs a source path" $false }
    $dst = Resolve-TargetPath $src $rawDest
    if (-not $dst) { Fail "needs a destination path or new name" $false }
    if (-not (Test-Path -LiteralPath $src)) { Fail "path not found: $src" $false }
    $dst = Expand-Destination $src $dst
    if ($dst.TrimEnd('\') -ieq $src.TrimEnd('\')) { Fail "source and destination are the same" $false }
    if (Test-Path -LiteralPath $dst) { Fail "destination already exists: $dst" $false }
    $isDir = Test-Path -LiteralPath $src -PathType Container
    if ($isDir -and $dst.StartsWith($src.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) { Fail "cannot move a folder into itself" $false }
    try {
      $parent = Split-Path -Parent $dst
      if ($parent -and -not (Test-Path -LiteralPath $parent -PathType Container)) { [void][IO.Directory]::CreateDirectory($parent) }
      Move-Item -LiteralPath $src -Destination $dst -ErrorAction Stop
    } catch { Fail "could not move '$src': $($_.Exception.Message)" $false }
    Out-J ([ordered]@{ ok = $true; data = [ordered]@{ action = "moved"; from = $src; to = $dst; kind = $(if ($isDir) { "folder" } else { "file" }) }; verified = $true })
  }
  "files.copy" {
    $src = Resolve-FullPath (Arg-Value $args_ @('path', 'from', 'source', 'file', 'folder'))
    $rawDest = Arg-Value $args_ @('destination', 'dest', 'to', 'newPath', 'newpath', 'target')
    if (-not $src) { Fail "needs a source path" $false }
    $dst = Resolve-TargetPath $src $rawDest
    if (-not $dst) { Fail "needs a destination path" $false }
    if (-not (Test-Path -LiteralPath $src)) { Fail "path not found: $src" $false }
    $dst = Expand-Destination $src $dst
    if ($dst.TrimEnd('\') -ieq $src.TrimEnd('\')) { Fail "source and destination are the same" $false }
    if (Test-Path -LiteralPath $dst) { Fail "destination already exists: $dst" $false }
    $isDir = Test-Path -LiteralPath $src -PathType Container
    if ($isDir -and $dst.StartsWith($src.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) { Fail "cannot copy a folder into itself" $false }
    try {
      $parent = Split-Path -Parent $dst
      if ($parent -and -not (Test-Path -LiteralPath $parent -PathType Container)) { [void][IO.Directory]::CreateDirectory($parent) }
      if ($isDir) { Copy-Item -LiteralPath $src -Destination $dst -Recurse -ErrorAction Stop }
      else { Copy-Item -LiteralPath $src -Destination $dst -ErrorAction Stop }
    } catch { Fail "could not copy '$src': $($_.Exception.Message)" $false }
    Out-J ([ordered]@{ ok = $true; data = [ordered]@{ action = "copied"; from = $src; to = $dst; kind = $(if ($isDir) { "folder" } else { "file" }) }; verified = $true })
  }
  "files.delete" {
    $p = Resolve-FullPath (Arg-Value $args_ @('path', 'file', 'folder', 'target'))
    if (-not $p) { Fail "needs a file or folder path" $false }
    if (-not (Test-Path -LiteralPath $p)) { Fail "path not found: $p" $false }
    if (-not (Test-SafeDeletePath $p)) { Fail "refusing to delete protected location: $p" $false }
    $isDir = Test-Path -LiteralPath $p -PathType Container
    try {
      Add-Type -AssemblyName Microsoft.VisualBasic -ErrorAction SilentlyContinue
      if ($isDir) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p, [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs, [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin) }
      else { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs, [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin) }
    } catch { Fail "could not delete '$p': $($_.Exception.Message)" $false }
    if (Test-Path -LiteralPath $p) { Fail "delete did not remove '$p'" $false }
    Out-J ([ordered]@{ ok = $true; data = [ordered]@{ action = "deleted"; path = $p; kind = $(if ($isDir) { "folder" } else { "file" }); recycled = $true }; verified = $true })
  }
  "files.open" {
    $p = Resolve-FullPath (Arg-Value $args_ @('path', 'file', 'folder', 'target'))
    if (-not $p) { Fail "needs a file or folder path" $false }
    if (-not (Test-Path -LiteralPath $p)) { Fail "path not found: $p" $false }
    try { Start-Process -FilePath $p -ErrorAction Stop } catch { Fail "could not open '$p': $($_.Exception.Message)" $false }
    Out-J ([ordered]@{ ok = $true; data = [ordered]@{ action = "opened"; path = $p }; verified = $true })
  }
  "media.play_pause" {
    [Native]::keybd_event(0xB3, 0, 0, [UIntPtr]::Zero)
    [Native]::keybd_event(0xB3, 0, 2, [UIntPtr]::Zero)
    Out-J ([ordered]@{ ok = $true; data = [ordered]@{ action = "media play/pause key sent"; note = "playback state cannot be verified from a browser" } })
  }
  "media.next" {
    [Native]::keybd_event(0xB0, 0, 0, [UIntPtr]::Zero)
    [Native]::keybd_event(0xB0, 0, 2, [UIntPtr]::Zero)
    Out-J ([ordered]@{ ok = $true; data = [ordered]@{ action = "next track key sent" } })
  }
  "media.previous" {
    [Native]::keybd_event(0xB1, 0, 0, [UIntPtr]::Zero)
    [Native]::keybd_event(0xB1, 0, 2, [UIntPtr]::Zero)
    Out-J ([ordered]@{ ok = $true; data = [ordered]@{ action = "previous track key sent" } })
  }
  "browser.open" {
    $url = "$($args_.url)".Trim()
    if ($url -notmatch '^https?://') { Fail "bad url" $false }
    $requested = "$($args_.browser)".Trim().ToLower()
    $want = $requested
    if (-not $want) {
      $purpose = "$($args_.purpose)".Trim().ToLower()
      $musicHost = '(?i)^https?://([^/]+\.)?(music\.youtube\.com|open\.spotify\.com|play\.spotify\.com|spotify\.com|soundcloud\.com|music\.apple\.com|gaana\.com|jiosaavn\.com|wynk\.in|deezer\.com|tidal\.com|pandora\.com|audiomack\.com|hungama\.com)([/:?#]|$)'
      $isMusic = ($purpose -eq 'music') -or ($url -match $musicHost)
      # Only music playback defaults to Brave; every other browser action defaults to Chrome.
      $want = if ($isMusic) { 'brave' } else { 'chrome' }
    }
    $map = @{
      chrome = @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe", "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe")
      brave = @("$env:ProgramFiles\BraveSoftware\Brave-Browser\Application\brave.exe", "$env:LOCALAPPDATA\BraveSoftware\Brave-Browser\Application\brave.exe")
      edge = @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe")
      firefox = @("$env:ProgramFiles\Mozilla Firefox\firefox.exe", "${env:ProgramFiles(x86)}\Mozilla Firefox\firefox.exe")
      opera = @("$env:LOCALAPPDATA\Programs\Opera\opera.exe", "$env:ProgramFiles\Opera\opera.exe")
      vivaldi = @("$env:LOCALAPPDATA\Vivaldi\Application\vivaldi.exe", "$env:ProgramFiles\Vivaldi\Application\vivaldi.exe")
      chromium = @("$env:LOCALAPPDATA\Chromium\Application\chrome.exe", "$env:ProgramFiles\Chromium\Application\chrome.exe")
    }
    $exe = @($map[$want]) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
    if (-not $exe) {
      if ($requested) { Fail "browser '$want' not found on this system" $false }
      $alt = if ($want -eq 'chrome') { 'brave' } else { 'chrome' }
      $exe = @($map[$alt]) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
      if ($exe) { $want = $alt }
    }
    if ($exe) {
      Start-Process $exe $url
      Out-J ([ordered]@{ ok = $true; data = [ordered]@{ action = "opened"; browser = $want; url = $url } })
    } else {
      Start-Process $url
      Out-J ([ordered]@{ ok = $true; data = [ordered]@{ action = "opened"; browser = "default"; url = $url } })
    }
  }
  "cursor.get" {
    $p = [Native]::Pos()
    $sz = [Native]::ScreenSize()
    Out-J ([ordered]@{ ok = $true; data = [ordered]@{ x = [int]$p[0]; y = [int]$p[1]; width = [int]$sz[0]; height = [int]$sz[1] }; verified = $true })
  }
  "cursor.move" {
    $sz = [Native]::ScreenSize(); $w = [int]$sz[0]; $h = [int]$sz[1]
    $targetX = $null; $targetY = $null
    $posName = Arg-Value $args_ @('position', 'pos', 'where', 'place')
    if ($posName) {
      $pt = Get-NamedPosition "$posName" $w $h
      if ($null -eq $pt) { Fail "unknown cursor position: $posName" $false }
      $targetX = [int]$pt[0]; $targetY = [int]$pt[1]
    } else {
      $dx = Arg-Int $args_ @('dx', 'deltaX', 'x_delta')
      $dy = Arg-Int $args_ @('dy', 'deltaY', 'y_delta')
      $cur = [Native]::Pos()
      if ($null -ne $dx -or $null -ne $dy) {
        $targetX = [int]$cur[0] + $(if ($null -ne $dx) { [int]$dx } else { 0 })
        $targetY = [int]$cur[1] + $(if ($null -ne $dy) { [int]$dy } else { 0 })
      } else {
        $ax = Arg-Int $args_ @('x', 'left')
        $ay = Arg-Int $args_ @('y', 'top')
        if ($null -eq $ax -and $null -eq $ay) { Fail "cursor move needs x,y or position or dx,dy" $false }
        $targetX = $(if ($null -ne $ax) { [int]$ax } else { [int]$cur[0] })
        $targetY = $(if ($null -ne $ay) { [int]$ay } else { [int]$cur[1] })
      }
    }
    $tx = Clamp-Val $targetX 0 ($w - 1)
    $ty = Clamp-Val $targetY 0 ($h - 1)
    [void][Native]::SetCursorPos($tx, $ty)
    Start-Sleep -Milliseconds 60
    $got = [Native]::Pos()
    $gx = [int]$got[0]; $gy = [int]$got[1]
    $ok = ([Math]::Abs($gx - $tx) -le 2 -and [Math]::Abs($gy - $ty) -le 2)
    Out-J ([ordered]@{ ok = $ok; data = [ordered]@{ x = $gx; y = $gy; targetX = $tx; targetY = $ty; width = $w; height = $h }; verified = $ok; error = if ($ok) { $null } else { "cursor stopped at ($gx,$gy) instead of ($tx,$ty)" } })
  }
  "cursor.click" {
    $sz = [Native]::ScreenSize(); $w = [int]$sz[0]; $h = [int]$sz[1]
    $name = Arg-Value $args_ @('name', 'text', 'label', 'element', 'description', 'target')
    $cx = $null; $cy = $null; $matched = $null; $matchedType = $null
    if ($name) {
      $m = Find-UiElement "$name"
      if ($null -eq $m) { Start-Sleep -Milliseconds 250; $m = Find-UiElement "$name" }
      if ($null -eq $m) { Fail "no visible control matching '$name' on screen" $false }
      $matched = "$($m.element.name)"
      $matchedType = "$($m.element.type)"
      $cx = [int]$m.element.x; $cy = [int]$m.element.y
    } else {
      $bx = Arg-Int $args_ @('x', 'left')
      $by = Arg-Int $args_ @('y', 'top')
      $posName = Arg-Value $args_ @('position', 'pos')
      if ($posName) {
        $pt = Get-NamedPosition "$posName" $w $h
        if ($null -eq $pt) { Fail "unknown cursor position: $posName" $false }
        $bx = [int]$pt[0]; $by = [int]$pt[1]
      }
      if (($null -ne $bx) -xor ($null -ne $by)) { Fail "click needs both x and y" $false }
      if ($null -ne $bx) { $cx = Clamp-Val ([int]$bx) 0 ($w - 1); $cy = Clamp-Val ([int]$by) 0 ($h - 1) }
    }
    if ($null -ne $cx) {
      [void][Native]::SetCursorPos([int]$cx, [int]$cy)
      Start-Sleep -Milliseconds 70
    }
    $cur = [Native]::Pos()
    $button = "$(Arg-Value $args_ @('button', 'mouseButton'))".Trim().ToLower()
    if ($button -notin @('left', 'right', 'middle')) { $button = 'left' }
    $clicksRaw = Arg-Int $args_ @('clicks', 'count')
    $clicks = if ($null -ne $clicksRaw) { [int]$clicksRaw } else { 1 }
    $n = Invoke-MouseButton $button $clicks
    Out-J ([ordered]@{ ok = $true; data = [ordered]@{ x = [int]$cur[0]; y = [int]$cur[1]; button = $button; clicks = $n; element = $matched; elementType = $matchedType }; verified = $true })
  }
  "cursor.scroll" {
    $dir = "$(Arg-Value $args_ @('direction', 'dir'))".Trim().ToLower()
    if (-not $dir) { $dir = 'down' }
    if ($dir -notin @('up', 'down')) { Fail "scroll direction must be up or down" $false }
    $amountRaw = Arg-Int $args_ @('amount', 'clicks', 'steps', 'times')
    $amount = Clamp-Val $(if ($null -ne $amountRaw) { [int]$amountRaw } else { 3 }) 1 20
    $bx = Arg-Int $args_ @('x', 'left'); $by = Arg-Int $args_ @('y', 'top')
    if ($null -ne $bx -and $null -ne $by) {
      $sz = [Native]::ScreenSize()
      [void][Native]::SetCursorPos((Clamp-Val $bx 0 ([int]$sz[0] - 1)), (Clamp-Val $by 0 ([int]$sz[1] - 1)))
      Start-Sleep -Milliseconds 50
    }
    $delta = if ($dir -eq 'up') { 120 } else { -120 }
    $wheel = [BitConverter]::ToUInt32([BitConverter]::GetBytes([int]$delta), 0)
    for ($i = 0; $i -lt $amount; $i++) {
      [Native]::mouse_event([uint32]0x0800, 0, 0, $wheel, [UIntPtr]::Zero)
      Start-Sleep -Milliseconds 35
    }
    $cur = [Native]::Pos()
    Out-J ([ordered]@{ ok = $true; data = [ordered]@{ direction = $dir; amount = $amount; x = [int]$cur[0]; y = [int]$cur[1] }; verified = $true })
  }
  "cursor.drag" {
    $x1 = Arg-Int $args_ @('x1', 'fromX', 'startX', 'sx')
    $y1 = Arg-Int $args_ @('y1', 'fromY', 'startY', 'sy')
    $x2 = Arg-Int $args_ @('x2', 'toX', 'endX', 'ex')
    $y2 = Arg-Int $args_ @('y2', 'toY', 'endY', 'ey')
    if ($null -eq $x1 -or $null -eq $y1 -or $null -eq $x2 -or $null -eq $y2) { Fail "drag needs x1,y1 and x2,y2" $false }
    $sz = [Native]::ScreenSize(); $w = [int]$sz[0]; $h = [int]$sz[1]
    $ax = Clamp-Val $x1 0 ($w - 1); $ay = Clamp-Val $y1 0 ($h - 1)
    $bx = Clamp-Val $x2 0 ($w - 1); $by = Clamp-Val $y2 0 ($h - 1)
    [void][Native]::SetCursorPos($ax, $ay)
    Start-Sleep -Milliseconds 60
    [Native]::mouse_event([uint32]0x0002, 0, 0, [uint32]0, [UIntPtr]::Zero)
    $steps = 12
    for ($i = 1; $i -le $steps; $i++) {
      $px = [int]($ax + ($bx - $ax) * $i / $steps)
      $py = [int]($ay + ($by - $ay) * $i / $steps)
      [void][Native]::SetCursorPos($px, $py)
      Start-Sleep -Milliseconds 25
    }
    [Native]::mouse_event([uint32]0x0004, 0, 0, [uint32]0, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 60
    $cur = [Native]::Pos()
    $ok = ([Math]::Abs([int]$cur[0] - $bx) -le 3 -and [Math]::Abs([int]$cur[1] - $by) -le 3)
    Out-J ([ordered]@{ ok = $ok; data = [ordered]@{ x1 = $ax; y1 = $ay; x2 = $bx; y2 = $by }; verified = $ok; error = if ($ok) { $null } else { "drag ended at ($($cur[0]),$($cur[1]))" } })
  }
  "keyboard.type" {
    $text = Arg-Value $args_ @('text', 'value', 'content', 'string', 'query')
    if ($null -eq $text) {
      $p = $args_.PSObject.Properties['text']
      if ($null -ne $p -and $null -ne $p.Value) { $text = "$($p.Value)" }
    }
    if ($null -eq $text) { Fail "keyboard.type needs text" $false }
    $text = "$text"
    try {
      [Native]::TypeUnicode($text)
    } catch {
      Fail "could not type text: $($_.Exception.Message)" $false
    }
    Start-Sleep -Milliseconds 80
    Out-J ([ordered]@{ ok = $true; data = [ordered]@{ action = "typed"; chars = $text.Length }; verified = $true })
  }
  "keyboard.press" {
    $key = "$(Arg-Value $args_ @('key', 'keys', 'combo', 'shortcut', 'press'))".Trim()
    if (-not $key) { Fail "keyboard.press needs key" $false }
    if (-not (Send-KeyCombo $key)) { Fail "unknown key: $key" $false }
    Start-Sleep -Milliseconds 90
    Out-J ([ordered]@{ ok = $true; data = [ordered]@{ action = "pressed"; key = $key }; verified = $true })
  }
  "screen.look" {
    $sz = [Native]::ScreenSize(); $w = [int]$sz[0]; $h = [int]$sz[1]
    $active = ("$([Native]::ForegroundTitle())" -replace '[\x00-\x1F\x7F]+', ' ' -replace '\s+', ' ').Trim()
    $els = @(Get-UiElements 240)
    $img = $null
    if ("$($args_.image)" -ne 'false') { $img = Get-CaptureJpeg }
    if ($null -eq $img -and $els.Count -eq 0 -and -not $active) { Fail "could not capture the screen (needs an interactive desktop session)" $false }
    $ocrLines = @(); $ocrText = ""
    if ($els.Count -lt 24 -or $active -match '(?i)whatsapp') {
      $target = [Native]::GetForegroundWindow()
      if ($active -match '(?i)whatsapp') {
        $wa = Get-WhatsAppWindow
        if ($wa) { $target = [IntPtr]$wa.MainWindowHandle }
      }
      $wd = $null
      if ($target -ne [IntPtr]::Zero) { $wd = Get-WindowOcrData $target }
      if ($null -ne $wd) {
        $ocrLines = @($wd.lines)
        $ocrText = "$($wd.text)"
      } else {
        $sl = Get-ScreenOcrLines
        if ($null -ne $sl) {
          $ocrLines = @($sl | Sort-Object @{ Expression = { [int]$_.y } }, @{ Expression = { [int]$_.x } })
          $ocrText = (@($ocrLines | ForEach-Object { "$($_.text)" }) -join "`n").Trim()
        }
      }
      if ($ocrText.Length -gt 8000) { $ocrText = $ocrText.Substring(0, 8000) }
      if ($ocrLines.Count -gt 200) { $ocrLines = @($ocrLines | Select-Object -First 200) }
    }
    $data = [ordered]@{ width = $w; height = $h; activeWindow = $active; elements = $els; hasImage = ($null -ne $img); text = $ocrText; lines = @($ocrLines) }
    if ($null -ne $img) { $data.imageDataUrl = $img }
    Out-J ([ordered]@{ ok = $true; data = $data; verified = $true })
  }
  "whatsapp.send" {
    $contact = "$(Arg-Value $args_ @('contact', 'name', 'to', 'chat', 'person'))".Trim().Trim('"').Trim("'")
    if (-not $contact) { Fail "whatsapp.send needs a contact name" $false }
    $msg = $null
    foreach ($mk in @('message', 'text', 'caption', 'body')) {
      $prop = $args_.PSObject.Properties[$mk]
      if ($null -ne $prop -and $null -ne $prop.Value) { $msg = "$($prop.Value)"; break }
    }
    if ($null -ne $msg) { $msg = $msg.Trim() }
    if (-not $msg) { $msg = $null }
    $fileRaw = Arg-Value $args_ @('file', 'filePath', 'filepath', 'path', 'image', 'attachment', 'photo', 'document')
    if ($fileRaw -is [System.Array]) { $fileRaw = @($fileRaw)[0] }
    $sinceArg = Arg-Value $args_ @('since', 'after', 'newerThan', 'newerthan', 'modifiedAfter', 'modifiedafter')
    $maxAgeArg = Arg-Value $args_ @('maxAgeMinutes', 'maxage', 'maxageminutes', 'withinMinutes')
    $file = $null
    if ($null -ne $fileRaw -and "$fileRaw".Trim()) {
      $file = Resolve-WhatsAppFile "$fileRaw" $sinceArg $maxAgeArg
      if (-not $file) {
        if (Test-WhatsAppLatestSpec "$fileRaw") {
          $dl = Join-Path $env:USERPROFILE 'Downloads'
          $newest = $null
          try {
            $newest = Get-ChildItem -LiteralPath $dl -File -ErrorAction SilentlyContinue | Where-Object { $_.Length -gt 0 -and $_.Extension -notmatch '^\.(crdownload|tmp|part|partial)$' } | Sort-Object LastWriteTime -Descending | Select-Object -First 1
          } catch { }
          $detail = if ($newest) { "newest existing file is '$($newest.Name)' from $($newest.LastWriteTime.ToString('yyyy-MM-dd HH:mm'))" } else { "the folder has no files" }
          Fail "no newly downloaded file found in $dl ($detail) - download it first or pass its exact path" $false
        }
        Fail "file not found for WhatsApp share: $fileRaw" $false
      }
    }
    $wa = Get-WhatsAppWindow
    $launchedNow = $false
    if (-not $wa) { $wa = Start-WhatsAppWindow; $launchedNow = $true }
    if (-not $wa) { Fail "WhatsApp is not installed or did not open" $false }
    $h = [IntPtr]$wa.MainWindowHandle
    $focused = Focus-Window $h
    if (-not $focused) { Start-Sleep -Milliseconds 250; $focused = Focus-Window $h }
    if (-not $focused) { Fail "could not bring WhatsApp to the foreground" $false }
    Start-Sleep -Milliseconds $(if ($launchedNow) { 1800 } else { 450 })
    $cr = New-Object Native+RECT
    if (-not [Native]::GetClientRect($h, [ref]$cr)) { Fail "could not measure the WhatsApp window" $false }
    $pt = New-Object Native+POINT
    [void][Native]::ClientToScreen($h, [ref]$pt)
    $cx = [int]$pt.X; $cy = [int]$pt.Y
    $cw = [int]($cr.Right - $cr.Left); $ch = [int]($cr.Bottom - $cr.Top)
    if ($cw -lt 480 -or $ch -lt 320) { Fail "WhatsApp window is too small to operate" $false }
    $dpi = 96
    try { $d = [Native]::GetDpiForWindow($h); if ($d -ge 72) { $dpi = [int]$d } } catch { }
    $scale = $dpi / 96.0

    # every read uses PrintWindow pixels of the WhatsApp window itself, mapped to
    # screen coords, so ROOKI's always-on-top overlay can never hide the header
    $winData = Get-WindowOcrData $h
    $lines = if ($null -ne $winData) { @($winData.lines) } else { Get-ScreenOcrLines }
    $ocrAvailable = ($null -ne $lines -and @($lines).Count -gt 0)
    $leftEdge = [int]$cx
    $leftRight = [int]($cx + $cw * 0.34)
    $searchLeft = [int]($cx + $cw * 0.03); $searchRight = [int]($cx + $cw * 0.34)
    $searchTop = [int]($cy + $ch * 0.05); $searchBottom = [int]($cy + $ch * 0.19)
    $listTop = [int]($cy + $ch * 0.19); $listBottom = [int]($cy + $ch - 1)
    $hx0 = [int]($cx + $cw * 0.36); $hx1 = [int]($cx + $cw - 1); $hy1 = [int]($cy + $ch * 0.125)

    $searchX = [int]($cx + $cw * 0.19); $searchY = [int]($cy + $ch * 0.15)
    if ($ocrAvailable) {
      foreach ($l in @($lines)) {
        if ($null -eq $l) { continue }
        $lw = [int]$l.w; $lh = [int]$l.h
        $lcx = [int]$l.x + [int]($lw / 2); $lcy = [int]$l.y + [int]($lh / 2)
        if ($lcx -lt $searchLeft -or $lcx -gt $searchRight -or $lcy -lt $searchTop -or $lcy -gt $searchBottom) { continue }
        if ("$($l.text)" -match '(?i)search|new chat') { $searchX = $lcx; $searchY = $lcy; break }
      }
    }

    # open the contact: focus search, paste the name, click the matching result
    # row; Enter is the fallback only when no row matched in the OCR layout
    $header = ""
    $headerOk = $false
    $opened = $false
    $lastHeader = ""
    $lastLines = $lines
    for ($try = 0; $try -lt 2 -and -not $opened; $try++) {
      Invoke-WaClick $searchX $searchY
      Start-Sleep -Milliseconds 320
      [void](Send-KeyCombo "ctrl+a")
      if (-not (Invoke-PasteText $contact)) { Fail "could not copy the contact name to the clipboard" $false }
      Start-Sleep -Milliseconds 850
      $sr = Get-WaOcrLines $h
      if ($null -eq $sr -or @($sr).Count -eq 0) { Fail "could not read the WhatsApp window (OCR unavailable)" $false }
      $ocrAvailable = $true
      $lastLines = $sr
      $searchText = Get-OcrRegionText $sr $searchLeft $searchTop $searchRight $searchBottom
      $searchNorm = Get-NormText $searchText
      if (-not $searchNorm -or $searchNorm -match 'search or start|start a new chat') { continue }
      if ((Get-WaContactScore $searchText $contact) -lt 55) { continue }
      $row = $null
      for ($wt = 0; $wt -lt 3 -and $null -eq $row; $wt++) {
        $row = Find-WaContactLine $sr $contact $leftEdge $leftRight $listTop $listBottom
        if ($null -eq $row) { Start-Sleep -Milliseconds 320; $sr = Get-WaOcrLines $h }
      }
      if ($null -ne $row) {
        Invoke-WaClick ([int]$row.x) ([int]$row.y)
        Start-Sleep -Milliseconds 1050
      } else {
        [void](Send-KeyCombo "enter")
        Start-Sleep -Milliseconds 1150
      }
      $lines = Get-WaOcrLines $h
      if ($null -eq $lines -or @($lines).Count -eq 0) { continue }
      $lastLines = $lines
      $lastHeader = (Get-OcrRegionText $lines $hx0 $cy $hx1 $hy1).Trim()
      if ($lastHeader -and (Test-OcrContact $lines $contact $hx0 $cy $hx1 $hy1)) {
        $header = $lastHeader; $headerOk = $true; $opened = $true; break
      }
      if ($null -ne $row) {
        Invoke-WaClick $searchX $searchY
        Start-Sleep -Milliseconds 280
        [void](Send-KeyCombo "ctrl+a")
        if (-not (Invoke-PasteText $contact)) { Fail "could not copy the contact name to the clipboard" $false }
        Start-Sleep -Milliseconds 800
        [void](Send-KeyCombo "enter")
        Start-Sleep -Milliseconds 1150
        $lines = Get-WaOcrLines $h
        if ($null -ne $lines -and @($lines).Count -gt 0) {
          $lastLines = $lines
          $lastHeader = (Get-OcrRegionText $lines $hx0 $cy $hx1 $hy1).Trim()
          if ($lastHeader -and (Test-OcrContact $lines $contact $hx0 $cy $hx1 $hy1)) {
            $header = $lastHeader; $headerOk = $true; $opened = $true; break
          }
        }
      }
    }
    # last resort: clear the search and scan the visible chat list rows
    if (-not $opened) {
      Invoke-WaClick $searchX $searchY
      Start-Sleep -Milliseconds 200
      [void](Send-KeyCombo "ctrl+a")
      [void](Send-KeyCombo "backspace")
      Start-Sleep -Milliseconds 550
      $lines = Get-WaOcrLines $h
      if ($null -ne $lines -and @($lines).Count -gt 0) {
        $lastLines = $lines
        $row = Find-WaContactLine $lines $contact $leftEdge $leftRight $listTop $listBottom
        if ($null -ne $row) {
          Invoke-WaClick ([int]$row.x) ([int]$row.y)
          Start-Sleep -Milliseconds 1050
          $lines = Get-WaOcrLines $h
          if ($null -ne $lines -and @($lines).Count -gt 0) {
            $lastLines = $lines
            $lastHeader = (Get-OcrRegionText $lines $hx0 $cy $hx1 $hy1).Trim()
            if ($lastHeader -and (Test-OcrContact $lines $contact $hx0 $cy $hx1 $hy1)) {
              $header = $lastHeader; $headerOk = $true; $opened = $true
            }
          }
        }
      }
    }
    if (-not $opened) {
      $shown = Get-NormText $lastHeader
      if (-not $shown) { $shown = "no visible chat header" }
      $names = @()
      if ($null -ne $lastLines) { $names = @(Get-WaVisibleNames $lastLines $leftEdge $leftRight $listTop $listBottom | Select-Object -First 10) }
      $vis = if ($names.Count) { $names -join ', ' } else { 'none' }
      Fail "WhatsApp chat for '$contact' did not open (header shows: $shown; visible chats: $vis)" $false
    }

    if (-not $msg -and -not $file) {
      Out-J ([ordered]@{
        ok = $true; verified = ($headerOk -eq $true)
        summary = "opened chat with $contact on WhatsApp"
        data = [ordered]@{ action = "opened"; contact = $contact; header = $header; verified = ($headerOk -eq $true) }
      })
    }

    if ($file) {
      if (-not [Native]::SetClipboardFiles(@($file))) { Fail "could not put the file on the clipboard" $false }
      Invoke-WaClick ([int]($cx + $cw * 0.55)) ([int]($cy + $ch * 0.956))
      Start-Sleep -Milliseconds 180
      [void](Send-KeyCombo "ctrl+v")
      Start-Sleep -Milliseconds 1900
      $preview = $false
      $lines = Get-WaOcrLines $h
      if ($null -ne $lines) {
        $ocrAvailable = $true
        $capText = Get-OcrRegionText $lines ([int]($cx + $cw * 0.36)) ([int]($cy + $ch * 0.72)) $hx1 ([int]($cy + $ch * 0.90))
        $preview = ($capText -match '(?i)caption')
        if (-not $preview) {
          Start-Sleep -Milliseconds 600
          [void](Send-KeyCombo "ctrl+v")
          Start-Sleep -Milliseconds 1700
          $lines = Get-WaOcrLines $h
          if ($null -ne $lines) {
            $capText = Get-OcrRegionText $lines ([int]($cx + $cw * 0.36)) ([int]($cy + $ch * 0.72)) $hx1 ([int]($cy + $ch * 0.90))
            $preview = ($capText -match '(?i)caption')
          }
        }
        if (-not $preview) { Fail "WhatsApp did not show an attachment preview for '$([IO.Path]::GetFileName($file))'" $false }
      }
      if ($msg) {
        Invoke-WaClick ([int]($cx + $cw * 0.62)) ([int]($cy + $ch * 0.833))
        Start-Sleep -Milliseconds 180
        if (-not (Invoke-PasteText $msg)) { Fail "could not copy the caption to the clipboard" $false }
        Start-Sleep -Milliseconds 220
      }
      $sendX = [int]($cx + $cw - 38 * $scale)
      $sendY = [int]($cy + $ch - 51 * $scale)
      Invoke-WaClick $sendX $sendY
      Start-Sleep -Milliseconds 2000
      $lines2 = Get-WaOcrLines $h
      $verified = $ocrAvailable
      if ($null -ne $lines2) {
        $capAfter = Get-OcrRegionText $lines2 ([int]($cx + $cw * 0.36)) ([int]($cy + $ch * 0.72)) $hx1 ([int]($cy + $ch * 0.90))
        $composerAfter = Get-OcrRegionText $lines2 ([int]($cx + $cw * 0.36)) ([int]($cy + $ch * 0.88)) $hx1 ([int]($cy + $ch - 1))
        $stillPreview = ($capAfter -match '(?i)caption') -and ($composerAfter -notmatch '(?i)message')
        if ($stillPreview) {
          Invoke-WaClick $sendX $sendY
          Start-Sleep -Milliseconds 1500
          $lines2 = Get-WaOcrLines $h
          if ($null -ne $lines2) {
            $capAfter = Get-OcrRegionText $lines2 ([int]($cx + $cw * 0.36)) ([int]($cy + $ch * 0.72)) $hx1 ([int]($cy + $ch * 0.90))
            $composerAfter = Get-OcrRegionText $lines2 ([int]($cx + $cw * 0.36)) ([int]($cy + $ch * 0.88)) $hx1 ([int]($cy + $ch - 1))
            $stillPreview = ($capAfter -match '(?i)caption') -and ($composerAfter -notmatch '(?i)message')
          }
        }
        if ($null -ne $lines2 -and $stillPreview) { Fail "WhatsApp attachment could not be sent" $false }
        if ($null -ne $lines2) {
          $hdrOk2 = Test-OcrContact $lines2 $contact $hx0 $cy $hx1 $hy1
          if (-not $hdrOk2) { Fail "WhatsApp chat changed before the file could be verified" $false }
        }
      }
      $leaf = [IO.Path]::GetFileName($file)
      $summary = "shared $leaf with $contact on WhatsApp" + $(if ($msg) { " with message: $msg" } else { "" })
      Out-J ([ordered]@{
        ok = $true; verified = $verified; summary = $summary
        data = [ordered]@{ action = "shared"; contact = $contact; file = $file; message = $msg; header = $header; verified = $verified }
      })
    }

    Invoke-WaClick ([int]($cx + $cw * 0.55)) ([int]($cy + $ch * 0.956))
    Start-Sleep -Milliseconds 180
    if (-not (Invoke-PasteText $msg)) { Fail "could not copy the message to the clipboard" $false }
    Start-Sleep -Milliseconds 250
    [void](Send-KeyCombo "enter")
    Start-Sleep -Milliseconds 1000
    $lines = Get-WaOcrLines $h
    $verified = $ocrAvailable
    if ($null -ne $lines) {
      $composerText = (Get-OcrRegionText $lines ([int]($cx + $cw * 0.36)) ([int]($cy + $ch * 0.90)) $hx1 ([int]($cy + $ch - 1))).Trim()
      $skipWords = @('message', 'caption', 'type', 'send', 'text')
      $sampleToks = @((Get-NormText $msg) -split ' ' | Where-Object { $_.Length -ge 3 -and ($skipWords -notcontains $_) } | Select-Object -First 4)
      $sample = $sampleToks -join ' '
      $stillThere = ($sample -and (Get-NormText $composerText).Contains($sample))
      if ($stillThere) {
        [void](Send-KeyCombo "enter")
        Start-Sleep -Milliseconds 900
        $lines = Get-WaOcrLines $h
        if ($null -ne $lines) {
          $composerText = (Get-OcrRegionText $lines ([int]($cx + $cw * 0.36)) ([int]($cy + $ch * 0.90)) $hx1 ([int]($cy + $ch - 1))).Trim()
          $stillThere = ($sample -and (Get-NormText $composerText).Contains($sample))
        }
      }
      if ($stillThere) { Fail "WhatsApp message did not send (text is still in the composer)" $false }
    }
    $summary = "sent message to $contact on WhatsApp: $msg"
    Out-J ([ordered]@{
      ok = $true; verified = $verified; summary = $summary
      data = [ordered]@{ action = "sent"; contact = $contact; message = $msg; header = $header; verified = $verified }
    })
  }
  default { Fail "unknown tool: $tool" $false }
}
