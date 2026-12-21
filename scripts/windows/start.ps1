# TradingForge v4 — Standalone Localhost Runner (100% Independen dari Laragon!)
$ErrorActionPreference = 'Stop'
$Root = Resolve-Path (Join-Path $PSScriptRoot '..\..')
$ServerJs = Join-Path $Root 'apps\api\dist\server.js'
$DataDir = Join-Path $Root 'data'
$LogFile = Join-Path $DataDir 'trading-forge.log'
$ErrFile = Join-Path $DataDir 'trading-forge.err.log'
$PidFile = Join-Path $DataDir 'trading-forge.pid'

if (-not (Test-Path $DataDir)) { New-Item -ItemType Directory -Force -Path $DataDir | Out-Null }

if (-not (Test-Path $ServerJs)) {
  Write-Host '[TradingForge] dist/server.js belum ada, menjalankan build TypeScript...' -ForegroundColor Yellow
  Push-Location (Join-Path $Root 'apps\api')
  npm run build
  Pop-Location
}

# Cek apakah sudah berjalan sehat di port 8000
try {
  $h = Invoke-RestMethod -Uri 'http://127.0.0.1:8000/api/v1/health' -TimeoutSec 2
  if ($h.success) {
    Write-Host "[TradingForge] Sudah berjalan sehat (v$($h.version), $($h.accounts) akun) di http://127.0.0.1:8000" -ForegroundColor Green
    exit 0
  }
} catch {}

$env:PORT = if ($env:PORT) { $env:PORT } else { '8000' }
$env:HOST = '0.0.0.0'
$env:DB_PATH = Join-Path $DataDir 'trading-forge.sqlite'

$proc = Start-Process -FilePath 'node' `
  -ArgumentList "`"$ServerJs`"" `
  -WorkingDirectory $Root `
  -WindowStyle Hidden `
  -RedirectStandardOutput $LogFile `
  -RedirectStandardError $ErrFile `
  -PassThru

Set-Content -Path $PidFile -Value $proc.Id
Start-Sleep -Seconds 2

try {
  $h2 = Invoke-RestMethod -Uri "http://127.0.0.1:$($env:PORT)/api/v1/health" -TimeoutSec 5
  Write-Host "[TradingForge] AKTIF (PID $($proc.Id)) -> http://127.0.0.1:$($env:PORT) | SQLite: $($h2.sqliteMode) | Akun: $($h2.accounts)" -ForegroundColor Green
} catch {
  Write-Warning "[TradingForge] Server dimulai (PID $($proc.Id)), cek log di $ErrFile jika belum merespons."
}
