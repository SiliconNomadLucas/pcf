# Start local PFC Hub demo (idempotent; prints URLs if already listening)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$existing = Get-NetTCPConnection -LocalPort 8765 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $existing) {
  $dataDir = Join-Path $PSScriptRoot 'data'
  Start-Process -FilePath 'python' `
    -ArgumentList @('hub\pfc_hub.py', '--host', '127.0.0.1', '--port', '8765', '--data', $dataDir, '--setup-secret', 'pfc-demo-setup') `
    -WorkingDirectory $repo `
    -RedirectStandardOutput (Join-Path $env:TEMP 'pfc-hub-demo.log') `
    -RedirectStandardError (Join-Path $env:TEMP 'pfc-hub-demo.err.log') `
    -WindowStyle Hidden | Out-Null
  Start-Sleep -Seconds 1
}
try {
  $health = Invoke-RestMethod 'http://127.0.0.1:8765/api/v1/health' -TimeoutSec 3
  Write-Output "PFC Hub started: $($health.service) $($health.api_version)"
  Write-Output 'Dashboard: http://127.0.0.1:8765/?date=2026-12-17'
  Write-Output 'Mobile PWA: http://127.0.0.1:8765/m'
} catch {
  Write-Output "Start failed. See log: $env:TEMP\pfc-hub-demo.err.log"
  throw
}
