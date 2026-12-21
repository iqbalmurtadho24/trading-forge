# ==============================================================================
# TradingForge v4 — One-Line Windows Standalone Installer (100% Tanpa Laragon)
# PowerShell:
#   irm https://raw.githubusercontent.com/iqbalmurtadho24/trading-forge/main/scripts/deploy/bootstrap.ps1 | iex
# Command Prompt (CMD):
#   powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://raw.githubusercontent.com/iqbalmurtadho24/trading-forge/main/scripts/deploy/bootstrap.ps1 | iex"
#
# Kustomisasi opsional via env var sebelum menjalankan irm | iex:
#   $env:TF_REPO   = 'iqbalmurtadho24/trading-forge'
#   $env:TF_BRANCH = 'main'
#   $env:TF_DIR    = "$env:LOCALAPPDATA\TradingForge"
#   $env:TF_PORT   = '8000'
# ==============================================================================

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$Repo       = if ($env:TF_REPO)   { $env:TF_REPO }   else { 'iqbalmurtadho24/trading-forge' }
$Branch     = if ($env:TF_BRANCH) { $env:TF_BRANCH } else { 'main' }
$InstallDir = if ($env:TF_DIR)    { $env:TF_DIR }    else { Join-Path $env:LOCALAPPDATA 'TradingForge' }
$Port       = if ($env:TF_PORT)   { [int]$env:TF_PORT } else { 8000 }

Write-Host ""
Write-Host "================================================================" -ForegroundColor Yellow
Write-Host "   TRADINGFORGE v4 — Multi-Account MT4 & MT5 Standalone Setup" -ForegroundColor Cyan
Write-Host "   100% Independen Tanpa Laragon | Auto-Start + Shortcut Desktop" -ForegroundColor Gray
Write-Host "================================================================" -ForegroundColor Yellow
Write-Host "  Repo       : https://github.com/$Repo ($Branch)"
Write-Host "  InstallDir : $InstallDir"
Write-Host "  Port       : $Port (http://127.0.0.1:$Port)"
Write-Host ""

# 1. Pastikan Node.js >= 22.13 tersedia (dibutuhkan untuk built-in node:sqlite WAL)
function Get-NodeMajorMinor {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if (-not $cmd) { return $null }
  $v = (& node -v).Trim().TrimStart('v')
  $parts = $v.Split('.')
  return [PSCustomObject]@{ Full = $v; Major = [int]$parts[0]; Minor = [int]$parts[1] }
}

$nodeInfo = Get-NodeMajorMinor
if (-not $nodeInfo -or $nodeInfo.Major -lt 22 -or ($nodeInfo.Major -eq 22 -and $nodeInfo.Minor -lt 13)) {
  Write-Host "[1/6] Node.js >= 22.13 belum ditemukan. Mencoba instalasi otomatis Node.js LTS via winget..." -ForegroundColor Yellow
  if (Get-Command winget -ErrorAction SilentlyContinue) {
    winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements
    $env:Path = [System.Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [System.Environment]::GetEnvironmentVariable("Path", "User")
    $nodeInfo = Get-NodeMajorMinor
  }
  if (-not $nodeInfo -or $nodeInfo.Major -lt 22) {
    throw "Node.js v22.13+ / v24 LTS wajib terpasang. Unduh di https://nodejs.org lalu jalankan ulang perintah ini."
  }
}
Write-Host "[1/6] Node.js v$($nodeInfo.Full) siap." -ForegroundColor Green

# 2. Unduh / perbarui source code dari GitHub (Git atau fallback ZIP otomatis)
Write-Host "[2/6] Mengunduh TradingForge v4 ke $InstallDir ..." -ForegroundColor Cyan
$hasGit = [bool](Get-Command git -ErrorAction SilentlyContinue)
$repoUrl = "https://github.com/$Repo.git"
$zipUrl  = "https://github.com/$Repo/archive/refs/heads/$Branch.zip"

if ($hasGit -and (Test-Path (Join-Path $InstallDir '.git'))) {
  Push-Location $InstallDir
  git fetch origin $Branch
  git pull --ff-only origin $Branch
  Pop-Location
} elseif ($hasGit -and -not (Test-Path $InstallDir)) {
  git clone --depth 1 --branch $Branch $repoUrl $InstallDir
} else {
  # Fallback ZIP: berhasil meskipun komputer belum terpasang Git!
  $tmpZip = Join-Path $env:TEMP "trading-forge-$Branch.zip"
  $tmpExt = Join-Path $env:TEMP "trading-forge-extract-$(Get-Random)"
  Invoke-WebRequest -Uri $zipUrl -OutFile $tmpZip -UseBasicParsing
  Expand-Archive -Path $tmpZip -DestinationPath $tmpExt -Force
  $inner = Get-ChildItem -Path $tmpExt -Directory | Select-Object -First 1
  if (-not (Test-Path $InstallDir)) { New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null }
  # Salin file aplikasi tanpa menimpa database SQLite yang sudah ada di folder data/
  Get-ChildItem -Path $inner.FullName -Force | Where-Object { $_.Name -ne 'data' } | ForEach-Object {
    Copy-Item -Path $_.FullName -Destination $InstallDir -Recurse -Force
  }
  Remove-Item $tmpZip, $tmpExt -Recurse -Force -ErrorAction SilentlyContinue
}

# 3. Install dependensi & compile TypeScript
Write-Host "[3/6] Menginstal paket & membangun backend TypeScript..." -ForegroundColor Cyan
$apiDir = Join-Path $InstallDir 'apps\api'
Push-Location $apiDir
npm install --no-audit --no-fund
npm run build
Pop-Location

$dataDir = Join-Path $InstallDir 'data'
if (-not (Test-Path $dataDir)) { New-Item -ItemType Directory -Path $dataDir -Force | Out-Null }
if (-not (Test-Path (Join-Path $InstallDir '.env')) -and (Test-Path (Join-Path $InstallDir '.env.example'))) {
  Copy-Item (Join-Path $InstallDir '.env.example') (Join-Path $InstallDir '.env')
}

# 4. Buat launcher senyap (tanpa jendela hitam) + Shortcut Desktop & Start Menu
Write-Host "[4/6] Membuat Shortcut Desktop & Start Menu..." -ForegroundColor Cyan
$winScriptDir = Join-Path $InstallDir 'scripts\windows'
if (-not (Test-Path $winScriptDir)) { New-Item -ItemType Directory -Path $winScriptDir -Force | Out-Null }

$openPs1 = Join-Path $winScriptDir 'open-app.ps1'
if (-not (Test-Path $openPs1)) {
  @"
param([string]`$AppDir = '$InstallDir', [int]`$Port = $Port)
`$ErrorActionPreference = 'SilentlyContinue'
`$url = "http://127.0.0.1:`$Port"
try { `$ok = (Invoke-RestMethod -Uri "`$url/api/v1/health" -TimeoutSec 2).success } catch { `$ok = `$false }
if (-not `$ok) {
  `$env:PORT = "`$Port"; `$env:HOST = '0.0.0.0'; `$env:DB_PATH = Join-Path `$AppDir 'data\trading-forge.sqlite'
  Start-Process -FilePath (Get-Command node).Source -ArgumentList "`"`$(Join-Path `$AppDir 'apps\api\dist\server.js')`"" -WorkingDirectory `$AppDir -WindowStyle Hidden
  Start-Sleep -Seconds 2
}
Start-Process `$url
"@ | Set-Content -Path $openPs1 -Encoding UTF8
}

$vbsPath = Join-Path $winScriptDir 'launch-browser.vbs'
$vbsContent = "CreateObject(`"WScript.Shell`").Run `"powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"`"$openPs1`"`" -AppDir `"`"$InstallDir`"`" -Port $Port`", 0, False"
Set-Content -Path $vbsPath -Value $vbsContent -Encoding ASCII

$wshell = New-Object -ComObject WScript.Shell
$desktopDir   = [Environment]::GetFolderPath('Desktop')
$startMenuDir = Join-Path ([Environment]::GetFolderPath('Programs')) 'TradingForge'
if (-not (Test-Path $startMenuDir)) { New-Item -ItemType Directory -Path $startMenuDir -Force | Out-Null }

# Gunakan logo resmi aplikasi TradingForge (.ico) untuk Shortcut Desktop & Start Menu
$iconPath = Join-Path $InstallDir 'assets\tradingforge.ico'
if (-not (Test-Path $iconPath)) { $iconPath = Join-Path $InstallDir 'apps\web\favicon.ico' }
$iconLoc  = if (Test-Path $iconPath) { "$iconPath,0" } else { "$env:SystemRoot\System32\shell32.dll,13" }

foreach ($lnkPath in @(
  (Join-Path $desktopDir 'TradingForge v4.lnk'),
  (Join-Path $startMenuDir 'TradingForge v4.lnk')
)) {
  $sc = $wshell.CreateShortcut($lnkPath)
  $sc.TargetPath = 'wscript.exe'
  $sc.Arguments = "`"$vbsPath`""
  $sc.WorkingDirectory = $InstallDir
  $sc.Description = "Buka Dashboard TradingForge v4 (http://127.0.0.1:$Port)"
  $sc.IconLocation = $iconLoc
  $sc.Save()
}

# 5. Daftarkan Auto-Start Ganda (Scheduled Task + Windows Startup Folder — 100% aktif otomatis saat PC dinyalakan!)
Write-Host "[5/6] Mendaftarkan Auto-Start 24/7 (Scheduled Task + Startup Folder)..." -ForegroundColor Cyan
$taskName = 'TradingForge-v4-AutoStart'
$nodeExe  = (Get-Command node).Source
$serverJs = Join-Path $InstallDir 'apps\api\dist\server.js'
$bgRunner = Join-Path $winScriptDir 'run-daemon.ps1'

@"
`$ErrorActionPreference = 'SilentlyContinue'
# Cegah duplikat jika server sudah hidup di port $Port
try {
  `$ok = (Invoke-RestMethod -Uri 'http://127.0.0.1:$Port/api/v1/health' -TimeoutSec 2).success
  if (`$ok) { exit 0 }
} catch {}
`$env:NODE_ENV = 'production'
`$env:PORT     = '$Port'
`$env:HOST     = '0.0.0.0'
`$env:DB_PATH  = '$(Join-Path $dataDir 'trading-forge.sqlite')'
Set-Location '$InstallDir'
& '$nodeExe' '$serverJs'
"@ | Set-Content -Path $bgRunner -Encoding UTF8

# 5A. Startup Folder VBS (bekerja 100% otomatis saat login Windows tanpa perlu hak Administrator!)
$startupDir = [Environment]::GetFolderPath('Startup')
$startupVbs = Join-Path $startupDir 'TradingForge-v4-AutoStart.vbs'
$startupVbsContent = "CreateObject(`"WScript.Shell`").Run `"powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"`"$bgRunner`"`"`", 0, False"
Set-Content -Path $startupVbs -Value $startupVbsContent -Encoding ASCII

# 5B. Windows Scheduled Task (opsional jika Run as Administrator — auto-restart otomatis)
try {
  $action   = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$bgRunner`"" -WorkingDirectory $InstallDir
  $trigger  = New-ScheduledTaskTrigger -AtLogOn
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Seconds 0) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
  Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Description 'TradingForge v4 Multi-Account MT4/MT5 Standalone Server' -Force -ErrorAction Stop | Out-Null
  Write-Host "  [OK] Auto-Start ganda aktif (Startup Folder + Scheduled Task)." -ForegroundColor Green
} catch {
  Write-Host "  [OK] Auto-Start aktif via Windows Startup Folder (tanpa perlu hak Administrator)." -ForegroundColor Green
}

# Segarkan cache ikon Desktop agar logo TradingForge langsung tampil
try { Start-Process 'ie4uinit.exe' -ArgumentList '-show' -WindowStyle Hidden -ErrorAction SilentlyContinue } catch {}

# 6. Jalankan server sekarang, cek health, dan buka browser otomatis!
Write-Host "[6/6] Menyalakan TradingForge v4 & memverifikasi healthcheck..." -ForegroundColor Cyan
$healthy = $false
try {
  $h = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/v1/health" -TimeoutSec 2
  if ($h.success) { $healthy = $true }
} catch {}

if (-not $healthy) {
  Start-Process -FilePath 'powershell.exe' -ArgumentList "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$bgRunner`"" -WorkingDirectory $InstallDir -WindowStyle Hidden
  for ($i = 0; $i -lt 30; $i++) {
    Start-Sleep -Milliseconds 400
    try {
      $h = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/v1/health" -TimeoutSec 2
      if ($h.success) { $healthy = $true; break }
    } catch {}
  }
}

Write-Host ""
if ($healthy) {
  Write-Host "================================================================" -ForegroundColor Green
  Write-Host "  INSTALASI TRADINGFORGE v4 BERHASIL!" -ForegroundColor Green
  Write-Host "================================================================" -ForegroundColor Green
  Write-Host "  Dashboard URL   : http://127.0.0.1:$Port" -ForegroundColor White
  Write-Host "  Folder Aplikasi : $InstallDir" -ForegroundColor White
  Write-Host "  Shortcut        : Desktop -> 'TradingForge v4' & Start Menu" -ForegroundColor White
  Write-Host "  Login Default   : admintf / admin123" -ForegroundColor Yellow
  Write-Host "  EA Endpoint     : http://127.0.0.1:$Port/api.php" -ForegroundColor Cyan
  Write-Host "================================================================" -ForegroundColor Green
  Start-Process "http://127.0.0.1:$Port"
} else {
  Write-Host "[!] Server belum merespons di port $Port. Jalankan manual: powershell -File `"$bgRunner`"" -ForegroundColor Red
}
