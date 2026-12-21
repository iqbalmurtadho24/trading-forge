# TradingForge v4 — Daftarkan Windows Scheduled Task Auto-Start (Tanpa Browser & Tanpa Laragon)
$ErrorActionPreference = 'Stop'
$TaskName = 'TradingForgeV4Standalone'
$StartScript = Resolve-Path (Join-Path $PSScriptRoot 'start.ps1')

$Action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$StartScript`""
$Trigger = New-ScheduledTaskTrigger -AtLogOn
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable

Register-ScheduledTask -TaskName $TaskName -Action $Action -Trigger $Trigger -Settings $Settings -Description 'TradingForge v4 Standalone Node.js + SQLite WAL (Multi-Account MT4/MT5, Laragon-Independent)' -Force | Out-Null
Write-Host "[OK] Scheduled Task '$TaskName' terdaftar! TradingForge v4 akan otomatis aktif saat Windows menyala tanpa perlu membuka browser atau Laragon." -ForegroundColor Green
Write-Host "Menjalankan layanan sekarang..." -ForegroundColor Cyan
& $StartScript
