$ErrorActionPreference = 'SilentlyContinue'
$ServiceName = 'PoE2CurrencyScanner'

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Error "Administrator privileges required. Run PowerShell as Administrator."
  exit 1
}

$nssmCmd = Get-Command nssm.exe -ErrorAction SilentlyContinue
if ($nssmCmd) {
  & nssm.exe stop $ServiceName | Out-Null
  & nssm.exe remove $ServiceName confirm | Out-Null
}

$task = Get-ScheduledTask -TaskName $ServiceName -ErrorAction SilentlyContinue
if ($task) {
  Stop-ScheduledTask -TaskName $ServiceName
  Unregister-ScheduledTask -TaskName $ServiceName -Confirm:$false
  Write-Host "[OK] Removed Scheduled Task '$ServiceName'." -ForegroundColor Green
} else {
  Write-Host "Done." -ForegroundColor Green
}
