<div align="center">

# ⚡ TRADINGFORGE v4 — ForgeSNR Matrix Protocol™

### Terminal Eksekusi Multi-Akun MT4 & MT5, Visual Backtest H1 Zero Look-Ahead, Smart Recovery & Notifikasi WA/Telegram Real-Time untuk XAUUSD

[![Node.js](https://img.shields.io/badge/Node.js-22.13%2B%20%2F%2024%20LTS-10b981?style=for-the-badge&logo=node.js&logoColor=white)](https://nodejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-Fastify%20v5-3178c6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![SQLite WAL](https://img.shields.io/badge/Database-SQLite%20WAL%20Standalone-f59e0b?style=for-the-badge&logo=sqlite&logoColor=white)](https://www.sqlite.org)
[![MetaTrader](https://img.shields.io/badge/MetaTrader-MT4%20%26%20MT5%20Multi--Account-0ea5e9?style=for-the-badge)](#koneksi-ea-mt4--mt5)
[![Zero Laragon](https://img.shields.io/badge/100%25%20Independen-Tanpa%20Laragon%20%2F%20PHP%20%2F%20MySQL-8b5cf6?style=for-the-badge)](#instalasi-1-baris-di-windows-tanpa-laragon)

**Satu Aplikasi. Multi-Akun MT4 & MT5. 100% Independen Tanpa Laragon. Siap Jalan 24/7 di Komputer Windows maupun VPS Linux.**

</div>

---

## 🚀 Kenapa TradingForge v4?

Kebanyakan bot/dashboard trading gagal di akun real karena **backtest penuh look-ahead bias**, **settingan yang mudah diutak-atik secara emosional**, **duplikat sinyal di arah yang sama**, atau **tergantung pada XAMPP/Laragon & browser yang harus selalu terbuka**.

**TradingForge v4** dirancang dari nol sebagai **terminal eksekusi & analitik XAUUSD H1 yang mandiri, terukur, dan disiplin**:

- 🔒 **SOP Paten `S6-PRO` (`ForgeSNR Matrix Protocol™` — High-Pips & Loss-Minimized Multi-Layer Engine • 100% Live = Backtest = Smart Recovery)**: Semua parameter inti terkunci permanen & dieksekusi dengan rumus identik *bit-for-bit* pada **Visual Backtest H1**, **Smart Recovery**, maupun **Live Auto-Entry MT4/MT5** (*Zero Look-Ahead `C+1`*, hanya mengevaluasi candle H1 yang baru tutup):
  - **Layer 1A — Sniper Utama (`SNR 700 Bar` H1):** Deteksi otomatis **Support & Resistance (Ekor & Body)** + **Triple EMA Alignment & Slope** (*EMA 20/50/200 + Slope EMA200 24H & EMA50 12H*) + **Daily Macro Confluence `EMA 480`** + **RSI(14) Searah** (*BUY 55–78 / SELL 22–45*) + **Candle Searah Strong Close ≥ 65%** + Pin Bar/Engulfing/RBS-SBR (TP Cap `1.00 ADR`).
  - **Layer 1B — Impulsive Macro Pullback (`EMA 20`):** Menangkap akselerasi tren makro penuh (*EMA 20/50/200+Slope + Daily EMA 480*) saat *retest* `EMA 20` dengan *candle* impulsif **Range ≥ 0,35 ADR** & **Body ≥ 40%**, Strong Close ≥ 65%, RSI `55–75 / 25–45` (TP Cap `0.75 ADR`).
  - **Layer 2 — Mayor Flip Institutional (`SNR 1.500 Bar`):** Khusus level **Flip RBS/SBR** di SNR Mayor `1.500 Bar` + Strong Close ≥ 65% + **Wajib Searah `EMA 200` & `EMA 50`** + RSI `50–80 / 20–50` (TP Cap `0.65 ADR`).
  - **Layer 3 — Smart Monthly Continuity (`100% Bulan Terisi`):** Tidur total bila bulan berjalan sudah ada transaksi dari L1/L2; baru aktif otomatis mulai **tanggal ≥ 10** jika bulan UTC berjalan masih 0 transaksi (`SNR 700/350` searah `EMA 50`, fallback `EMA 20/50` tgl ≥ 16, TP Cap `0.70 ADR`).
  - **Pemangkas Loss & Risk Management Paten:** Plafon **SL Maksimal `$30.00` (`300 pips`)**, **TP Dinamis hingga `$50.00` (`500 pips`, R:R `1:1.00–1:3.00`)**, **Circuit-Breaker Global: 2 SL Beruntun → Jeda 24 Jam**, Expired Pending 24 Jam, Skip Hari Jumat (UTC), Jeda News Overlap (`12:00–15:59 UTC` / `19:00–22:59 WIB`), Cooldown SL 48 Jam per level SNR, **Strict Fixed TP/SL** tanpa BE/trailing saat *running*, serta **Lot Baku Margin Used Flat 2%** (`No Martingale`, seragam L1–L3 di Live, Backtest & Smart Recovery).
- 🎬 **Visual Backtest Interaktif `1x – 100x` (Zero Look-Ahead Bias)**:
  - Putar ulang hingga **130.986+ candle H1 (`2004–2026` / 23 tahun penuh)** langsung di chart TradingView Lightweight Charts dengan tombol **`-` / `+`** + slider kecepatan `1x–100x`, pilih candle awal langsung dengan klik di chart, lengkap dengan **Tabel Jurnal Preview + Rekapan Matriks Pips Kalender (Tahun × Jan–Des)** berdampingan secara real-time.
  - **Anti-Duplikat Cerdas vs Jurnal:** transaksi yang sudah tersimpan di Jurnal otomatis ditandai `✓ DI JURNAL`, dan tombol **Simpan** otomatis nonaktif jika tidak ada data baru.
- 🗂️ **Dual Chart Architecture — Chart Broker vs Database Chart Internal (Auto-Update Otomatis)**:
  - **Chart Broker (`broker_charts`):** terisolasi penuh per akun MT4/MT5, mengikuti feed harga, spread, dan candle H1 asli masing-masing broker secara real-time. Jika akun MT4/MT5 dihapus, seluruh data `broker_charts` milik akun tersebut **otomatis terhapus bersih** (dan kembali terisi otomatis bila akun broker dikoneksikan ulang).
  - **Database Chart Internal (`internal_charts` — tab `DB Internal Chart` di paling kiri):** penyimpanan data historis multi-pair mandiri (**130.986+ bar H1 XAUUSD 2004–2026** + sync **`dukascopy-node`** / Yahoo Finance / upload CSV-JSON) yang **terhubung ke feed harga spot realtime** (*Gold-API Spot Live* / *Yahoo Live* / *Broker Mirror*). Meski **0 akun MT4/MT5 terkoneksi**, chart tetap bergerak live, mengeksekusi simulasi order virtual (`PENDING → RUNNING → TP/SL`), dan **aktif mengirim sinyal otomatis SOP Paten `S6-PRO` ke WhatsApp & Telegram**.
  - **Auto-Append / Bertambah Sendiri di Kedua Chart:** baik **Chart Broker** maupun **Database Chart Internal** otomatis bertambah & memperbarui bar H1 terbaru secara kontinu — dari live tick/bar EA MT4/MT5 secara real-time maupun melalui **Worker Cron otomatis tiap jam** (Dukascopy / Yahoo Finance) untuk Database Chart Internal bahkan saat broker sedang offline.
- 🛟 **Smart Recovery Auto-Transition**:
  - Memisahkan otomatis posisi **PENOLONG TF** vs posisi **LUAR TF (manual/EA lain)**, menyedot posisi floating ke chart, lalu otomatis kembali ke **MODE NORMAL** begitu seluruh posisi luar tertutup (`0` tersisa).
- 🖥️ **Multi-Akun MT4 & MT5 + Global Kill-Switch**:
  - Kelola banyak akun MT4 & MT5 sekaligus lewat **NavTab Akun**, kontrol **Eksekusi ON/OFF** per akun, **Pause Semua (Kill-Switch)**, dan **100% kompatibel dengan EA lama** melalui adapter `/api.php`.
- 📊 **Jurnal Transaksi, Dashboard Statistik & Copy Gambar Penuh (Desktop & HP)**:
  - Filter `<select>` instan (**Periode, Tipe, Level SNR, Hasil**) + kolom **Lot** + kurva performa bertanggal (Pips & Saldo USD) + 12 KPI, Max Drawdown %, Consecutive Win/Loss Breakdown, Yearly Summary, Monthly Summary, hingga **Matriks Kinerja Bulanan per Tahun (`Jan–Des + YTD`)** lengkap dengan tombol **Copy Gambar** (menghasilkan PNG resolusi penuh 2x tanpa terpotong di Komputer maupun HP, siap paste langsung ke WhatsApp/Telegram).
- 📲 **Notifikasi WhatsApp (Fonnte) & Telegram Khusus Per Akun (Hanya 6 Event Order)**:
  - Terisolasi per akun MetaTrader dan **hanya mengirim 6 status order baku** (*Pending Order, Aktif/Running, Kena TP, Kena SL, Expired, Cancel Manual*) — nol spam error/offline!

---

## 📲 Contoh Format Notifikasi WhatsApp & Telegram

Format dirancang ringkas, rapi, menggunakan **titik desimal tepat 2 angka** pada harga, lengkap dengan **Broker, Server (Real/Demo), Equity terupdate, R:R, % Risiko, serta proyeksi Untung/Rugi**:

```text
*TRADINGFORGE*
Selasa, 22 Des 2026 • 01:13 WIB
━━━━━━━━━━━━━━━━━━━━
Status : *⏳ PENDING ORDER*
Pair   : *XAUUSD*
Order  : *BUY LIMIT*

Entry  : *3602.98*
SL     : 3587.98 (-150p)
TP     : 3632.98 (+300p)
Exp    : 24 Jam (Rabu, 23 Des 2026 • 01:13 WIB)

Lot    : *2.00 Lot*
R:R    : *1:2.00*
Risiko : 2.00%
Untung : *+$6,000.00*
Rugi   : -$3,000.00
━━━━━━━━━━━━━━━━━━━━
Equity : *$100,000.00*
Broker : MetaQuotes Ltd.
Server : MetaQuotes-Demo
Akun   : MT5 #5060669256
```

---

## 🗂️ Sistem Dual Chart: Chart Broker vs Database Chart Internal

TradingForge v4 memisahkan penyimpanan data grafik menjadi **2 lapisan independen** yang keduanya **otomatis bertambah dan diperbarui sendiri**:

| Aspek | 📈 Chart Broker (`broker_charts`) | 🗄️ Database Chart Internal (`internal_charts`) |
| :--- | :--- | :--- |
| **Lokasi di UI** | Tab akun masing-masing (`MT4` / `MT5`) | Tab **`DB Internal Chart`** & menu **Database Chart** |
| **Sumber Data** | Feed candle H1 & tick live asli dari EA MT4/MT5 atau Bridge | Dataset historis internet (**Dukascopy `dukascopy-node`**, Yahoo Finance, & upload CSV/JSON/JSONL) + mirror bar live terbaru |
| **Rentang Default** | Seluruh candle H1 yang disinkronkan dari broker | **Semua `130.986+` Bar H1 XAUUSD (`11 Jun 2004 → sekarang`)** + bisa pilih rentang cepat (`35K` / `15K` / `5K` / `3K`) |
| **Auto-Update / Bertambah Sendiri** | **Real-time setiap detik & setiap tutup candle H1** otomatis dari heartbeat/sync EA MT4/MT5 | **Otomatis bertambah sendiri** lewat 2 jalur: (1) auto-append bar H1 terbaru dari live feed broker aktif, dan (2) **Cron otomatis setiap jam (`:02`)** dari Dukascopy/Yahoo Finance meski tidak ada broker terkoneksi |
| **Jika Akun MT4/MT5 Dihapus** | **Dibersihkan 100% total** untuk akun yang dihapus (akan terisi baru lagi saat koneksi ulang) | **Tetap aman & utuh** — tidak terpengaruh penghapusan akun broker |
| **Kegunaan Utama** | Eksekusi live akun real/demo, Smart Recovery, & akurasi spread broker | Visual Backtest jangka panjang (22+ tahun), riset multi-pair, & simulasi Open Posisi tanpa perlu akun MT4/MT5 |

---

## 🏗️ Arsitektur Sistem (100% Standalone)

```mermaid
flowchart LR
    MT4["MetaTrader 4 (.mq4)"] <-->|"HTTP /api.php (Flat JSON)"| API
    MT5["MetaTrader 5 (.mq5 / Bridge H1)"] <-->|"HTTP /api.php & /api/v1/ea/*"| API
    NET["Internet Feed\n(Dukascopy / Yahoo H1)"] -->|"Auto-Sync Tiap Jam"| CRON
    subgraph Core["TradingForge v4 Standalone (Port 8000 — Tanpa Laragon)"]
        API["Node.js 24 + Fastify + TypeScript"]
        DB[("SQLite WAL\nbroker_charts + internal_charts")]
        CRON["Worker Cron\n(Auto-Expire 24J & Auto-Update Chart H1)"]
        SPA["SPA Frontend\n(Chart Broker, DB Internal Chart, Backtest 100x)"]
        API <--> DB
        CRON <--> DB
        API <--> SPA
    end
    API -->|"Hanya 6 Event Order"| WA["WhatsApp (Fonnte)"]
    API -->|"Hanya 6 Event Order"| TG["Telegram Bot"]
```

---

## 💻 Instalasi 1 Baris di Windows (Tanpa Laragon)

Cukup jalankan **1 perintah** — tidak perlu Laragon, tidak perlu XAMPP, tidak perlu Apache/PHP/MySQL, dan bahkan tetap jalan meski Git belum terpasang.

### Opsi A — Menggunakan PowerShell (Direkomendasikan)
Buka **PowerShell** (tidak wajib Run as Administrator), lalu tempel & tekan Enter:

```powershell
irm https://raw.githubusercontent.com/iqbalmurtadho24/trading-forge/main/scripts/deploy/bootstrap.ps1 | iex
```

### Opsi B — Menggunakan Command Prompt (CMD)
Buka **CMD**, lalu tempel & tekan Enter:

```cmd
powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://raw.githubusercontent.com/iqbalmurtadho24/trading-forge/main/scripts/deploy/bootstrap.ps1 | iex"
```

### ✨ Apa Saja yang Otomatis Dikerjakan oleh Installer?
1. Mengecek **Node.js `v22.13+` / `v24 LTS`** (otomatis menginstal via `winget` jika belum tersedia).
2. Mengunduh aplikasi ke **`%LOCALAPPDATA%\TradingForge`** *(100% di luar Laragon; bisa dikustomisasi via `$env:TF_DIR`)*.
3. Menginstal paket & membangun backend TypeScript + database **SQLite WAL** (`data/trading-forge.sqlite`).
4. Membuat **Shortcut Desktop (`TradingForge v4`)** & **Start Menu (`TradingForge v4`)** yang berjalan senyap tanpa jendela terminal hitam — begitu diklik ganda, otomatis memastikan server aktif lalu **langsung membuka browser ke `http://127.0.0.1:8000`**.
5. Mendaftarkan **Windows Auto-Start (`TradingForge-v4-AutoStart`)** agar aplikasi tetap hidup otomatis 24/7 setiap Windows menyala, tanpa harus membuka browser.

> **Kustomisasi Folder atau Port (Opsional):**
> ```powershell
> $env:TF_DIR = "C:\TradingForge"; $env:TF_PORT = "8000"
> irm https://raw.githubusercontent.com/iqbalmurtadho24/trading-forge/main/scripts/deploy/bootstrap.ps1 | iex
> ```

---

## 🌐 Instalasi 1 Baris di VPS Linux via SSH

Cocok untuk **VPS Ubuntu 22.04 / 24.04 & Debian 12** (Hostinger KVM, DigitalOcean, Vultr, Biznet Gio, AWS Lightsail, dll.). Script otomatis memakai **Docker Compose** jika tersedia, atau **Node.js 24 + Systemd** jika Docker belum terpasang — **pasti berhasil**.

### 1. Login ke VPS via SSH
```bash
ssh root@IP_VPS_ANDA
```

### 2. Jalankan Instalasi 1 Baris

**A. Akses langsung via IP & Port (`http://IP_VPS:8000`):**
```bash
curl -fsSL https://raw.githubusercontent.com/iqbalmurtadho24/trading-forge/main/scripts/deploy/install.sh | sudo bash
```

**B. Langsung dengan Domain & SSL HTTPS Gratis (`https://trading.domainanda.com`):**
*(Pastikan DNS `A Record` domain sudah diarahkan ke IP VPS terlebih dahulu)*
```bash
curl -fsSL https://raw.githubusercontent.com/iqbalmurtadho24/trading-forge/main/scripts/deploy/install.sh | sudo DOMAIN=trading.domainanda.com EMAIL=admin@domainanda.com bash
```

### 3. Verifikasi Layanan VPS 24/7
```bash
# Cek status health API
curl -s http://127.0.0.1:8000/api/v1/health

# Jika berjalan via Systemd:
sudo systemctl status trading-forge --no-pager
sudo journalctl -u trading-forge -f

# Jika berjalan via Docker Compose:
cd /opt/trading-forge && docker compose ps && docker compose logs -f
```

---

## 🤖 Panduan Deploy Otomatis ke VPS via MCP (Hostinger MCP / AI Agent)

Jika Anda menggunakan **Antigravity / Claude / Cursor** yang sudah terhubung dengan **MCP Hostinger VPS** (`hostinger-vps`) atau **MCP SSH**:

### Langkah Cepat Deploy via MCP:
1. Pastikan VPS sudah aktif di panel Hostinger (catat `virtualMachineId` dan IP publik VPS; jika memakai domain, arahkan DNS A Record ke IP VPS via `hostinger-dns`).
2. Kirimkan **Prompt Siap Pakai** berikut ke AI Agent Anda:

```text
Tolong deploy aplikasi TradingForge v4 dari GitHub https://github.com/iqbalmurtadho24/trading-forge ke VPS Linux saya (IP: <ISI_IP_VPS> / Domain: <ISI_DOMAIN_ATAU_KOSONGKAN>):
1. Jika pakai domain, cek/tambahkan DNS A Record ke IP VPS lewat MCP hostinger-dns.
2. Pastikan port 80, 443, dan 8000 terbuka di firewall VPS (MCP hostinger-vps / UFW).
3. Jalankan installer 1 baris di VPS via SSH:
   curl -fsSL https://raw.githubusercontent.com/iqbalmurtadho24/trading-forge/main/scripts/deploy/install.sh | sudo DOMAIN=<DOMAIN_ANDA> EMAIL=<EMAIL_ANDA> bash
4. Verifikasi http://127.0.0.1:8000/api/v1/health (dan https://<DOMAIN_ANDA>/api/v1/health) mengembalikan {"success":true}.
5. Laporkan URL Dashboard, URL Endpoint EA (/api.php), dan status service (systemd/docker).
```

### Deploy via Docker Compose di Panel Hostinger MCP (`vps_docker_create`)
Jika Anda ingin deploy langsung melalui **Docker Manager Hostinger MCP** tanpa SSH (otomatis terhubung ke Traefik SSL tanpa mengganggu aplikasi VPS lain):
- **Project Name:** `trading-forge`
- **Image:** `node:24-alpine` (otomatis *clone/pull* repo `https://github.com/iqbalmurtadho24/trading-forge.git` ke `/app/src`, `npm install --include=dev`, `npm run build`, dan menjalankan server standalone di port `8000`)
- **Volume Persisten:** `trading_forge_data:/data` (`DB_PATH=/data/trading-forge.sqlite` aman meski container di-rebuild/restart)
- **Routing SSL Otomatis (Traefik):** `https://trading-forge.srv1125423.hstgr.cloud` pada network `root_default` (`mytlschallenge`)

---

## 🔌 Koneksi EA MT4 & MT5

1. Buka Dashboard TradingForge (`http://127.0.0.1:8000` atau `https://domain-vps-anda.com`).
2. Login default: **`admintf`** / **`admin123`** *(segera ubah sandi di **Koneksi & Akun → Profil & Sandi**)*.
3. Masuk ke **Koneksi & Akun → API Key & EA MT4/MT5**:
   - Salin **Endpoint URL** (`http://127.0.0.1:8000/api.php` atau `https://domainanda.com/api.php`).
   - Salin **API Key Akun**.
   - Klik **Unduh EA MT5 (`.mq5`)** atau **Unduh EA MT4 (`.mq4`)** (tersedia juga di folder [`ea/`](ea/)).
4. Di MetaTrader 4 / MetaTrader 5:
   - Buka **Tools → Options → Expert Advisors** → centang **Allow WebRequest for listed URL** → tambahkan `http://127.0.0.1:8000` (atau `https://domainanda.com`).
   - Pasang EA pada chart **`XAUUSD` Timeframe `H1`**, masukkan `ApiUrl` & `ApiKey`, aktifkan **Algo Trading**.
5. *(Opsional Windows Lokal)* Sinkronisasi 3.000 candle H1 + live tick 1 detik dari MT5 Desktop via Python Bridge:
   ```powershell
   pip install MetaTrader5
   python scripts/mt5_live_bridge.py
   ```

---

## 🔔 Pengaturan Notifikasi WA (Fonnte) & Telegram Per Akun

1. Pilih akun MetaTrader yang ingin diatur pada **NavTab Akun** di bagian atas dashboard.
2. Buka **Koneksi & Akun → Routing WA & Telegram**.
3. Klik **+ Tambah Channel WA/TG**:
   - **WhatsApp (Fonnte):** masukkan Nomor WA / ID Grup tujuan (`628xxxx`) dan **Token API Fonnte**.
   - **Telegram:** masukkan `Chat ID` / `Group ID` (`-100xxxx`) dan **Bot Token** dari `@BotFather`.
4. Centang event yang ingin dikirim khusus untuk akun tersebut (hanya **6 event order**: *Pending Order, Aktif/Running, Kena TP, Kena SL, Expired, Cancel Manual*).
5. Pilih status pada dropdown di kanan atas untuk melihat **Preview Pesan WA Live**, lalu klik **Tes Kirim WA/TG**.

---

## 🛠️ Perintah Operasional, Update & Backup

### Update ke Versi Terbaru (Tanpa Menghapus Data Jurnal/Akun)
- **Windows:** Jalankan ulang perintah `irm ... | iex` — folder `data/` otomatis aman dan tidak tertimpa.
- **VPS Linux:**
  ```bash
  cd /opt/trading-forge && git pull origin main && sudo bash scripts/deploy/install.sh
  ```

### Backup Database SQLite
Seluruh data (multi-akun, API key, candle H1, jurnal transaksi, sinyal, routing notifikasi) tersimpan dalam 1 file persisten:
- **Windows:** `%LOCALAPPDATA%\TradingForge\data\trading-forge.sqlite`
- **VPS Linux:** `/opt/trading-forge/data/trading-forge.sqlite`

### Pengembangan & Pengujian Lokal
```bash
npm run build   # Compile TypeScript backend (apps/api)
npm run test    # Jalankan seluruh automated test suite (Vitest)
npm run start   # Jalankan server standalone di http://127.0.0.1:8000
```

### Uninstall di Windows
```powershell
Unregister-ScheduledTask -TaskName 'TradingForge-v4-AutoStart' -Confirm:$false -ErrorAction SilentlyContinue
Remove-Item "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Startup\TradingForge-v4-AutoStart.vbs" -Force -ErrorAction SilentlyContinue
Remove-Item "$env:USERPROFILE\Desktop\TradingForge v4.lnk" -Force -ErrorAction SilentlyContinue
Remove-Item "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\TradingForge" -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item "$env:LOCALAPPDATA\TradingForge" -Recurse -Force -ErrorAction SilentlyContinue
```

---

<div align="center">

Dibangun untuk disiplin eksekusi XAUUSD H1 oleh **Muhammad Iqbal Murtadho**  
*TradingForge v4 — ForgeSNR Matrix Protocol™*

</div>
