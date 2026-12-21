# TradingForge v4 — Smart Launcher (Dipanggil oleh Shortcut Desktop & Start Menu)
# 1) Memastikan server standalone hidup di port 8000 (tanpa Laragon / tanpa jendela terminal)
# 2) Membuka dashboard langsung di browser default: http://127.0.0.1:8000
param(
  [string]$AppDir = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path,
  [int]$Port = 8000
)

$ErrorActionPreference = 'SilentlyContinue'
$url = "http://127.0.0.1:$Port"
$healthUrl = "$url/api/v1/health"

function Test-TfHealth {
  try {
    $resp = Invoke-RestMethod -Uri $healthUrl -TimeoutSec 2
    return ($resp -and $resp.success -eq $true)
  } catch {
    return $false
  }
}

if (-not (Test-TfHealth)) {
  $nodeExe = (Get-Command node -ErrorAction SilentlyContinue).Source
  $entryJs = Join-Path $AppDir 'apps\api\dist\server.js'
  $dataDir = Join-Path $AppDir 'data'
  if (-not (Test-Path $dataDir)) { New-Item -ItemType Directory -Path $dataDir -Force | Out-Null }

  if ($nodeExe -and (Test-Path $entryJs)) {
    $env:PORT = "$Port"
    $env:HOST = '0.0.0.0'
    $env:DB_PATH = Join-Path $dataDir 'trading-forge.sqlite'
    $env:NODE_ENV = 'production'
    Start-Process -FilePath $nodeExe -ArgumentList "`"$entryJs`"" -WorkingDirectory $AppDir -WindowStyle Hidden
    for ($i = 0; $i -lt 25; $i++) {
      Start-Sleep -Milliseconds 300
      if (Test-TfHealth) { break }
    }
  }
}

# Pastikan MT5 H1 Live Bridge ikut aktif di latar belakang jika Python & script tersedia
$pyExe = (Get-Command python -ErrorAction SilentlyContinue).Source
$bridgePy = Join-Path $AppDir 'scripts\mt5_live_bridge.py'
if ($pyExe -and (Test-Path $bridgePy)) {
  $bridgeRunning = Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'python.exe' -and $_.CommandLine -match 'trading-forge\\scripts\\mt5_live_bridge\.py' }
  if (-not $bridgeRunning) {
    Start-Process -FilePath $pyExe -ArgumentList "`"$bridgePy`"" -WorkingDirectory $AppDir -WindowStyle Hidden
  }
}

Start-Process $url
