<#
.SYNOPSIS
  Installs PoE2CurrencyScanner to start automatically on Windows boot (BEFORE any user logs in)
  and restart automatically on failure.

.PARAMETER Mode
  Auto (default): Uses NSSM if installed in PATH, otherwise uses Windows Scheduled Task as NT AUTHORITY\SYSTEM.
  TaskScheduler: Forces built-in Windows Scheduled Task (zero external dependencies).
  NSSM: Forces NSSM Windows Service.
#>
param(
  [ValidateSet('Auto', 'TaskScheduler', 'NSSM')]
  [string]$Mode = 'Auto'
)

$ErrorActionPreference = 'Stop'
$ServiceName = 'PoE2CurrencyScanner'
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$ServerEntry = Join-Path $RepoRoot 'apps\server\dist\index.js'
$EnvFile = Join-Path $RepoRoot '.env'
$LogsDir = Join-Path $RepoRoot 'logs'
$RunnerCmd = Join-Path $PSScriptRoot 'run-server.cmd'

# Require Administrator privileges
$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Error "Administrator privileges required. Right-click PowerShell and select 'Run as Administrator', then re-run this script."
  exit 1
}

if (-not (Test-Path $EnvFile)) {
  Write-Error "Missing .env at $EnvFile. Run 'copy .env.example .env' and configure it before installing."
  exit 1
}

if (-not (Test-Path $ServerEntry)) {
  Write-Error "Missing built server at $ServerEntry. Run 'npm.cmd run build' first."
  exit 1
}

$nodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  Write-Error "node.exe not found in system PATH."
  exit 1
}

New-Item -ItemType Directory -Force -Path $LogsDir | Out-Null

$nssmCmd = Get-Command nssm.exe -ErrorAction SilentlyContinue
$useNssm = ($Mode -eq 'NSSM') -or ($Mode -eq 'Auto' -and $null -ne $nssmCmd)

if ($useNssm) {
  if (-not $nssmCmd) {
    Write-Error "Mode 'NSSM' selected, but nssm.exe was not found in PATH."
    exit 1
  }
  Write-Host "Installing Windows Service '$ServiceName' via NSSM..." -ForegroundColor Cyan
  & nssm.exe stop $ServiceName 2>$null | Out-Null
  & nssm.exe remove $ServiceName confirm 2>$null | Out-Null

  & nssm.exe install $ServiceName $nodeCmd.Source "`"$ServerEntry`""
  & nssm.exe set $ServiceName AppDirectory $RepoRoot
  & nssm.exe set $ServiceName DisplayName "PoE 2 Currency Exchange Scanner"
  & nssm.exe set $ServiceName Description "Self-hosted PoE 2 Currency Exchange arbitrage server + Discord bot"
  & nssm.exe set $ServiceName Start SERVICE_AUTO_START
  & nssm.exe set $ServiceName AppStdout (Join-Path $LogsDir 'server.log')
  & nssm.exe set $ServiceName AppStderr (Join-Path $LogsDir 'server.err.log')
  & nssm.exe set $ServiceName AppRotateFiles 1
  & nssm.exe set $ServiceName AppRotateBytes 5242880
  & nssm.exe start $ServiceName

  Write-Host "`n[OK] Windows Service '$ServiceName' installed and started (runs before login)." -ForegroundColor Green
  Write-Host "Logs: $LogsDir\server.log"
  exit 0
}

Write-Host "Installing Pre-Login Scheduled Task '$ServiceName' (NT AUTHORITY\SYSTEM, AtStartup)..." -ForegroundColor Cyan

# Remove any prior task cleanly
Unregister-ScheduledTask -TaskName $ServiceName -Confirm:$false -ErrorAction SilentlyContinue

$action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c `"$RunnerCmd`"" -WorkingDirectory $RepoRoot
$trigger = New-ScheduledTaskTrigger -AtStartup
$principalSys = New-ScheduledTaskPrincipal -UserId "NT AUTHORITY\SYSTEM" -LogonType ServiceAccount -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -StartWhenAvailable `
  -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -RestartCount 999 `
  -RestartInterval (New-TimeSpan -Minutes 1) `
  -MultipleInstances IgnoreNew

Register-ScheduledTask `
  -TaskName $ServiceName `
  -Action $action `
  -Trigger $trigger `
  -Principal $principalSys `
  -Settings $settings `
  -Description "Always-on PoE 2 Currency Exchange Scanner & Discord Bot (starts at boot before login)" | Out-Null

Start-ScheduledTask -TaskName $ServiceName

Write-Host "`n[OK] Scheduled Task '$ServiceName' registered and started!" -ForegroundColor Green
Write-Host "  Runs as : NT AUTHORITY\SYSTEM (boot-time, even before Windows login)"
Write-Host "  Logs    : $LogsDir\server.log"
Write-Host "  Verify  : Get-ScheduledTask -TaskName $ServiceName | Select State"
