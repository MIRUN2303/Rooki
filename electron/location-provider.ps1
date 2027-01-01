# ROOKI native Windows location provider (WinRT Geolocator).
# Prints exactly one JSON line. ASCII only: Windows PowerShell 5.1 reads a
# BOM-less file as ANSI, so non-ASCII characters would corrupt here.
$ErrorActionPreference = 'Stop'

function Write-Json($obj) {
  [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress -Depth 4))
}

$permission = 'Unknown'
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.Devices.Geolocation.Geolocator, Windows.Devices.Geolocation, ContentType = WindowsRuntime]
  $null = [Windows.Devices.Geolocation.Geoposition, Windows.Devices.Geolocation, ContentType = WindowsRuntime]
  $null = [Windows.Devices.Geolocation.GeolocationAccessStatus, Windows.Devices.Geolocation, ContentType = WindowsRuntime]

  $asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  })[0]

  function Await-Op($op, $type) {
    $task = $asTask.MakeGenericMethod($type).Invoke($null, @($op))
    if (-not $task.Wait(16000)) {
      throw (New-Object System.TimeoutException 'location request timed out')
    }
    return $task.Result
  }

  $access = Await-Op ([Windows.Devices.Geolocation.Geolocator]::RequestAccessAsync()) ([Windows.Devices.Geolocation.GeolocationAccessStatus])
  $permission = "$access"
  if ($permission -ne 'Allowed') {
    Write-Json @{ ok = $false; error = 'permission_denied'; permission = $permission; message = "Windows location access is $permission for desktop apps." }
    exit 0
  }

  $locator = New-Object Windows.Devices.Geolocation.Geolocator
  $locator.DesiredAccuracy = [Windows.Devices.Geolocation.PositionAccuracy]::High
  $pos = Await-Op ($locator.GetGeopositionAsync([TimeSpan]::Zero, [TimeSpan]::FromSeconds(15))) ([Windows.Devices.Geolocation.Geoposition])
  $coord = $pos.Coordinate
  $point = $coord.Point.Position
  $ts = [int64]0
  try { $ts = [int64]$coord.Timestamp.ToUnixTimeMilliseconds() } catch { $ts = [int64]([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) }
  $locStatus = ''
  try { $locStatus = "$($locator.LocationStatus)" } catch {}

  Write-Json @{
    ok = $true
    latitude = [double]$point.Latitude
    longitude = [double]$point.Longitude
    accuracy = [math]::Round([double]$coord.Accuracy, 1)
    altitude = [math]::Round([double]$point.Altitude, 1)
    timestamp = $ts
    positionSource = "$($coord.PositionSource)"
    permission = $permission
    locationStatus = $locStatus
  }
} catch {
  $msg = "$($_.Exception.Message)"
  $code = 'provider_error'
  if ($msg -match 'denied|permission|Unauthorized|0x80070005') { $code = 'permission_denied' }
  elseif ($msg -match 'timeout|timed out|canceled|cancelled') { $code = 'timeout' }
  elseif ($msg -match 'disabled|not available|unavailable|NoData') { $code = 'device_disabled' }
  Write-Json @{ ok = $false; error = $code; permission = $permission; message = $msg }
}
