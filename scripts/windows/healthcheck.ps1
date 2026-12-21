# TradingForge v4 — Localhost Healthcheck
$Port = if ($env:PORT) { $env:PORT } else { '8000' }
try {
  $res = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/v1/health" -TimeoutSec 4
  if ($res.success) {
    Write-Host "HEALTHY | Service: $($res.service) v$($res.version) | SQLite: $($res.sqliteMode) | Accounts: $($res.accounts) | Session: $($res.session.name)" -ForegroundColor Green
    exit 0
  }
  Write-Error "UNHEALTHY: $($res | ConvertTo-Json -Compress)"
  exit 1
} catch {
  Write-Error "OFFLINE: Tidak dapat menghubungi http://127.0.0.1:$Port/api/v1/health ($($_.Exception.Message))"
  exit 1
}
