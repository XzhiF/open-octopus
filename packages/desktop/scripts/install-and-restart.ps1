#requires -Version 5.1
<#
  Installs the freshly built desktop app over %LOCALAPPDATA%\Programs\Octopus
  and restarts it.

  The install kills every Octopus process -- including the bundled server, the
  agent that launched this script and its children -- so it MUST run outside
  the Octopus process tree. Without -InTask the script registers a one-shot
  Task Scheduler task (interactive, survives the Octopus kill) and exits.

  Manual use (from a plain terminal):
      powershell -NoProfile -ExecutionPolicy Bypass -File .\install-and-restart.ps1

  Parameters:
      -DelaySeconds N    wait N seconds before killing (lets the current reply land)
      -Source DIR        default <desktop>/release/win-unpacked
      -Target DIR        default %LOCALAPPDATA%\Programs\Octopus
      -NoLaunch          install only, do not start the app afterwards
      -LogFile FILE      default %TEMP%\octopus-install-restart.log
#>
[CmdletBinding()]
param(
  [string]$Source,
  [string]$Target,
  [int]$DelaySeconds = 60,
  [switch]$NoLaunch,
  [string]$LogFile,
  [switch]$InTask
)

$ErrorActionPreference = 'Stop'

$scriptDir = Split-Path -Parent $PSCommandPath
$desktopDir = Split-Path -Parent $scriptDir
if (-not $Source) { $Source = Join-Path $desktopDir 'release\win-unpacked' }
if (-not $Target) { $Target = Join-Path $env:LOCALAPPDATA 'Programs\Octopus' }
if (-not $LogFile) { $LogFile = Join-Path $env:TEMP 'octopus-install-restart.log' }

function Write-Log([string]$Message) {
  $line = '{0}  {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message
  Add-Content -LiteralPath $LogFile -Value $line -Encoding UTF8
}

# --- launcher mode: hand the work to Task Scheduler so the Octopus kill does not take it down ---
if (-not $InTask) {
  $action = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' +
    $PSCommandPath + '" -InTask -DelaySeconds ' + $DelaySeconds
  schtasks /Create /TN 'OctopusInstallRestart' /SC ONCE /ST 23:59 /TR $action /F /IT | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "schtasks /Create failed (exit $LASTEXITCODE)" }
  schtasks /Run /TN 'OctopusInstallRestart' | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "schtasks /Run failed (exit $LASTEXITCODE)" }
  Write-Host "Scheduled 'OctopusInstallRestart' (delay ${DelaySeconds}s). Log: $LogFile"
  exit 0
}

# --- worker mode ---
Write-Log '=== install-and-restart start ==='
Write-Log "source=$Source"
Write-Log "target=$Target"

if (-not (Test-Path -LiteralPath (Join-Path $Source 'Octopus.exe'))) {
  Write-Log "ERROR: source build not found: $Source"
  exit 10
}
if (-not (Test-Path -LiteralPath $Target)) {
  New-Item -ItemType Directory -Path $Target -Force | Out-Null
}

if ($DelaySeconds -gt 0) {
  Write-Log "sleeping ${DelaySeconds}s before killing Octopus"
  Start-Sleep -Seconds $DelaySeconds
}

# Kill Octopus.exe plus every sidecar/agent whose executable lives in the install dir.
$targetPrefix = $Target.TrimEnd('\') + '\'
$victims = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
  $_.Name -ieq 'Octopus.exe' -or
  ($_.ExecutablePath -and $_.ExecutablePath.StartsWith($targetPrefix, [System.StringComparison]::OrdinalIgnoreCase))
}
foreach ($proc in $victims) {
  try {
    Stop-Process -Id $proc.ProcessId -Force -ErrorAction Stop
    Write-Log ("killed {0} ({1})" -f $proc.ProcessId, $proc.Name)
  } catch {
    Write-Log ("kill failed {0} ({1}): {2}" -f $proc.ProcessId, $proc.Name, $_.Exception.Message)
  }
}

function Get-InstallProcesses {
  Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
    $_.Name -ieq 'Octopus.exe' -or
    ($_.ExecutablePath -and $_.ExecutablePath.StartsWith($targetPrefix, [System.StringComparison]::OrdinalIgnoreCase))
  }
}

for ($i = 0; $i -lt 60; $i++) {
  if (-not (Get-InstallProcesses)) { break }
  Start-Sleep -Milliseconds 500
}
$left = Get-InstallProcesses
if ($left) {
  Write-Log ('WARNING: still alive, forcing again: ' + (($left | ForEach-Object { "$($_.ProcessId):$($_.Name)" }) -join ', '))
  $left | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Seconds 2
}

Write-Log 'copying build over install dir'
& robocopy $Source $Target /E /R:5 /W:2 /NFL /NDL /NP /NJH /NJS | Out-Null
$rc = $LASTEXITCODE
Write-Log "robocopy exit=$rc"
if ($rc -ge 8) {
  Write-Log 'ERROR: robocopy failed; install may be incomplete'
}

# Verify the sidecar that matters most (all server fixes live here) actually landed.
$srcIndex = Join-Path $Source 'resources\server\dist\index.js'
$dstIndex = Join-Path $Target 'resources\server\dist\index.js'
try {
  $srcHash = (Get-FileHash -LiteralPath $srcIndex -Algorithm MD5).Hash
  $dstHash = (Get-FileHash -LiteralPath $dstIndex -Algorithm MD5).Hash
  if ($srcHash -eq $dstHash) {
    Write-Log "verify OK: server/dist/index.js md5=$dstHash"
  } else {
    Write-Log "WARNING: server/dist/index.js hash mismatch src=$srcHash dst=$dstHash"
  }
} catch {
  Write-Log ("verify failed: {0}" -f $_.Exception.Message)
}

# Launch either way: if the copy failed, at least bring the (old) app back up.
if (-not $NoLaunch) {
  $exe = Join-Path $Target 'Octopus.exe'
  if (Test-Path -LiteralPath $exe) {
    Write-Log "launching $exe"
    Start-Process -FilePath $exe -WorkingDirectory $Target
  } else {
    Write-Log "ERROR: $exe not found, cannot launch"
  }
}
Write-Log '=== done ==='
if ($rc -ge 8) { exit 11 }
exit 0
