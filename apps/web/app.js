/* TradingForge v4 — Live Standalone SPA Client (Node.js + SQLite WAL) */
'use strict';

const S = {
  page: 'chart',
  accounts: [],
  internalAccount: null,
  chartDbPairs: [],
  chartBarLimit: 200000,
  activeAccountId: null,
  globalKillSwitch: false,
  patenRules: null,
  session: null,
  chartData: null,
  chartCache: {},
  trades: [],
  stats: null,
  execution: null,
  notifData: null,
  dbStats: null,
  chartBottomTab: 'live',
  koneksiSubTab: 'ea',
  journalChartMode: 'pips',
  journalSearch: '',
  journalFilterPeriod: '',
  journalFilterType: '',
  journalFilterSnr: '',
  journalFilterResult: '',
  journalShowRejected: true,
  statTableView: 'all',
  orderDir: 'BUY_LIMIT',
  // Visual Backtest (Chart & Posisi)
  btActive: false,
  btPlaying: false,
  btPickMode: false,
  btSpeedMult: 10,
  btStartIdx: 0,
  btIdx: 0,
  btTimer: null,
  btRafId: null,
  btSnrTracker: null,
  btOrders: [],
  btActiveOrders: [],
  btRecentSl: [],
  btConsecSl: 0,
  btGlobalCooldownUntil: 0,
  btRealizedPnl: 0,
  btSeq: 1,
  btDynamicSnr: [],
  btStartEquity: 10000,
  btInternalStartEquity: Number(localStorage.getItem('tf_internal_bt_equity') || 0) || 10000,
  btLeverage: 100,
  btExistingKeys: new Set(),
  btExistingActiveKeys: new Set(),
  // Smart Recovery
  recSyncedToChart: false,
  recBtActive: false,
  recBtPlaying: false,
  recBtSpeedMs: 120,
  recStartIdx: 0,
  recIdx: 0,
  recTimer: null,
  // Live Chart instances
  lwChart: null,
  lwCandleSeries: null,
  lwEmaSeries: null,
  lwPriceLines: [],
  lwSnrSeries: [],
  lwOrderSeries: [],
  lwDaySep: null,
  lastSnrSig: '',
  charts: {},
  notifs: [],
};

const PAGE_META = {
  chart: ['Chart & Posisi', 'Pure Broker Feed H1 • Visual Backtest CORE • Smart Recovery'],
  journal: ['Jurnal Transaksi', 'Riwayat Transaksi SQLite • Kurva Pips/USD • CSV, Manual & Reset'],
  statistik: ['Dashboard Statistik', 'Performa Rule Paten H1 • Matriks Pips Kalender • Streaks'],
  tfhub: ['Traders Family Hub', 'Ringkasan Sinyal Paten XAUUSD H1 & Salin Parameter'],
  sop: ['Aturan Baku (SOP)', 'ForgeSNR Matrix Protocol™ — Terkunci Paten (Read-Only)'],
  chartdb: ['Database Chart', 'Data History Pair H1 Internal (2004–2026) • Import CSV/JSON • Sync Internet'],
  koneksi: ['Koneksi & Akun', 'Multi-Akun MT4/MT5 • API Key & EA • Routing WA & Telegram'],
};

const MONTHS_ID = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

const EVENT_LABELS = {
  PENDING_ORDER: 'Pending Order',
  ORDER_ACTIVE: 'Aktif / Running',
  ORDER_TP: 'Kena TP',
  ORDER_SL: 'Kena SL',
  ORDER_EXPIRED: 'Expired',
  ORDER_CANCEL: 'Cancel Manual',
};

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

function fmtUsd(v, sign = false) {
  const n = Number(v || 0);
  const abs = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (sign) return `${n >= 0 ? '+' : '-'}$${abs}`;
  return `${n < 0 ? '-' : ''}$${abs}`;
}

function fmtPips(v, sign = true) {
  const n = Number(v || 0);
  const s = Math.abs(n).toLocaleString('en-US', { maximumFractionDigits: 1 });
  if (sign) return `${n >= 0 ? '+' : '-'}${s}p`;
  return `${s}p`;
}

function activeAcc() {
  if (S.activeAccountId === 'acc_internal_sim') return S.internalAccount || null;
  return S.accounts.find((a) => a.id === S.activeAccountId) || S.accounts[0] || S.internalAccount || null;
}

async function api(url, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  const init = {
    method: opts.method || 'GET',
    headers,
  };
  if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(opts.body);
  }
  const res = await fetch(url, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function toast(msg, isErr = false) {
  const el = document.getElementById('tf-toast');
  const txt = document.getElementById('tf-toast-msg');
  if (!el || !txt) return;
  txt.textContent = msg;
  el.classList.remove('hidden', 'border-rose-500/70', 'border-amber-500/60');
  el.classList.add(isErr ? 'border-rose-500/70' : 'border-amber-500/60');
  clearTimeout(window.__toastT);
  window.__toastT = setTimeout(() => el.classList.add('hidden'), 3400);
}

function pushNotif(title, desc, tone = 'amber') {
  S.notifs.unshift({ title, desc, tone, time: new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }) });
  if (S.notifs.length > 15) S.notifs.pop();
  renderNotifs();
}

function renderNotifs() {
  const list = document.getElementById('notif-list');
  const badges = document.querySelectorAll('[data-app-notif-badge]');
  badges.forEach((b) => {
    b.textContent = String(S.notifs.length);
    b.classList.toggle('hidden', S.notifs.length === 0);
  });
  if (!list) return;
  if (S.notifs.length === 0) {
    list.innerHTML = '<div class="p-4 text-center tf-text-muted">Belum ada aktivitas baru.</div>';
    return;
  }
  list.innerHTML = S.notifs
    .map(
      (n) => `<div class="p-3 ${n.tone === 'rose' ? 'bg-rose-500/5' : 'bg-amber-500/5'}">
        <div class="flex justify-between font-bold"><span>${esc(n.title)}</span><span class="text-[10px] tf-text-muted">${esc(n.time)}</span></div>
        <p class="tf-text-muted mt-0.5">${esc(n.desc)}</p>
      </div>`
    )
    .join('');
}

function destroyCharts() {
  Object.values(S.charts).forEach((c) => {
    try { c.destroy(); } catch {}
  });
  S.charts = {};
  if (S.lwChart) {
    try { S.lwChart.remove(); } catch {}
    S.lwChart = null;
    S.lwCandleSeries = null;
    S.lwPriceLines = [];
    S.lwSnrSeries = [];
    S.lwOrderSeries = [];
    S.lwDaySep = null;
    S.lastSnrSig = '';
  }
}

function stopAllTimers() {
  if (S.btTimer) { clearTimeout(S.btTimer); clearInterval(S.btTimer); S.btTimer = null; }
  if (S.btRafId) { cancelAnimationFrame(S.btRafId); S.btRafId = null; }
  if (S.recTimer) { clearInterval(S.recTimer); S.recTimer = null; }
  S.btPlaying = false;
  S.recBtPlaying = false;
}

/* ==================== SHELL & NAVIGATION ==================== */
window.toggleTheme = function () {
  const html = document.documentElement;
  const next = html.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
  html.setAttribute('data-theme', next);
  html.classList.toggle('dark', next === 'dark');
  localStorage.setItem('tf_theme', next);
  document.querySelectorAll('[data-theme-icon]').forEach((ic) => {
    ic.className = next === 'dark' ? 'bi bi-sun-fill text-amber-400 text-sm' : 'bi bi-moon-stars-fill text-sky-600 text-sm';
  });
  if (S.page === 'chart') renderCurrentPage();
};

window.toggleDesktopSidebar = function () {
  document.documentElement.classList.toggle('tf-sidebar-collapsed');
  const ic = document.getElementById('tf-sidebar-chevron');
  if (ic) {
    ic.className = document.documentElement.classList.contains('tf-sidebar-collapsed')
      ? 'bi bi-chevron-right text-xs'
      : 'bi bi-chevron-left text-xs';
  }
  setTimeout(() => { if (S.lwChart) S.lwChart.timeScale().fitContent(); }, 180);
};

window.toggleProfileDropdown = function () {
  document.getElementById('app-notif-popover')?.classList.add('hidden');
  document.getElementById('tf-profile-menu')?.classList.toggle('hidden');
};

window.toggleAppNotifications = function (e) {
  if (e) e.stopPropagation();
  document.getElementById('tf-profile-menu')?.classList.add('hidden');
  document.getElementById('app-notif-popover')?.classList.toggle('hidden');
};

window.closePopovers = function () {
  document.getElementById('tf-profile-menu')?.classList.add('hidden');
  document.getElementById('app-notif-popover')?.classList.add('hidden');
};

window.markNotifsRead = function () {
  S.notifs = [];
  renderNotifs();
  closePopovers();
};

window.openAppMobileDrawer = function (focusSearch) {
  const d = document.getElementById('app-mobile-drawer');
  if (!d) return;
  d.classList.remove('hidden');
  d.classList.add('flex');
  if (focusSearch) setTimeout(() => document.getElementById('app-drawer-search')?.focus(), 100);
};

window.closeAppMobileDrawer = function () {
  const d = document.getElementById('app-mobile-drawer');
  if (!d) return;
  d.classList.add('hidden');
  d.classList.remove('flex');
};

window.filterDrawerMenu = function (q) {
  const term = String(q || '').toLowerCase().trim();
  document.querySelectorAll('[data-drawer-label]').forEach((el) => {
    const lbl = el.getAttribute('data-drawer-label') || '';
    el.classList.toggle('hidden', term.length > 0 && !lbl.includes(term));
  });
};

window.drawerGo = function (page) {
  closeAppMobileDrawer();
  openPage(page);
};

window.requestLogout = function () {
  const m = document.getElementById('modal-logout-confirm');
  if (!m) return;
  m.classList.remove('hidden');
  m.classList.add('flex');
};

window.closeLogoutModal = function () {
  const m = document.getElementById('modal-logout-confirm');
  if (!m) return;
  m.classList.add('hidden');
  m.classList.remove('flex');
};

window.confirmLogout = function () {
  localStorage.removeItem('tf_user');
  window.location.href = '/login.html';
};

window.openAddAccountModal = function () {
  const m = document.getElementById('modal-add-account');
  if (m) { m.classList.remove('hidden'); m.classList.add('flex'); }
};

window.closeAddAccountModal = function () {
  const m = document.getElementById('modal-add-account');
  if (m) { m.classList.add('hidden'); m.classList.remove('flex'); }
};

window.openAddTradeModal = function () {
  const dt = document.getElementById('mt-date');
  if (dt) dt.value = new Date().toISOString().slice(0, 10);
  const m = document.getElementById('modal-add-trade');
  if (m) { m.classList.remove('hidden'); m.classList.add('flex'); }
};

window.closeAddTradeModal = function () {
  const m = document.getElementById('modal-add-trade');
  if (m) { m.classList.add('hidden'); m.classList.remove('flex'); }
};

window.openResetJournalModal = function () {
  const m = document.getElementById('modal-reset-journal');
  if (m) { m.classList.remove('hidden'); m.classList.add('flex'); }
};

window.closeResetJournalModal = function () {
  const m = document.getElementById('modal-reset-journal');
  if (m) { m.classList.add('hidden'); m.classList.remove('flex'); }
};

window.confirmResetJournal = async function () {
  const acc = activeAcc();
  if (!acc) return;
  try {
    const res = await api(`/api/v1/accounts/${acc.id}/trades`, { method: 'DELETE' });
    closeResetJournalModal();
    await loadAccounts(true);
    toast(`Jurnal Transaksi direset (${res.cleared || 0} transaksi dikosongkan).`);
    await renderCurrentPage();
  } catch (err) {
    toast(err.message, true);
  }
};

window.toggleChCountryField = function () {
  const prov = document.getElementById('ch-prov')?.value || 'TELEGRAM';
  const wrap = document.getElementById('ch-cc-wrap');
  if (wrap) wrap.classList.toggle('hidden', prov !== 'WHATSAPP');
};

window.toggleChTokenVisibility = function () {
  const inp = document.getElementById('ch-token');
  const eye = document.getElementById('ch-token-eye');
  if (!inp) return;
  const show = inp.type === 'password';
  inp.type = show ? 'text' : 'password';
  if (eye) eye.className = show ? 'bi bi-eye-slash' : 'bi bi-eye';
};

window.openAddChannelModal = function () {
  const m = document.getElementById('modal-add-channel');
  if (!m) return;
  const title = document.getElementById('ch-modal-title');
  const submit = document.getElementById('ch-submit-btn');
  const editId = document.getElementById('ch-edit-id');
  const prov = document.getElementById('ch-prov');
  const label = document.getElementById('ch-label');
  const target = document.getElementById('ch-target');
  const cc = document.getElementById('ch-cc');
  const tok = document.getElementById('ch-token');
  if (title) title.textContent = 'Tambah Channel WA / Telegram';
  if (submit) submit.textContent = 'Simpan Channel';
  if (editId) editId.value = '';
  if (prov) prov.value = 'WHATSAPP';
  if (label) label.value = '';
  if (target) target.value = '';
  if (cc) cc.value = '62';
  if (tok) { tok.value = ''; tok.type = 'password'; tok.required = true; tok.placeholder = 'Masukkan token bot / Fonnte'; }
  toggleChCountryField();
  m.classList.remove('hidden');
  m.classList.add('flex');
};

window.openEditChannelModal = function (channelId) {
  const ch = (S.notifData?.channels || []).find((c) => c.id === channelId);
  if (!ch) return toast('Channel tidak ditemukan.', true);
  const m = document.getElementById('modal-add-channel');
  if (!m) return;
  const title = document.getElementById('ch-modal-title');
  const submit = document.getElementById('ch-submit-btn');
  const editId = document.getElementById('ch-edit-id');
  const prov = document.getElementById('ch-prov');
  const label = document.getElementById('ch-label');
  const target = document.getElementById('ch-target');
  const cc = document.getElementById('ch-cc');
  const tok = document.getElementById('ch-token');
  if (title) title.textContent = `Edit Konfigurasi — ${ch.label}`;
  if (submit) submit.textContent = 'Simpan Perubahan';
  if (editId) editId.value = ch.id;
  if (prov) prov.value = ch.provider || 'WHATSAPP';
  if (label) label.value = ch.label || '';
  if (target) target.value = ch.target || '';
  if (cc) cc.value = ch.countryCode || '62';
  if (tok) {
    tok.value = ch.token || '';
    tok.type = 'password';
    tok.required = false;
    tok.placeholder = ch.tokenPreview ? `Token saat ini: ${ch.tokenPreview}` : 'Masukkan token baru';
  }
  toggleChCountryField();
  m.classList.remove('hidden');
  m.classList.add('flex');
};

window.closeAddChannelModal = function () {
  const m = document.getElementById('modal-add-channel');
  if (m) { m.classList.add('hidden'); m.classList.remove('flex'); }
};

document.addEventListener('click', (e) => {
  if (!e.target.closest('#tf-profile-menu') && !e.target.closest('[aria-label="Menu Profil"]')) {
    document.getElementById('tf-profile-menu')?.classList.add('hidden');
  }
  if (!e.target.closest('#app-notif-popover') && !e.target.closest('[aria-label="Notifikasi"]') && !e.target.closest('#tf-mobile-bottom-nav')) {
    document.getElementById('app-notif-popover')?.classList.add('hidden');
  }
});

/* ==================== DATA LOADING ==================== */
async function loadAccounts(silent = false) {
  const prevModes = new Map(S.accounts.map((a) => [a.id, a.operationMode]));
  const data = await api('/api/v1/accounts');
  S.accounts = data.accounts || [];
  S.internalAccount = data.internalAccount || null;
  if (S.internalAccount && Number(S.internalAccount.equity || S.internalAccount.balance) >= 100) {
    S.btInternalStartEquity = Number(S.internalAccount.equity || S.internalAccount.balance);
    try { localStorage.setItem('tf_internal_bt_equity', String(S.btInternalStartEquity)); } catch {}
  }
  S.chartDbPairs = data.chartDbPairs || [];
  S.globalKillSwitch = Boolean(data.globalKillSwitch);
  S.patenRules = data.patenRules || S.patenRules;
  S.session = data.session || S.session;

  // Detect automatic SMART_RECOVERY -> NORMAL transition
  for (const a of S.accounts) {
    if (prevModes.get(a.id) === 'SMART_RECOVERY' && a.operationMode === 'NORMAL') {
      toast(`Smart Recovery SELESAI pada ${a.platform} #${a.login}! Otomatis kembali ke MODE NORMAL.`);
      pushNotif(`Recovery Selesai (${a.platform} #${a.login})`, 'Seluruh posisi luar TF sudah tertutup; eksekusi paten normal aktif kembali.', 'amber');
    }
  }

  const validIds = new Set([...(S.internalAccount ? [S.internalAccount.id] : []), ...S.accounts.map((a) => a.id)]);
  if (!S.activeAccountId || !validIds.has(S.activeAccountId)) {
    S.activeAccountId = S.internalAccount?.id || S.accounts[0]?.id || null;
  }

  renderAccountStripAndSidebar();
  if (!silent && S.notifs.length === 0) {
    const a = activeAcc();
    if (a) {
      pushNotif(
        a.isInternal ? 'Mode Database Chart Aktif' : `${a.platform} #${a.login} (${a.status})`,
        `${Number(a.candleCount || 0).toLocaleString('id-ID')} candle H1 (${a.chartSource === 'DATABASE' ? 'Database Chart' : 'Broker'}) • ${a.tradeCount} trade tersimpan.`,
        a.status === 'ONLINE' || a.isInternal ? 'amber' : 'rose'
      );
    }
  }
}

function renderAccountStripAndSidebar() {
  const acc = activeAcc();
  const killBanner = document.getElementById('kill-banner');
  if (killBanner) killBanner.classList.toggle('hidden', !S.globalKillSwitch);

  const nav = document.getElementById('account-navtabs');
  if (nav) {
    const internalTabHtml = S.internalAccount
      ? (() => {
          const ia = S.internalAccount;
          const active = S.activeAccountId === 'acc_internal_sim';
          const isLive = ia.status === 'ONLINE';
          const dotColor = isLive ? 'bg-emerald-500 animate-pulse' : 'bg-sky-400';
          const execPill =
            !S.globalKillSwitch && ia.executionEnabled
              ? '<span class="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-400 text-[9px] font-bold">ON</span>'
              : '<span class="px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-400 text-[9px] font-bold">OFF</span>';
          return `<button type="button" onclick="selectAccount('acc_internal_sim')" title="Internal Chart Realtime (Bergerak Live & Kirim Sinyal F6-B Otomatis Tanpa MetaTrader)" class="shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border tf-border bg-[var(--surface)] text-xs cursor-pointer transition ${active ? 'acct-pill-active' : 'hover:border-sky-500/50'}">
            <span class="px-1.5 py-0.5 rounded font-mono-num text-[10px] font-bold bg-sky-500/20 text-sky-400">DB</span>
            <span class="font-bold whitespace-nowrap">Internal Chart</span>
            <span class="w-1.5 h-1.5 rounded-full ${dotColor}" title="${isLive ? 'Realtime Live Feed' : 'Internal DB'}"></span>
            ${isLive ? '<span class="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-400 text-[9px] font-bold">LIVE</span>' : ''}
            ${execPill}
          </button>`;
        })()
      : '';

    nav.innerHTML =
      internalTabHtml +
      S.accounts
        .map((a) => {
          const active = a.id === S.activeAccountId;
          const dotColor = a.status === 'ONLINE' ? 'bg-emerald-500' : a.status === 'STALE' ? 'bg-amber-400' : 'bg-slate-500';
          const platBadge = a.platform === 'MT4' ? 'bg-sky-500/20 text-sky-400' : 'bg-emerald-500/20 text-emerald-400';
          const modeBadge =
            a.operationMode === 'SMART_RECOVERY'
              ? '<span class="px-1.5 py-0.5 rounded bg-amber-500 text-slate-950 text-[9px] font-extrabold">RECOVERY</span>'
              : '<span class="px-1.5 py-0.5 rounded bg-slate-500/20 text-slate-300 text-[9px] font-bold">NORMAL</span>';
          const execPill =
            !S.globalKillSwitch && a.executionEnabled
              ? '<span class="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-400 text-[9px] font-bold">ON</span>'
              : '<span class="px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-400 text-[9px] font-bold">OFF</span>';
          return `<button type="button" onclick="selectAccount('${esc(a.id)}')" class="shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border tf-border bg-[var(--surface)] text-xs cursor-pointer transition ${active ? 'acct-pill-active' : 'hover:border-amber-500/50'}">
            <span class="px-1.5 py-0.5 rounded font-mono-num text-[10px] font-bold ${platBadge}">${esc(a.platform)}</span>
            <span class="font-bold whitespace-nowrap">${esc(a.label)}</span>
            <span class="hidden lg:inline font-mono-num text-[10px] tf-text-muted">#${esc(a.login)}</span>
            <span class="w-1.5 h-1.5 rounded-full ${dotColor}" title="${esc(a.status)}"></span>
            ${modeBadge}
            ${execPill}
          </button>`;
        })
        .join('') +
      `<button type="button" onclick="openAddAccountModal()" title="Tambah Akun MT4/MT5" class="shrink-0 w-7 h-7 rounded-xl border tf-border tf-surface-2 hover:border-amber-500 flex items-center justify-center text-xs font-bold cursor-pointer"><i class="bi bi-plus-lg"></i></button>`;
  }

  const execBar = document.getElementById('active-acc-exec-bar');
  if (execBar && acc) {
    const checked = acc.executionEnabled && !S.globalKillSwitch;
    execBar.innerHTML = `
      <span class="font-mono-num font-bold text-slate-200 hidden xl:inline">${fmtUsd(acc.equity || acc.balance)}</span>
      <label class="inline-flex items-center gap-1.5 cursor-pointer select-none">
        <span class="font-semibold ${checked ? 'text-emerald-400' : 'text-rose-400'}">Eksekusi ${esc(acc.platform)} ${checked ? 'ON' : 'OFF'}</span>
        <input type="checkbox" class="sr-only" ${acc.executionEnabled ? 'checked' : ''} onchange="toggleAccountExecution('${esc(acc.id)}', this.checked)">
        <span class="switch-track ${checked ? 'bg-emerald-500' : 'bg-slate-600'}"><span class="switch-thumb"></span></span>
      </label>
      <button type="button" onclick="toggleGlobalKillSwitch()" class="px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer ${S.globalKillSwitch ? 'bg-emerald-600 text-white' : 'bg-rose-500/15 text-rose-400 border border-rose-500/30 hover:bg-rose-500/25'}">
        <i class="bi ${S.globalKillSwitch ? 'bi-play-fill' : 'bi-pause-circle-fill'} mr-1"></i>${S.globalKillSwitch ? 'Lanjutkan Semua' : 'Pause Semua'}
      </button>`;
  }

  if (acc) {
    const livePrice = acc.bid > 0 ? `$${acc.bid.toFixed(2)}` : (S.chartData?.candles?.length ? `$${Number(S.chartData.candles[S.chartData.candles.length - 1].close).toFixed(2)}` : '$0.00');
    const hdrPrice = document.getElementById('hdr-live-price');
    const sidePrice = document.getElementById('side-acc-price');
    const sidePlat = document.getElementById('side-acc-plat');
    const sideStat = document.getElementById('side-acc-status');
    const sideBal = document.getElementById('side-acc-bal');
    const sideJ = document.getElementById('side-journal-count');
    const sideC = document.getElementById('side-candle-count');
    const sideMt = document.getElementById('side-mt-badge');

    if (hdrPrice) hdrPrice.textContent = livePrice;
    if (sidePrice) sidePrice.textContent = livePrice;
    if (sidePlat) sidePlat.textContent = `${acc.chartSymbol || 'XAUUSD'} • ${acc.platform}`;
    if (sideStat) {
      const cls = acc.status === 'ONLINE' ? 'text-emerald-500' : acc.status === 'STALE' ? 'text-amber-400' : 'text-slate-400';
      const dot = acc.status === 'ONLINE' ? 'bg-emerald-500' : acc.status === 'STALE' ? 'bg-amber-400' : 'bg-slate-400';
      sideStat.className = `inline-flex items-center gap-1 font-semibold ${cls}`;
      sideStat.innerHTML = `<span class="w-1.5 h-1.5 rounded-full ${dot}"></span>${esc(acc.status)}`;
    }
    if (sideBal) sideBal.textContent = fmtUsd(acc.equity || acc.balance);
    if (sideJ) sideJ.textContent = String(acc.tradeCount || 0);
    if (sideC) sideC.textContent = String(acc.candleCount || 0);
    if (sideMt) {
      const onCount = S.accounts.filter((x) => x.executionEnabled && !S.globalKillSwitch).length;
      sideMt.textContent = `${onCount}/${S.accounts.length} ON`;
    }
    const sideDb = document.getElementById('side-chartdb-badge');
    if (sideDb) sideDb.textContent = `${(S.chartDbPairs || []).length} Pair`;
  }
}

window.selectAccount = async function (accountId) {
  if (S.activeAccountId === accountId) return;
  stopAllTimers();
  S.btActive = false;
  S.recBtActive = false;
  S.recSyncedToChart = false;
  S.activeAccountId = accountId;
  renderAccountStripAndSidebar();
  await renderCurrentPage();
};

window.toggleAccountExecution = async function (accountId, enabled) {
  try {
    await api(`/api/v1/accounts/${accountId}/execution`, { method: 'PATCH', body: { executionEnabled: enabled } });
    await loadAccounts(true);
    toast(`Eksekusi akun ${enabled ? 'DIAKTIFKAN (ON)' : 'DINONAKTIFKAN (OFF)'}`);
    if (S.page === 'koneksi' || S.page === 'chart') renderCurrentPage();
  } catch (err) {
    toast(err.message, true);
  }
};

window.toggleGlobalKillSwitch = async function () {
  try {
    const next = !S.globalKillSwitch;
    await api('/api/v1/system/kill-switch', { method: 'POST', body: { paused: next, reason: next ? 'Paused by operator' : '' } });
    await loadAccounts(true);
    toast(next ? 'GLOBAL KILL-SWITCH AKTIF: Semua akun dijeda.' : 'Global Kill-Switch dinonaktifkan. Eksekusi normal kembali.');
  } catch (err) {
    toast(err.message, true);
  }
};

window.submitAddAccount = async function (e) {
  e.preventDefault();
  try {
    const payload = {
      platform: document.getElementById('new-acc-plat').value,
      login: Number(document.getElementById('new-acc-login').value),
      label: document.getElementById('new-acc-label').value.trim(),
      broker: document.getElementById('new-acc-broker').value.trim(),
      server: document.getElementById('new-acc-server').value.trim(),
      useLegacyKey: document.getElementById('new-acc-legacy').checked,
      executionEnabled: true,
    };
    const res = await api('/api/v1/accounts', { method: 'POST', body: payload });
    closeAddAccountModal();
    await loadAccounts(true);
    S.activeAccountId = res.account.id;
    renderAccountStripAndSidebar();
    toast(`Akun ${res.account.platform} #${res.account.login} berhasil ditambahkan!`);
    await renderCurrentPage();
  } catch (err) {
    toast(err.message, true);
  }
};

window.openPage = async function (page) {
  stopAllTimers();
  S.page = page;
  const [title, sub] = PAGE_META[page] || PAGE_META.chart;
  document.title = `${title} — TradingForge v4 XAUUSD`;
  const ht = document.getElementById('hdr-title');
  const hs = document.getElementById('hdr-sub');
  const hm = document.getElementById('hdr-mob-title');
  if (ht) ht.textContent = title;
  if (hs) hs.textContent = sub;
  if (hm) hm.textContent = title;

  document.querySelectorAll('.side-nav-btn').forEach((btn) => {
    const active = btn.getAttribute('data-nav') === page;
    btn.classList.toggle('bg-amber-500', active);
    btn.classList.toggle('text-slate-950', active);
    btn.classList.toggle('font-bold', active);
    btn.classList.toggle('tf-text-muted', !active);
    btn.classList.toggle('hover:bg-[var(--surface-2)]', !active);
  });

  [
    ['bnav-home', 'chart'],
    ['bnav-journal', 'journal'],
    ['bnav-statistik', 'statistik'],
  ].forEach(([elId, targetPage]) => {
    const el = document.getElementById(elId);
    if (!el) return;
    const isAct = page === targetPage;
    el.classList.toggle('text-amber-500', isAct);
    el.classList.toggle('font-bold', isAct);
    el.classList.toggle('tf-text-muted', !isAct);
  });

  await renderCurrentPage();
};

async function renderCurrentPage() {
  destroyCharts();
  const stage = document.getElementById('page-stage');
  if (!stage) return;
  const acc = activeAcc();
  if (!acc) {
    stage.innerHTML = `<div class="tf-surface rounded-2xl p-8 text-center space-y-3">
      <div class="text-base font-heading font-bold">Belum ada akun MT4/MT5 terdaftar</div>
      <p class="text-xs tf-text-muted">Tambahkan akun MetaTrader 4 atau MetaTrader 5 untuk mulai menyinkronkan data broker.</p>
      <button type="button" onclick="openAddAccountModal()" class="px-4 py-2 rounded-xl bg-amber-500 text-slate-950 text-xs font-bold cursor-pointer">+ Tambah Akun MT4/MT5</button>
    </div>`;
    return;
  }

  try {
    if (S.page === 'chart') await renderChartPage(stage, acc);
    else if (S.page === 'journal') await renderJournalPage(stage, acc);
    else if (S.page === 'statistik') await renderStatistikPage(stage, acc);
    else if (S.page === 'tfhub') await renderTfHubPage(stage, acc);
    else if (S.page === 'sop') renderSopPage(stage);
    else if (S.page === 'chartdb') await renderChartDbPage(stage);
    else if (S.page === 'koneksi') await renderKoneksiPage(stage, acc);
    else await renderChartPage(stage, acc);
  } catch (err) {
    stage.innerHTML = `<div class="tf-surface rounded-2xl p-6 border-rose-500/40 text-rose-400 text-xs font-semibold">Gagal memuat halaman: ${esc(err.message)}</div>`;
  }
}

/* ==================== PAGE 1: CHART & POSISI ==================== */
window.switchAccountChartSource = async function (chartSource, symbol = '') {
  const acc = activeAcc();
  if (!acc) return;
  try {
    await api(`/api/v1/accounts/${acc.id}/chart-source`, {
      method: 'PATCH',
      body: { chartSource, symbol: symbol || acc.chartSymbol || 'XAUUSD' },
    });
    stopAllTimers();
    S.btActive = false;
    S.chartCache = {};
    await loadAccounts(true);
    toast(chartSource === 'DATABASE' ? `Menggunakan Database Chart (${symbol || acc.chartSymbol} H1).` : `Menggunakan Feed Broker (${acc.platform} #${acc.login}).`);
    await renderCurrentPage();
  } catch (err) {
    toast(err.message, true);
  }
};

window.setChartBarLimit = async function (lim) {
  S.chartBarLimit = Math.max(500, Math.min(200000, Number(lim) || 5000));
  stopAllTimers();
  S.btActive = false;
  S.chartCache = {};
  await renderCurrentPage();
};

async function renderChartPage(stage, acc) {
  const cacheKey = `${acc.id}:${acc.chartSource}:${acc.chartSymbol}:${S.chartBarLimit}`;
  const cached = S.chartCache && S.chartCache[cacheKey];
  const cacheFresh = cached && Date.now() - cached.at < 60000;
  const [chartRes, execRes] = await Promise.all([
    cacheFresh ? Promise.resolve(cached.data) : api(`/api/v1/accounts/${acc.id}/chart?limit=${S.chartBarLimit}`),
    api(`/api/v1/accounts/${acc.id}/execution`),
  ]);
  if (!cacheFresh && chartRes && chartRes.candles) {
    S.chartCache[cacheKey] = { at: Date.now(), data: chartRes };
  }
  S.chartData = chartRes;
  S.execution = execRes;
  renderAccountStripAndSidebar();

  const candles = chartRes.candles || [];
  const lastCandle = candles[candles.length - 1];
  const isDbSource = chartRes.chartSource === 'DATABASE';
  const lastPrice = !isDbSource && acc.bid > 0 ? acc.bid : (lastCandle ? Number(lastCandle.close) : 3620);
  const snr = chartRes.snrLevels || [];
  const nearestSup = snr.filter((l) => l.type === 'SUPPORT').sort((a, b) => Math.abs(lastPrice - a.price) - Math.abs(lastPrice - b.price))[0];
  const nearestRes = snr.filter((l) => l.type === 'RESISTANCE').sort((a, b) => Math.abs(lastPrice - a.price) - Math.abs(lastPrice - b.price))[0];

  const defEntry = S.orderDir === 'BUY_LIMIT'
    ? (nearestSup ? nearestSup.price : lastPrice - 10)
    : (nearestRes ? nearestRes.price : lastPrice + 10);
  const recentSlice = candles.slice(-400);
  const latestAtr = (window.TFEngine && recentSlice.length >= 2)
    ? window.TFEngine.computeAtr14Series(recentSlice)[recentSlice.length - 1]
    : 4.0;
  const latestAdr = (window.TFEngine && recentSlice.length >= 2)
    ? window.TFEngine.computeAdr14Series(recentSlice)[recentSlice.length - 1]
    : 30.0;
  const allS = snr.filter((l) => l.type === 'SUPPORT');
  const allR = snr.filter((l) => l.type === 'RESISTANCE');
  const defPlan = window.TFEngine
    ? window.TFEngine.buildDynamicSnrAdrPlan(S.orderDir === 'BUY_LIMIT' ? 'BUY' : 'SELL', defEntry, allS, allR, latestAdr, latestAtr)
    : null;
  const defSl = defPlan ? defPlan.stopLoss : (S.orderDir === 'BUY_LIMIT' ? defEntry - 15 : defEntry + 15);
  const defTp = defPlan ? defPlan.takeProfit : (S.orderDir === 'BUY_LIMIT' ? defEntry + 20 : defEntry - 20);

  const isRecMode = acc.operationMode === 'SMART_RECOVERY';
  const extCount = acc.externalPositionsCount || 0;
  const totalAvail = Number(chartRes.totalAvailableBars || candles.length);

  stage.innerHTML = `
    <!-- Mobile Quick Account Execution & Kill-Switch Bar -->
    <div class="sm:hidden tf-surface rounded-2xl p-3 flex items-center justify-between gap-2 text-xs">
      <label class="inline-flex items-center gap-2 cursor-pointer">
        <span class="font-bold ${acc.executionEnabled && !S.globalKillSwitch ? 'text-emerald-400' : 'text-rose-400'}">Eksekusi ${esc(acc.platform)}</span>
        <input type="checkbox" class="sr-only" ${acc.executionEnabled ? 'checked' : ''} onchange="toggleAccountExecution('${esc(acc.id)}', this.checked)">
        <span class="switch-track ${acc.executionEnabled && !S.globalKillSwitch ? 'bg-emerald-500' : 'bg-slate-600'}"><span class="switch-thumb"></span></span>
      </label>
      <button type="button" onclick="toggleGlobalKillSwitch()" class="px-2.5 py-1 rounded-lg font-bold ${S.globalKillSwitch ? 'bg-emerald-600 text-white' : 'bg-rose-500/15 text-rose-400'}">${S.globalKillSwitch ? 'Lanjut' : 'Pause Semua'}</button>
    </div>

    <div class="grid grid-cols-1 xl:grid-cols-12 gap-4">
      <!-- CHART CARD (8 cols) -->
      <div class="xl:col-span-8 tf-surface rounded-2xl p-3.5 sm:p-4 space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2 flex-wrap">
            <span class="font-heading font-bold text-sm">${esc(chartRes.symbol || acc.chartSymbol || 'XAUUSD')}</span>
            <span class="px-2 py-0.5 rounded-lg bg-amber-500/15 text-amber-400 text-[11px] font-mono-num font-bold">H1 (Baku)</span>
            <span id="chart-snr-count" class="px-2 py-0.5 rounded-lg tf-surface-2 text-[11px] font-mono-num">${candles.length.toLocaleString('id-ID')}${totalAvail > candles.length ? ' / ' + totalAvail.toLocaleString('id-ID') : ''} Bar • ${Math.min(6, snr.length)} Garis SNR</span>
            <span class="px-2 py-0.5 rounded-lg text-[10px] font-bold ${isDbSource ? 'bg-sky-500/20 text-sky-400' : 'bg-emerald-500/15 text-emerald-400'}">
              <i class="bi ${isDbSource ? 'bi-database-fill' : 'bi-broadcast'} mr-1"></i>${isDbSource ? 'DATABASE CHART' : 'FEED BROKER'}
            </span>
            ${isRecMode ? '<span class="px-2 py-0.5 rounded-lg bg-amber-500 text-slate-950 text-[10px] font-extrabold">MODE SMART RECOVERY</span>' : ''}
          </div>
          <div class="flex flex-wrap items-center gap-1.5 text-[11px]">
            ${!acc.isInternal ? `
              <div class="inline-flex p-0.5 rounded-lg tf-surface-2 border tf-border">
                <button type="button" onclick="switchAccountChartSource('BROKER')" class="px-2 py-0.5 rounded-md font-bold cursor-pointer ${!isDbSource ? 'bg-emerald-600 text-white' : 'tf-text-muted'}">Broker</button>
                <button type="button" onclick="switchAccountChartSource('DATABASE')" class="px-2 py-0.5 rounded-md font-bold cursor-pointer ${isDbSource ? 'bg-sky-600 text-white' : 'tf-text-muted'}">DB Chart</button>
              </div>
            ` : ''}
            ${isDbSource ? `
              <select onchange="setChartBarLimit(this.value)" aria-label="Rentang bar Database Chart" class="px-2 py-1 rounded-lg tf-surface-2 border tf-border font-mono-num text-[11px] outline-none cursor-pointer">
                <option value="200000" ${S.chartBarLimit >= 100000 ? 'selected' : ''}>Semua ${totalAvail.toLocaleString('id-ID')} Bar (2004–2026)</option>
                <option value="35000" ${S.chartBarLimit === 35000 ? 'selected' : ''}>35.000 Bar (~6 Thn)</option>
                <option value="15000" ${S.chartBarLimit === 15000 ? 'selected' : ''}>15.000 Bar (~2,5 Thn)</option>
                <option value="5000" ${S.chartBarLimit === 5000 ? 'selected' : ''}>5.000 Bar (~10 Bln)</option>
                <option value="3000" ${S.chartBarLimit === 3000 ? 'selected' : ''}>3.000 Bar (~6 Bln)</option>
              </select>
            ` : `<span class="font-mono-num tf-text-muted">${esc(acc.platform)} #${esc(acc.login)} • ${esc(acc.server || acc.broker)}</span>`}
          </div>
        </div>

        <div id="tf-lw-chart" class="w-full h-[320px] sm:h-[390px] rounded-xl overflow-hidden border tf-border bg-[#0b1220]"></div>

        <!-- BACKTEST BAR UNDER CHART (Idle: tombol BACKTEST METODE CORE + input Equity Awal khusus Internal Chart) -->
        <div class="pt-2 border-t tf-border space-y-3">
          ${!S.btActive ? `
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex flex-wrap items-center gap-2">
                <button type="button" id="btn-open-bt" onclick="openVisualBacktest()" class="px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-heading font-bold text-xs inline-flex items-center gap-2 cursor-pointer shadow-lg shadow-amber-500/20">
                  <i class="bi bi-play-fill text-sm"></i><span>BACKTEST METODE</span><span class="px-1.5 py-0.5 rounded bg-slate-950 text-amber-400 text-[10px] font-mono-num">CORE</span>
                </button>
                ${acc.isInternal ? `
                  <label class="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl tf-surface-2 border border-sky-500/40 text-xs">
                    <span class="tf-text-muted text-[11px] font-semibold">Equity Awal ($)</span>
                    <input id="bt-internal-equity-idle" type="number" min="100" step="100" value="${Number(S.btInternalStartEquity || acc.equity || acc.balance || 10000)}" oninput="btPreviewInternalEquity(this.value)" onchange="btSyncInternalEquity(this.value)" aria-label="Equity awal backtest internal" class="w-24 bg-transparent font-mono-num font-bold text-amber-400 outline-none text-right">
                  </label>
                ` : ''}
              </div>
              <span class="text-[11px] tf-text-muted">Klik tombol untuk mulai visual backtest H1 &amp; pilih candle langsung di chart</span>
            </div>
          ` : `
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex flex-wrap items-center gap-1.5">
                ${acc.isInternal ? `
                  <label class="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl tf-surface-2 border border-sky-500/40 text-xs" title="Ubah equity awal simulasi backtest Internal Chart (Lot otomatis ikut Margin Used 3%)">
                    <span class="tf-text-muted text-[11px] font-semibold">Equity Awal ($)</span>
                    <input id="bt-internal-equity-input" type="number" min="100" step="100" value="${Number(S.btStartEquity || 10000)}" onchange="btSetInternalStartEquity(this.value)" aria-label="Equity awal backtest internal" class="w-24 bg-transparent font-mono-num font-bold text-amber-400 outline-none text-right">
                  </label>
                ` : ''}
                <button type="button" onclick="btJumpStart()" class="px-2.5 py-1.5 rounded-lg tf-surface-2 text-xs font-bold cursor-pointer" title="Ke Bar Awal"><i class="bi bi-skip-backward-fill"></i> Awal</button>
                <button type="button" onclick="btTogglePick()" class="px-2.5 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${S.btPickMode ? 'bg-amber-500 text-slate-950' : 'tf-surface-2'}"><i class="bi bi-crosshair mr-1"></i>${S.btPickMode ? 'Klik Candle di Chart...' : 'Pilih Bar di Chart'}</button>
                <button type="button" id="btn-bt-play" onclick="btTogglePlay()" class="px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${S.btPlaying ? 'bg-amber-500 text-slate-950' : 'bg-emerald-600 text-white'}"><i class="bi ${S.btPlaying ? 'bi-pause-fill' : 'bi-play-fill'} mr-1"></i>${S.btPlaying ? 'Jeda' : 'Start'}</button>
                <button type="button" onclick="btStep()" class="px-2.5 py-1.5 rounded-lg tf-surface-2 text-xs font-bold cursor-pointer"><i class="bi bi-skip-forward-fill"></i> Step</button>
                <button type="button" onclick="btJumpEnd()" class="px-2.5 py-1.5 rounded-lg tf-surface-2 text-xs font-bold cursor-pointer">Akhir</button>
                <!-- Circular Speed Slider 1x - 100x + Tombol Minus & Plus -->
                <div class="inline-flex items-center gap-1.5 px-2 py-1 rounded-xl tf-surface-2 border tf-border">
                  <button type="button" id="btn-speed-minus" onclick="btStepSpeed(-1)" aria-label="Kurangi kecepatan" title="Kurangi kecepatan" class="w-6 h-6 rounded-lg bg-[var(--bg)] hover:bg-amber-500/20 text-amber-400 font-bold text-xs flex items-center justify-center cursor-pointer">
                    <i class="bi bi-dash-lg"></i>
                  </button>
                  <input id="bt-speed-slider" type="range" min="1" max="100" value="${S.btSpeedMult}" oninput="btSetSpeed(this.value)" aria-label="Kecepatan Backtest 1x sampai 100x" class="tf-speed-slider w-24 sm:w-32">
                  <button type="button" id="btn-speed-plus" onclick="btStepSpeed(1)" aria-label="Tambah kecepatan" title="Tambah kecepatan" class="w-6 h-6 rounded-lg bg-[var(--bg)] hover:bg-amber-500/20 text-amber-400 font-bold text-xs flex items-center justify-center cursor-pointer">
                    <i class="bi bi-plus-lg"></i>
                  </button>
                  <span id="bt-speed-label" class="font-mono-num font-bold text-xs text-amber-400 min-w-[36px] text-right">${S.btSpeedMult}x</span>
                </div>
              </div>
              <div class="flex flex-wrap items-center gap-2">
                <span class="px-2 py-1 rounded-lg bg-emerald-500/15 text-emerald-400 text-[10px] font-bold" title="Order baru hanya bisa terjemput mulai candle berikutnya (C+1), 100% sama seperti real live MT4/MT5"><i class="bi bi-shield-check mr-1"></i>Real Live (Zero Look-Ahead)</span>
                <span id="bt-bar-counter" class="px-2.5 py-1 rounded-lg tf-surface-2 font-mono-num text-xs font-bold">Bar ${S.btIdx} / ${candles.length}</span>
                ${renderBtSaveButtonHtml()}
                <button type="button" id="btn-close-bt" onclick="closeVisualBacktest()" class="px-2.5 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-400 text-xs font-bold cursor-pointer">Selesai (Tanpa Simpan)</button>
              </div>
            </div>
            <!-- REKAP HASIL BACKTEST HUD (Hanya muncul saat mode backtest aktif) -->
            <div id="bt-hud" class="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2 p-2.5 rounded-xl bg-[var(--bg)]/80 border tf-border text-xs">
              ${renderBtHudInner()}
            </div>
          `}
        </div>
      </div>

      <!-- ORDER PANEL PATEN LIMIT (4 cols) -->
      <div class="xl:col-span-4 tf-surface rounded-2xl p-4 space-y-3.5 flex flex-col justify-between">
        <div class="space-y-3">
          <div class="flex items-center justify-between">
            <h2 class="font-heading font-bold text-sm">Eksekusi Order Paten</h2>
            <span class="px-2 py-0.5 rounded-lg bg-amber-500/15 text-amber-400 text-[10px] font-bold"><i class="bi bi-lock-fill mr-1"></i>LIMIT ONLY</span>
          </div>

          <div class="grid grid-cols-2 gap-2">
            <button type="button" onclick="setOrderDir('BUY_LIMIT')" class="py-2 rounded-xl text-xs font-bold cursor-pointer ${S.orderDir === 'BUY_LIMIT' ? 'bg-emerald-600 text-white' : 'tf-surface-2'}">BUY LIMIT (S1)</button>
            <button type="button" onclick="setOrderDir('SELL_LIMIT')" class="py-2 rounded-xl text-xs font-bold cursor-pointer ${S.orderDir === 'SELL_LIMIT' ? 'bg-rose-600 text-white' : 'tf-surface-2'}">SELL LIMIT (R1)</button>
          </div>

          <form onsubmit="submitOrderSignal(event)" class="space-y-2.5 text-xs">
            <div class="grid grid-cols-2 gap-2">
              <div>
                <label class="block text-[11px] tf-text-muted mb-1">Harga Entry (LIMIT)</label>
                <input id="ord-entry" type="number" step="0.01" required value="${defEntry.toFixed(2)}" class="w-full px-3 py-2 rounded-xl tf-surface-2 font-mono-num font-bold outline-none focus:border-amber-500">
              </div>
              <div>
                <label class="block text-[11px] tf-text-muted mb-1">Lot (Margin Used Flat 2%)</label>
                <input id="ord-lot" type="number" step="0.01" min="0.01" max="50" required value="${Number(acc.recommendedLot || 0.2).toFixed(2)}" class="w-full px-3 py-2 rounded-xl tf-surface-2 font-mono-num font-bold outline-none focus:border-amber-500">
              </div>
            </div>
            <div class="grid grid-cols-2 gap-2">
              <div>
                <label class="block text-[11px] tf-text-muted mb-1">Stop Loss (SNR/ADR, Max $30 / 300p)</label>
                <input id="ord-sl" type="number" step="0.01" required value="${defSl.toFixed(2)}" class="w-full px-3 py-2 rounded-xl tf-surface-2 font-mono-num outline-none focus:border-rose-500">
              </div>
              <div>
                <label class="block text-[11px] tf-text-muted mb-1">Take Profit (Dinamis RR 1:1–1:3, Max $50)</label>
                <input id="ord-tp" type="number" step="0.01" required value="${defTp.toFixed(2)}" class="w-full px-3 py-2 rounded-xl tf-surface-2 font-mono-num outline-none focus:border-emerald-500">
              </div>
            </div>
            <button type="submit" class="w-full py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-heading font-bold text-xs cursor-pointer">
              <i class="bi bi-send-fill mr-1"></i>Kirim Sinyal ${S.orderDir.replace('_', ' ')} ke ${esc(acc.platform)}
            </button>
          </form>
        </div>

        <div class="p-3 rounded-xl tf-surface-2 text-[11px] space-y-1.5">
          <div class="flex justify-between"><span class="tf-text-muted">Equity ${esc(acc.platform)} Terbaru</span><span id="ord-live-equity" class="font-mono-num font-bold text-slate-100">${fmtUsd(acc.equity || acc.balance)} (1:${acc.leverage || 100})</span></div>
          <div class="flex justify-between"><span class="tf-text-muted">Margin Used Flat 2% → Lot</span><span id="ord-live-margin" class="font-mono-num font-bold text-amber-400">${fmtUsd((acc.equity || acc.balance || 0) * 0.02)} → ${Number(acc.recommendedLot || 0.01).toFixed(2)} Lot</span></div>
          <div class="flex justify-between"><span class="tf-text-muted">Support S1 Terdekat</span><span class="font-mono-num font-bold text-emerald-400">${nearestSup ? nearestSup.price.toFixed(2) : '-'}</span></div>
          <div class="flex justify-between"><span class="tf-text-muted">Resistance R1 Terdekat</span><span class="font-mono-num font-bold text-rose-400">${nearestRes ? nearestRes.price.toFixed(2) : '-'}</span></div>
          <div class="flex justify-between"><span class="tf-text-muted">Layer 1 Sniper + L1B Pullback</span><span class="font-bold text-sky-400">SNR 700 + EMA20 Impulsif (≥0.35 ADR • Body ≥40%)</span></div>
          <div class="flex justify-between"><span class="tf-text-muted">Layer 2 Mayor Flip (SNR 1500)</span><span class="font-bold text-emerald-400">RBS/SBR 1500 • EMA200 &amp; EMA50 • RSI 50–80</span></div>
          <div class="flex justify-between"><span class="tf-text-muted">Proteksi Loss &amp; Cap SL</span><span class="font-bold text-rose-400">Cap SL $30 (300p) • Jeda 24J pasca 2 SL Beruntun</span></div>
          <div class="flex justify-between"><span class="tf-text-muted">Layer 3 Monthly Continuity</span><span class="font-bold text-purple-400">Aktif Tgl ≥10 jika 0 Trade/Bln (100% Terisi • Margin 2%)</span></div>
          <div class="flex justify-between"><span class="tf-text-muted">Sinkron Live = Backtest = Rec</span><span class="font-bold text-amber-400">100% Identik (S6-PRO • H1 C+1 • Fixed TP/SL)</span></div>
        </div>
      </div>
    </div>

    ${S.btActive ? `
      <!-- PANEL 2 KOLOM SAAT BACKTEST: KIRI TABEL TRANSAKSI | KANAN REKAPAN MATRIKS PIPS KALENDER (HP OTOMATIS DI BAWAHNYA) -->
      <div class="grid grid-cols-1 xl:grid-cols-12 gap-4">
        <div class="xl:col-span-6 tf-surface rounded-2xl p-4 space-y-2">
          <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div class="font-heading font-bold flex items-center gap-1.5">
              <i class="bi bi-table text-amber-400"></i>
              <span>Tabel Jurnal Input Backtest (Preview Sebelum Simpan)</span>
            </div>
            <span class="text-[11px] tf-text-muted">Klik <strong>Simpan &amp; Lanjut Live</strong> untuk masuk ke Jurnal Transaksi.</span>
          </div>
          <div id="bt-orders-log" class="overflow-x-auto max-h-80 overflow-y-auto">
            ${renderBtOrdersLogInner()}
          </div>
        </div>

        <div id="bt-calendar-matrix-card" class="xl:col-span-6 tf-surface rounded-2xl p-4 space-y-2">
          <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div class="font-heading font-bold flex items-center gap-1.5">
              <i class="bi bi-calendar3 text-emerald-400"></i>
              <span>Rekapan Matriks Pips Kalender (Tahun × Jan–Des)</span>
            </div>
            <div class="flex items-center gap-2">
              <span class="text-[11px] tf-text-muted hidden sm:inline">Update real-time</span>
              <button type="button" data-no-capture="true" onclick="copyPivotMatrixImage(this, 'bt-calendar-matrix-card', 'TradingForge_Matriks_Backtest')" title="Salin gambar tabel penuh ke clipboard (Desktop & HP)" class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-400 text-[11px] font-bold cursor-pointer transition">
                <i class="bi bi-image"></i><span>Copy Gambar</span>
              </button>
            </div>
          </div>
          <div id="bt-calendar-matrix" class="overflow-x-auto max-h-80 overflow-y-auto">
            ${renderBtCalendarMatrixInner()}
          </div>
        </div>
      </div>
    ` : ''}

    <!-- BOTTOM 3-TAB PANEL: MT4/MT5 Live | Antrean & ACK | Smart Recovery -->
    <div class="tf-surface rounded-2xl p-4 space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          <button type="button" onclick="setChartBottomTab('live')" class="px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer ${S.chartBottomTab === 'live' ? 'bg-sky-600 text-white' : 'tf-surface-2'}">
            <i class="bi bi-pc-display mr-1"></i>${esc(acc.platform)} Live (${(execRes.positions || []).length})
          </button>
          <button type="button" onclick="setChartBottomTab('queue')" class="px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer ${S.chartBottomTab === 'queue' ? 'bg-sky-600 text-white' : 'tf-surface-2'}">
            <i class="bi bi-list-task mr-1"></i>Antrean &amp; ACK (${(execRes.signalQueue || []).length})
          </button>
          <button type="button" onclick="setChartBottomTab('recovery')" class="px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer ${S.chartBottomTab === 'recovery' ? 'bg-sky-600 text-white' : 'tf-surface-2'}">
            <i class="bi bi-life-preserver mr-1"></i>Smart Recovery ${extCount > 0 ? `(${extCount} Luar TF)` : ''}
          </button>
        </div>
        <button type="button" onclick="openPage('koneksi')" class="px-3 py-1.5 rounded-xl tf-surface-2 text-xs font-bold hover:border-amber-500/60 cursor-pointer"><i class="bi bi-key-fill text-amber-400 mr-1"></i>API Key &amp; EA</button>
      </div>
      <div id="chart-bottom-body">${renderChartBottomBody(acc, execRes, candles)}</div>
    </div>
  `;

  mountBrokerChart(candles, snr, execRes.positions || []);
}

function renderChartBottomBody(acc, execRes, candles) {
  const positions = execRes.positions || [];
  const orders = execRes.orders || [];
  const extPositions = positions.filter((p) => p.source === 'EXTERNAL');
  const tfPositions = positions.filter((p) => p.source === 'TRADINGFORGE');
  const isRecMode = acc.operationMode === 'SMART_RECOVERY';

  if (S.chartBottomTab === 'live') {
    if (positions.length === 0 && orders.length === 0) {
      return `<div class="p-4 rounded-xl tf-surface-2 text-center text-xs tf-text-muted">Tidak ada posisi aktif atau pending order di ${esc(acc.platform)} #${esc(acc.login)} saat ini.</div>`;
    }
    return `
      <div class="overflow-x-auto">
        <table class="w-full text-xs text-left">
          <thead class="tf-text-muted border-b tf-border">
            <tr><th class="py-2 pr-3">Tiket</th><th class="py-2 pr-3">Sumber</th><th class="py-2 pr-3">Arah</th><th class="py-2 pr-3">Lot</th><th class="py-2 pr-3">Open</th><th class="py-2 text-right">Floating P/L</th></tr>
          </thead>
          <tbody class="divide-y tf-border font-mono-num">
            ${positions
              .map(
                (p) => `<tr>
                  <td class="py-2 pr-3 font-bold">#${esc(p.ticket)}</td>
                  <td class="py-2 pr-3">${p.source === 'TRADINGFORGE' ? '<span class="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-400 font-sans font-bold text-[10px]">PENOLONG TF</span>' : '<span class="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-400 font-sans font-bold text-[10px]">LUAR TF</span>'}</td>
                  <td class="py-2 pr-3 font-bold ${String(p.type).includes('BUY') ? 'text-emerald-400' : 'text-rose-400'}">${esc(p.type)}</td>
                  <td class="py-2 pr-3">${Number(p.volume || p.lot || 0).toFixed(2)}</td>
                  <td class="py-2 pr-3">${Number(p.openPrice || p.price_open || 0).toFixed(2)}</td>
                  <td class="py-2 text-right font-bold ${Number(p.profit || 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}">${fmtUsd(p.profit, true)}</td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>`;
  }

  if (S.chartBottomTab === 'queue') {
    const q = (execRes.signalQueue || []).filter((s) => s.status === 'QUEUED' || s.status === 'SENT');
    const acks = execRes.recentAcks || [];
    return `
      <div class="grid grid-cols-1 lg:grid-cols-2 gap-3 text-xs">
        <div class="p-3 rounded-xl tf-surface-2 space-y-2">
          <div class="flex items-center justify-between">
            <span class="font-bold">Antrean Sinyal Aktif (${q.length}/2)</span>
            <span class="text-[10px] tf-text-muted">Maks 1 BUY &amp; 1 SELL</span>
          </div>
          ${q.length === 0 ? '<div class="tf-text-muted">Antrean sinyal kosong.</div>' : q.slice(0, 8).map((s) => `<div class="flex items-center justify-between gap-2 py-1.5 border-b tf-border last:border-0">
            <div><span class="font-bold ${String(s.order_type).includes('BUY') ? 'text-emerald-400' : 'text-amber-400'}">${esc(s.order_type)}</span> <span class="font-mono-num">@ ${Number(s.entry_price || 0).toFixed(2)}</span></div>
            <div class="flex items-center gap-1.5">
              <span class="px-2 py-0.5 rounded bg-slate-700 text-[10px] font-bold">${esc(s.status)}</span>
              <button type="button" onclick="cancelQueuedSignal('${esc(s.id)}')" title="Batalkan sinyal" class="px-1.5 py-0.5 rounded bg-rose-500/15 hover:bg-rose-500/30 text-rose-400 text-[10px] font-bold cursor-pointer"><i class="bi bi-x-lg"></i></button>
            </div>
          </div>`).join('')}
        </div>
        <div class="p-3 rounded-xl tf-surface-2 space-y-2">
          <div class="font-bold">Riwayat Execution ACK (${acks.length})</div>
          ${acks.length === 0 ? '<div class="tf-text-muted">Belum ada ACK dari EA.</div>' : acks.slice(0, 8).map((a) => `<div class="flex items-center justify-between py-1.5 border-b tf-border last:border-0">
            <div><span class="font-mono-num font-bold">#${esc(a.ticket || '-')}</span> <span>${esc(a.order_type)}</span></div>
            <span class="px-2 py-0.5 rounded ${String(a.status).includes('FAIL') ? 'bg-rose-500/20 text-rose-400' : 'bg-emerald-500/20 text-emerald-400'} text-[10px] font-bold">${esc(a.status)}</span>
          </div>`).join('')}
        </div>
      </div>`;
  }

  // SMART RECOVERY TAB
  const lastOpenIdx = computeLastOpenBarIndex(candles, positions);
  return `
    <div class="space-y-3 text-xs">
      <div class="p-3.5 rounded-xl border ${isRecMode ? 'border-amber-500 bg-amber-500/10' : 'border-amber-500/35 bg-amber-500/5'} space-y-2.5">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div class="font-heading font-bold text-amber-400 flex items-center gap-1.5">
              <i class="bi bi-life-preserver"></i><span>Smart Recovery Floating Auto-Sync (${esc(acc.platform)} #${esc(acc.login)})</span>
            </div>
            <p class="tf-text-muted mt-0.5">Sedot posisi aktif &amp; floating ke chart, jalankan Smart Recovery untuk menolong posisi <strong>LUAR TF</strong> hingga tertutup semua — begitu habis (0), akun <strong>otomatis kembali ke Mode Normal</strong>.</p>
          </div>
          <span class="px-2.5 py-1 rounded-lg font-bold ${isRecMode ? 'bg-amber-500 text-slate-950' : 'bg-emerald-500/20 text-emerald-400'}">
            Status: ${isRecMode ? 'RECOVERY AKTIF' : 'MODE NORMAL'}
          </span>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <button type="button" onclick="sedotFloatingToChart()" class="px-3 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white font-bold cursor-pointer">
            <i class="bi bi-arrow-repeat mr-1"></i>Sedot Floating ${esc(acc.platform)}
          </button>
          <button type="button" onclick="toggleSmartRecoveryMode()" class="px-3 py-2 rounded-xl font-bold cursor-pointer ${isRecMode ? 'bg-rose-600 hover:bg-rose-500 text-white' : 'bg-emerald-600 hover:bg-emerald-500 text-white'}">
            <i class="bi ${isRecMode ? 'bi-stop-circle-fill' : 'bi-shield-plus'} mr-1"></i>${isRecMode ? 'Hentikan Smart Recovery' : 'Jalankan Smart Recovery'}
          </button>
          <button type="button" onclick="startRecoveryBacktest()" class="px-3 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-heading font-bold cursor-pointer">
            <i class="bi bi-play-fill mr-1"></i>Backtest Smart Recovery
          </button>
        </div>
      </div>

      <!-- Status Posisi Luar TF vs Penolong TF -->
      <div class="p-3 rounded-xl tf-surface-2 space-y-2">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="font-bold ${extPositions.length > 0 ? 'text-amber-400' : 'text-emerald-400'}">
            <i class="bi ${extPositions.length > 0 ? 'bi-exclamation-triangle-fill' : 'bi-check-circle-fill'} mr-1"></i>
            ${extPositions.length} Posisi LUAR TF • ${tfPositions.length} Posisi PENOLONG TF ${S.recSyncedToChart ? '(Ditampilkan di Chart)' : ''}
          </span>
          <span class="font-mono-num text-[11px] text-amber-400 font-bold">Equity ${esc(acc.platform)}: ${fmtUsd(acc.equity || acc.balance)} • Lot Penolong S6-PRO (Margin Used Flat 2%): ${Number(acc.recommendedLot || 0.01).toFixed(2)} Lot</span>
          <span class="font-mono-num tf-text-muted">Titik Open Terakhir: Bar #${lastOpenIdx} → Sekarang (Bar #${candles.length})</span>
        </div>
        ${positions.length === 0 ? `<div class="tf-text-muted">Tidak ada posisi floating aktif di broker. Mode akun saat ini: <strong>NORMAL</strong>.</div>` : `
          <div class="grid grid-cols-1 md:grid-cols-2 gap-2">
            ${positions.map((p) => `<div class="p-2.5 rounded-lg bg-[var(--bg)] border tf-border flex items-center justify-between font-mono-num">
              <div>
                <span class="px-1.5 py-0.5 rounded text-[9px] font-sans font-bold mr-1 ${p.source === 'EXTERNAL' ? 'bg-amber-500/20 text-amber-400' : 'bg-emerald-500/20 text-emerald-400'}">${p.source === 'EXTERNAL' ? 'LUAR TF' : 'PENOLONG TF'}</span>
                <span class="font-bold">${esc(p.type)} #${esc(p.ticket)}</span> @ ${Number(p.openPrice || 0).toFixed(2)} (${Number(p.volume || 0).toFixed(2)} lot)
              </div>
              <span class="font-bold ${Number(p.profit || 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}">${fmtUsd(p.profit, true)}</span>
            </div>`).join('')}
          </div>
        `}
      </div>

      <!-- KONTROL BACKTEST SMART RECOVERY (HANYA di dalam wilayah Smart Recovery & terkunci dari open terakhir -> sekarang!) -->
      ${S.recBtActive ? `
        <div class="p-3 rounded-xl bg-[var(--bg)] border border-amber-500/50 flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="px-2.5 py-1 rounded-lg bg-amber-500/15 text-amber-400 font-bold"><i class="bi bi-lock-fill mr-1"></i>Terkunci: Open Terakhir (#${S.recStartIdx}) → Sekarang</span>
            <button type="button" onclick="recBtTogglePlay()" class="px-3 py-1.5 rounded-lg font-bold cursor-pointer ${S.recBtPlaying ? 'bg-amber-500 text-slate-950' : 'bg-emerald-600 text-white'}"><i class="bi ${S.recBtPlaying ? 'bi-pause-fill' : 'bi-play-fill'} mr-1"></i>${S.recBtPlaying ? 'Jeda' : 'Start'}</button>
            <button type="button" onclick="recBtStep()" class="px-2.5 py-1.5 rounded-lg tf-surface-2 font-bold cursor-pointer"><i class="bi bi-skip-forward-fill"></i> Step</button>
            <button type="button" onclick="recBtReset()" class="px-2.5 py-1.5 rounded-lg tf-surface-2 font-bold cursor-pointer"><i class="bi bi-arrow-counterclockwise"></i> Ulang Open Terakhir</button>
          </div>
          <div class="flex items-center gap-2">
            <span id="rec-bar-counter" class="px-2.5 py-1 rounded-lg tf-surface-2 font-mono-num font-bold">Bar ${S.recIdx} / ${candles.length}</span>
            <button type="button" onclick="closeRecoveryBacktest()" class="px-2.5 py-1.5 rounded-lg bg-rose-500/15 text-rose-400 font-bold cursor-pointer">Tutup</button>
          </div>
        </div>
      ` : ''}
    </div>`;
}

function computeLastOpenBarIndex(candles, positions) {
  if (!candles.length) return 0;
  let maxOpenTime = 0;
  for (const p of positions) {
    const t = Number(p.openTime || p.time || 0);
    if (t > maxOpenTime) maxOpenTime = t;
  }
  if (maxOpenTime > 0) {
    const idx = candles.findIndex((c) => Number(c.time) >= maxOpenTime);
    if (idx >= 0) return Math.max(1, idx + 1);
  }
  return Math.max(1, candles.length - Math.min(30, Math.floor(candles.length * 0.15)));
}

window.cancelQueuedSignal = async function (signalId) {
  const acc = activeAcc();
  if (!acc || !signalId) return;
  try {
    await api(`/api/v1/accounts/${acc.id}/signals/${encodeURIComponent(signalId)}`, { method: 'DELETE' });
    toast('Sinyal antrean dibatalkan.');
    await renderCurrentPage();
  } catch (err) {
    toast(err.message, true);
  }
};

function clearSeriesList(list) {
  if (!S.lwChart || !list) return;
  while (list.length > 0) {
    const ser = list.pop();
    try { S.lwChart.removeSeries(ser); } catch {}
  }
}

function syncChartOverlays(visibleCandles, snrLevels, btOrders, brokerPositions, isFinished) {
  if (!S.lwChart || !S.lwCandleSeries || !visibleCandles || visibleCandles.length === 0) return;
  if (S.lwDaySep) S.lwDaySep.setCandles(visibleCandles);

  // 1. RENDER GARIS SNR BAKU (Persis ChartComponent.tsx: 3 R terdekat + 3 S terdekat, LineSeries mulai dari startTime!)
  const rLevels = (snrLevels || []).filter((l) => l.type === 'RESISTANCE').slice(0, 3);
  const sLevels = (snrLevels || []).filter((l) => l.type === 'SUPPORT').slice(0, 3);
  const levelsToRender = rLevels.concat(sLevels);

  const snrSig = levelsToRender.map((l) => `${l.id}:${l.basePrice || l.price}`).join('|');
  const lastCandle = visibleCandles[visibleCandles.length - 1];
  const lastTime = Number(lastCandle.time);
  const windowStart = Number(visibleCandles[Math.max(0, visibleCandles.length - 700)].time);

  if (S.lastSnrSig === snrSig && snrSig !== '' && S.lwSnrSeries.length === levelsToRender.length) {
    // Fast-path: extend existing SNR lines to newest candle
    for (let i = 0; i < levelsToRender.length; i++) {
      try { S.lwSnrSeries[i].update({ time: lastTime, value: Number(levelsToRender[i].basePrice || levelsToRender[i].price) }); } catch {}
    }
  } else {
    S.lastSnrSig = snrSig;
    clearSeriesList(S.lwSnrSeries);
    levelsToRender.forEach((lvl) => {
      const val = Number(lvl.basePrice || lvl.price);
      const effStart = Math.max(Number(lvl.startTime) || windowStart, windowStart);
      let pts = visibleCandles.filter((c) => Number(c.time) >= effStart).map((c) => ({ time: Number(c.time), value: val }));
      if (pts.length < 2 && visibleCandles.length >= 2) {
        const prevC = visibleCandles[Math.max(0, visibleCandles.length - Math.min(20, visibleCandles.length))];
        pts = [{ time: Number(prevC.time), value: val }, { time: lastTime, value: val }];
      }
      if (pts.length >= 2) {
        const isClosest = Boolean(lvl.isClosest);
        const isNewest = Boolean(lvl.isNewest);
        const line = S.lwChart.addLineSeries({
          color: isNewest ? '#FBBF24' : (lvl.color || (lvl.type === 'SUPPORT' ? '#00BFA5' : '#FF5252')),
          lineWidth: isNewest ? 3 : 2,
          lineStyle: isClosest || isNewest ? 0 : 2, // 0=Solid, 2=Dashed
          priceLineVisible: false,
          lastValueVisible: true,
          crosshairMarkerVisible: false,
          title: lvl.name || lvl.label || lvl.type,
          autoscaleInfoProvider: () => null,
        });
        line.setData(pts);
        S.lwSnrSeries.push(line);
      }
    });
  }

  // Update badge level SNR count & nearest S1/R1 if present
  const snrBadge = document.getElementById('chart-snr-count');
  if (snrBadge) snrBadge.textContent = `${visibleCandles.length.toLocaleString('id-ID')} Bar • ${levelsToRender.length} Garis SNR`;

  // 2. RENDER GARIS ORDER AKTIF (PENDING / RUNNING + TP + SL) sebagai LineSeries terikat waktu dari entryTime -> candle kini
  clearSeriesList(S.lwOrderSeries);
  const activeBt = (btOrders || []).filter((o) => o.status === 'PENDING' || o.status === 'OPEN');

  activeBt.forEach((order) => {
    const startT = Number(order.entryTime);
    let oCandles = visibleCandles.filter((c) => Number(c.time) >= startT);
    if (oCandles.length < 2 && visibleCandles.length >= 2) oCandles = visibleCandles.slice(-2);
    if (oCandles.length < 2) return;

    const isPending = order.status === 'PENDING';
    const entryColor = isPending ? '#f59e0b' : (order.type === 'BUY' ? '#10b981' : '#ef4444');
    const entryTitle = isPending
      ? `⏳ WAITING ${order.executionType || 'LIMIT'} ${order.type}`
      : `🟢 RUNNING ${order.type} (${(order.floatingPips || 0) >= 0 ? '+' : ''}${order.floatingPips || 0}p)`;

    const entrySer = S.lwChart.addLineSeries({
      color: entryColor,
      lineWidth: 2,
      lineStyle: isPending ? 1 : 0, // 1=Dotted for PENDING, 0=Solid for RUNNING
      priceLineVisible: false,
      lastValueVisible: true,
      crosshairMarkerVisible: false,
      title: entryTitle,
      autoscaleInfoProvider: () => null,
    });
    entrySer.setData(oCandles.map((c) => ({ time: Number(c.time), value: Number(order.entryPrice) })));
    S.lwOrderSeries.push(entrySer);

    if (order.takeProfit) {
      const tpSer = S.lwChart.addLineSeries({
        color: '#10b981',
        lineWidth: 1,
        lineStyle: 2,
        priceLineVisible: false,
        lastValueVisible: true,
        crosshairMarkerVisible: false,
        title: `🎯 TP (${Number(order.takeProfit).toFixed(2)})`,
        autoscaleInfoProvider: () => null,
      });
      tpSer.setData(oCandles.map((c) => ({ time: Number(c.time), value: Number(order.takeProfit) })));
      S.lwOrderSeries.push(tpSer);
    }

    if (order.stopLoss) {
      const slSer = S.lwChart.addLineSeries({
        color: '#ef4444',
        lineWidth: 1,
        lineStyle: 2,
        priceLineVisible: false,
        lastValueVisible: true,
        crosshairMarkerVisible: false,
        title: `🛡️ SL (${Number(order.stopLoss).toFixed(2)})`,
        autoscaleInfoProvider: () => null,
      });
      slSer.setData(oCandles.map((c) => ({ time: Number(c.time), value: Number(order.stopLoss) })));
      S.lwOrderSeries.push(slSer);
    }
  });

  // 3. RENDER MARKERS DI CANDLESTICK: Bekas Entry, Waiting Pending, Running, TP, SL, Cancel/Expired, Smart Recovery!
  // Batasi 250 order terbaru untuk visual marker chart agar LightweightCharts tetap 60 FPS pada 130.000+ bar (2004–2026)!
  const markers = [];
  const markerOrders = (btOrders || []).length > 250 ? btOrders.slice(-250) : (btOrders || []);

  markerOrders.forEach((order) => {
    if (order.status === 'PENDING') {
      markers.push({
        time: Number(order.entryTime),
        position: order.type === 'BUY' ? 'belowBar' : 'aboveBar',
        color: '#f59e0b',
        shape: 'circle',
        text: `⏳ WAIT ${order.type} @ ${Number(order.entryPrice).toFixed(1)}`,
      });
    } else if (order.status === 'OPEN') {
      markers.push({
        time: Number(order.openedAtTime || order.entryTime),
        position: order.type === 'BUY' ? 'belowBar' : 'aboveBar',
        color: order.type === 'BUY' ? '#10b981' : '#ef4444',
        shape: order.type === 'BUY' ? 'arrowUp' : 'arrowDown',
        text: `🟢 RUN ${order.type} @ ${Number(order.entryPrice).toFixed(1)}`,
      });
    } else if (order.status === 'CLOSED_TP' || order.result === 'TP') {
      // Tanda bekas entry + tanda TP hit
      markers.push({
        time: Number(order.openedAtTime || order.entryTime),
        position: order.type === 'BUY' ? 'belowBar' : 'aboveBar',
        color: order.type === 'BUY' ? '#10b981' : '#ef4444',
        shape: order.type === 'BUY' ? 'arrowUp' : 'arrowDown',
        text: `${order.type} @ ${Number(order.entryPrice).toFixed(1)}`,
      });
      if (order.exitTime) {
        markers.push({
          time: Number(order.exitTime),
          position: order.type === 'BUY' ? 'aboveBar' : 'belowBar',
          color: '#10b981',
          shape: 'circle',
          text: `🎯 TP +${order.pips}p`,
        });
      }
    } else if (order.status === 'CLOSED_SL' || order.result === 'SL') {
      // Tanda bekas entry + tanda SL hit
      markers.push({
        time: Number(order.openedAtTime || order.entryTime),
        position: order.type === 'BUY' ? 'belowBar' : 'aboveBar',
        color: order.type === 'BUY' ? '#10b981' : '#ef4444',
        shape: order.type === 'BUY' ? 'arrowUp' : 'arrowDown',
        text: `${order.type} @ ${Number(order.entryPrice).toFixed(1)}`,
      });
      if (order.exitTime) {
        markers.push({
          time: Number(order.exitTime),
          position: order.type === 'BUY' ? 'belowBar' : 'aboveBar',
          color: '#ef4444',
          shape: 'circle',
          text: `🛡️ SL ${order.pips}p`,
        });
      }
    } else if (order.status === 'CLOSED_EXPIRED' || order.result === 'EXPIRED') {
      markers.push({
        time: Number(order.exitTime || order.entryTime),
        position: 'aboveBar',
        color: '#a855f7',
        shape: 'circle',
        text: `⏳ CANCEL 24J (${order.type})`,
      });
    }
  });

  // Smart Recovery Broker Positions on Chart
  if ((S.recSyncedToChart || S.recBtActive) && brokerPositions && brokerPositions.length > 0) {
    brokerPositions.forEach((p) => {
      const price = Number(p.openPrice || p.price_open || 0);
      if (price > 0) {
        const startT = Number(p.openTime || visibleCandles[Math.max(0, visibleCandles.length - 20)].time);
        let pCandles = visibleCandles.filter((c) => Number(c.time) >= startT);
        if (pCandles.length < 2 && visibleCandles.length >= 2) pCandles = visibleCandles.slice(-2);
        if (pCandles.length >= 2) {
          const line = S.lwChart.addLineSeries({
            color: p.source === 'EXTERNAL' ? '#f59e0b' : '#38bdf8',
            lineWidth: 2,
            lineStyle: 0,
            priceLineVisible: false,
            lastValueVisible: true,
            crosshairMarkerVisible: false,
            title: `${p.source === 'EXTERNAL' ? 'LUAR TF' : 'TF'} ${p.type} #${p.ticket} (${fmtUsd(p.profit, true)})`,
            autoscaleInfoProvider: () => null,
          });
          line.setData(pCandles.map((c) => ({ time: Number(c.time), value: price })));
          S.lwOrderSeries.push(line);
        }
        markers.push({
          time: startT,
          position: String(p.type).includes('BUY') ? 'belowBar' : 'aboveBar',
          color: p.source === 'EXTERNAL' ? '#f59e0b' : '#38bdf8',
          shape: String(p.type).includes('BUY') ? 'arrowUp' : 'arrowDown',
          text: `${p.source === 'EXTERNAL' ? 'LUAR TF' : 'TF'} ${p.type} #${p.ticket}`,
        });
      }
    });
  }

  if (isFinished) {
    markers.push({
      time: lastTime,
      position: 'aboveBar',
      color: '#10b981',
      shape: 'circle',
      text: '🏁 AKHIR CANDEL',
    });
  }

  markers.sort((a, b) => a.time - b.time);
  try { S.lwCandleSeries.setMarkers(markers); } catch {}
}

/**
 * DaySeparatorPrimitive — Garis tegak smooth/halus setiap awal hari baru (00:00),
 * TIDAK menggambar garis tegak di candle terakhir!
 */
function createDaySeparatorPrimitive(chart, isDark) {
  let dayStartTimes = [];
  let requestUpdate = null;

  const paneView = {
    zOrder: () => 'bottom',
    renderer: () => ({
      draw(target) {
        if (!dayStartTimes.length) return;
        target.useBitmapCoordinateSpace((scope) => {
          const ctx = scope.context;
          const h = scope.bitmapSize.height;
          const pr = scope.horizontalPixelRatio;
          const ts = chart.timeScale();
          const vis = typeof ts.getVisibleRange === 'function' ? ts.getVisibleRange() : null;
          let lo = 0;
          let hi = dayStartTimes.length - 1;
          if (vis && vis.from !== undefined && vis.to !== undefined) {
            const fromT = Number(vis.from);
            let l = 0, r = dayStartTimes.length - 1;
            while (l < r) {
              const mid = (l + r) >> 1;
              if (dayStartTimes[mid] < fromT) l = mid + 1;
              else r = mid;
            }
            lo = Math.max(0, l - 1);
            const toT = Number(vis.to);
            l = lo; r = dayStartTimes.length - 1;
            while (l < r) {
              const mid = (l + r + 1) >> 1;
              if (dayStartTimes[mid] <= toT) l = mid;
              else r = mid - 1;
            }
            hi = Math.min(dayStartTimes.length - 1, l + 1);
          }
          if (hi - lo > 180) return; // Jangan gambar ratusan garis vertikal rapat saat zoom-out penuh (anti lag!)
          ctx.save();
          ctx.strokeStyle = isDark ? 'rgba(148, 163, 184, 0.14)' : 'rgba(15, 23, 42, 0.09)';
          ctx.lineWidth = Math.max(1, Math.round(pr));
          ctx.setLineDash([Math.round(3 * pr), Math.round(4 * pr)]);
          for (let i = lo; i <= hi; i++) {
            const x = ts.timeToCoordinate(dayStartTimes[i]);
            if (x === null || x < 2 || x > scope.mediaSize.width - 2) continue;
            const bx = Math.round(x * pr) + 0.5;
            ctx.beginPath();
            ctx.moveTo(bx, 0);
            ctx.lineTo(bx, h);
            ctx.stroke();
          }
          ctx.restore();
        });
      },
    }),
  };

  return {
    attached(param) { requestUpdate = param.requestUpdate; },
    detached() { requestUpdate = null; },
    updateAllViews() {},
    paneViews() { return [paneView]; },
    setCandles(candles) {
      const next = [];
      if (candles && candles.length > 2) {
        let prevDay = Math.floor(Number(candles[0].time) / 86400);
        // Loop HANYA sampai candles.length - 2 agar TIDAK PERNAH ada garis tegak di candle akhir!
        for (let i = 1; i < candles.length - 1; i++) {
          const t = Number(candles[i].time);
          const day = Math.floor(t / 86400);
          if (day !== prevDay) {
            next.push(t);
            prevDay = day;
          }
        }
      }
      dayStartTimes = next;
      if (requestUpdate) requestUpdate();
    },
  };
}

function mountBrokerChart(candles, snrLevels, positions) {
  const container = document.getElementById('tf-lw-chart');
  if (!container || typeof LightweightCharts === 'undefined') return;
  container.innerHTML = '';

  const isDark = document.documentElement.getAttribute('data-theme') !== 'light';
  const chart = LightweightCharts.createChart(container, {
    width: container.clientWidth,
    height: container.clientHeight,
    layout: {
      background: { type: 'solid', color: isDark ? '#0b1220' : '#ffffff' },
      textColor: isDark ? '#94a3b8' : '#334155',
    },
    grid: {
      vertLines: { visible: false }, // Matikan garis tegak grid biasa -> diganti garis awal hari yang halus!
      horzLines: { color: isDark ? 'rgba(148,163,184,0.07)' : 'rgba(15,23,42,0.06)' },
    },
    crosshair: {
      vertLine: { visible: true, color: isDark ? 'rgba(148,163,184,0.28)' : 'rgba(15,23,42,0.22)', width: 1, style: 2 },
      horzLine: { visible: true, color: isDark ? 'rgba(148,163,184,0.28)' : 'rgba(15,23,42,0.22)', width: 1, style: 2 },
    },
    timeScale: { timeVisible: true, secondsVisible: false },
    rightPriceScale: { borderColor: isDark ? '#1e293b' : '#e2e8f0' },
  });

  const series = chart.addCandlestickSeries({
    upColor: '#10b981',
    downColor: '#f43f5e',
    borderUpColor: '#10b981',
    borderDownColor: '#f43f5e',
    wickUpColor: '#10b981',
    wickDownColor: '#f43f5e',
  });

  S.lwChart = chart;
  S.lwCandleSeries = series;
  S.lwEmaSeries = null;
  S.lwPriceLines = [];
  S.lwSnrSeries = [];
  S.lwOrderSeries = [];
  S.lwDaySep = null;
  S.lastSnrSig = '';

  // Pasang garis tegak halus setiap awal hari (tanpa garis tegak di candle akhir)
  if (typeof series.attachPrimitive === 'function') {
    const daySep = createDaySeparatorPrimitive(chart, isDark);
    series.attachPrimitive(daySep);
    S.lwDaySep = daySep;
  }

  const sliceEnd = S.recBtActive ? S.recIdx : S.btActive ? S.btIdx : candles.length;
  // Saat Live Chart biasa (bukan backtest), render maks 3.000 bar terbaru di kanvas agar scroll & zoom 60 FPS ringan!
  const maxCanvasBars = S.btActive || S.recBtActive ? 6000 : 3000;
  const sliceStart = Math.max(0, sliceEnd - maxCanvasBars);
  const rawSlice = candles.slice(sliceStart, Math.max(1, sliceEnd));
  const visible = rawSlice.map((c) => ({
    time: Number(c.time),
    open: Number(c.open),
    high: Number(c.high),
    low: Number(c.low),
    close: Number(c.close),
  }));
  series.setData(visible);
  if (S.lwDaySep) S.lwDaySep.setCandles(visible);

  // Pasang garis Tren EMA 200 (hanya pada window kanvas agar tidak lemot di 130k bar!)
  if (window.TFEngine && visible.length >= 2) {
    const emaArr = S.btSnrTracker && S.btSnrTracker.ema200 && S.btSnrTracker.ema200.length >= sliceEnd
      ? S.btSnrTracker.ema200.subarray(sliceStart, sliceEnd)
      : window.TFEngine.computeEma200Series(visible);
    const emaSer = chart.addLineSeries({
      color: 'rgba(129, 140, 248, 0.72)',
      lineWidth: 1.5,
      lineStyle: 0,
      priceLineVisible: false,
      lastValueVisible: true,
      crosshairMarkerVisible: false,
      title: 'EMA 200',
      autoscaleInfoProvider: () => null,
    });
    const emaPts = [];
    for (let i = 0; i < visible.length; i++) {
      emaPts.push({ time: visible[i].time, value: Number(emaArr[i].toFixed(2)) });
    }
    emaSer.setData(emaPts);
    S.lwEmaSeries = emaSer;
  }

  // Hitung SNR secara dinamis untuk visible candles (100% presisi indicators.ts!)
  const dynamicSnr = window.TFEngine
    ? window.TFEngine.calculateSNRLevels(visible)
    : (snrLevels || []);
  S.btDynamicSnr = dynamicSnr;

  syncChartOverlays(visible, dynamicSnr, (S.btActive || S.recBtActive) ? S.btOrders : [], positions || [], S.btActive && S.btIdx >= candles.length);

  // Click directly on chart to pick start candle during Visual Backtest!
  chart.subscribeClick((param) => {
    if (!S.btActive || !param || !param.time) return;
    const clickedTime = Number(param.time);
    const idx = candles.findIndex((c) => Number(c.time) >= clickedTime);
    if (idx >= 25) {
      stopAllTimers();
      S.btStartIdx = idx + 1;
      S.btIdx = idx + 1;
      S.btPickMode = false;
      S.btOrders = [];
      S.btActiveOrders = [];
      S.btRecentSl = [];
      S.btConsecSl = 0;
      S.btGlobalCooldownUntil = 0;
      S.btMonthHasExecuted = new Set();
      S.btRealizedPnl = 0;
      S.btSeq = 1;
      const sStart = Math.max(0, S.btIdx - 6000);
      const sliced = candles.slice(sStart, S.btIdx).map((c) => ({
        time: Number(c.time),
        open: Number(c.open),
        high: Number(c.high),
        low: Number(c.low),
        close: Number(c.close),
      }));
      series.setData(sliced);
      if (S.lwDaySep) S.lwDaySep.setCandles(sliced);
      if (S.lwEmaSeries && S.btSnrTracker && S.btSnrTracker.ema200) {
        const ep = [];
        for (let i = 0; i < sliced.length; i++) ep.push({ time: sliced[i].time, value: Number(S.btSnrTracker.ema200[sStart + i].toFixed(2)) });
        S.lwEmaSeries.setData(ep);
      }
      S.lastSnrSig = '';
      S.btDynamicSnr = window.TFEngine ? window.TFEngine.calculateSNRLevels(sliced) : [];
      syncChartOverlays(sliced, S.btDynamicSnr, S.btOrders, S.execution?.positions || [], false);
      updateBtUi();
      toast(`Start candle dipilih: Bar #${S.btIdx} (${new Date(clickedTime * 1000).toLocaleString('id-ID')})`);
    }
  });

  chart.timeScale().fitContent();

  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => {
      if (S.lwChart && container.clientWidth > 0) {
        S.lwChart.applyOptions({ width: container.clientWidth, height: container.clientHeight });
      }
    });
    ro.observe(container);
  }
}

/* --- Visual Backtest Controls (Chart & Posisi) — Equity MT4/MT5 + Lot Margin Used 3% Dinamis O(1) --- */
function getBtCurrentEquityAndLot() {
  const acc = activeAcc();
  const baseEq = Number(S.btStartEquity || acc?.equity || acc?.balance || 10000);
  const lev = Number(S.btLeverage || acc?.leverage || 100);
  const realized = Number(S.btRealizedPnl || 0);
  const floating = (S.btActiveOrders || [])
    .filter((o) => o.status === 'OPEN')
    .reduce((s, o) => s + Number(o.floatingPnl || 0), 0);
  const equity = Math.max(0, Number((baseEq + realized + floating).toFixed(2)));
  const lot = window.TFEngine ? window.TFEngine.calculateMarginUsedLot(equity, lev, 2.0) : Number(acc?.recommendedLot || 0.2);
  const marginUsed = Number((equity * 0.02).toFixed(2));
  return { baseEq, equity, realized, floating, lev, lot, marginUsed };
}

function renderBtHudInner() {
  const acc = activeAcc();
  const all = S.btOrders || [];
  const pending = all.filter((o) => o.status === 'PENDING').length;
  const running = all.filter((o) => o.status === 'OPEN').length;
  const tp = all.filter((o) => o.status === 'CLOSED_TP').length;
  const sl = all.filter((o) => o.status === 'CLOSED_SL').length;
  const cancel = all.filter((o) => o.status === 'CLOSED_EXPIRED').length;
  const decidedList = all.filter((o) => o.status === 'CLOSED_TP' || o.status === 'CLOSED_SL');
  const decided = decidedList.length;
  const wr = decided ? ((tp / decided) * 100).toFixed(1) : '0.0';
  const netPips = decidedList.reduce((s, o) => s + Number(o.pips || 0), 0);
  const rrSource = decidedList.length > 0 ? decidedList : all;
  const avgRrVal = rrSource.length > 0
    ? rrSource.reduce((s, o) => {
        const risk = Math.abs(Number(o.entryPrice || 0) - Number(o.stopLoss || 0));
        const rew = Math.abs(Number(o.takeProfit || 0) - Number(o.entryPrice || 0));
        return s + (risk > 0 && rew > 0 ? rew / risk : Number(o.rrRatio || 1.5));
      }, 0) / rrSource.length
    : 0;
  const avgRrStr = avgRrVal > 0 ? `1:${avgRrVal.toFixed(2)}` : '-';
  const eq = getBtCurrentEquityAndLot();
  const netUsd = Number((eq.realized + eq.floating).toFixed(2));
  const netPct = eq.baseEq > 0 ? (netUsd / eq.baseEq) * 100 : 0;

  let runEq = eq.baseEq;
  let peakEq = eq.baseEq;
  let maxDdPct = 0;
  let runPips = 0;
  let peakPips = 0;
  let maxDdPips = 0;
  for (let i = 0; i < decidedList.length; i++) {
    const o = decidedList[i];
    runEq += Number(o.pnl || 0);
    if (runEq > peakEq) peakEq = runEq;
    const dPct = peakEq > 0 ? ((peakEq - runEq) / peakEq) * 100 : 0;
    if (dPct > maxDdPct) maxDdPct = dPct;
    runPips += Number(o.pips || 0);
    if (runPips > peakPips) peakPips = runPips;
    if (peakPips - runPips > maxDdPips) maxDdPips = peakPips - runPips;
  }
  if (eq.equity < peakEq && peakEq > 0) {
    const fPct = ((peakEq - eq.equity) / peakEq) * 100;
    if (fPct > maxDdPct) maxDdPct = fPct;
  }

  return `
    <div>
      <div class="tf-text-muted text-[10px]">Equity ${esc(acc?.platform || 'MT')} (Awal ${fmtUsd(eq.baseEq)})</div>
      <div class="font-mono-num font-bold text-sm ${netUsd >= 0 ? 'text-emerald-400' : 'text-rose-400'}">${fmtUsd(eq.equity)}</div>
    </div>
    <div>
      <div class="tf-text-muted text-[10px]">Lot Margin Used Flat 2% (1:${eq.lev})</div>
      <div class="font-mono-num font-bold text-sm text-amber-400">${eq.lot.toFixed(2)} Lot <span class="text-[10px] tf-text-muted">(${fmtUsd(eq.marginUsed)})</span></div>
    </div>
    <div><div class="tf-text-muted text-[10px]">Pending / Running</div><div class="font-mono-num font-bold text-sm"><span class="text-amber-400">${pending}</span> / <span class="text-sky-400">${running}</span></div></div>
    <div><div class="tf-text-muted text-[10px]">TP / SL / Cancel 24J</div><div class="font-mono-num font-bold text-sm"><span class="text-emerald-400">${tp}</span> / <span class="text-rose-400">${sl}</span> / <span class="text-purple-400">${cancel}</span></div></div>
    <div><div class="tf-text-muted text-[10px]">Rata-rata R:R</div><div class="font-mono-num font-bold text-sm text-amber-400">${avgRrStr}</div></div>
    <div><div class="tf-text-muted text-[10px]">Win Rate &amp; Net Pips</div><div class="font-mono-num font-bold text-sm"><span class="text-emerald-400">${wr}%</span> <span class="${netPips >= 0 ? 'text-sky-400' : 'text-rose-400'}">(${fmtPips(netPips)})</span></div></div>
    <div><div class="tf-text-muted text-[10px]">Max Drawdown</div><div class="font-mono-num font-bold text-sm text-rose-400">-${maxDdPct.toFixed(2)}% <span class="text-[10px] tf-text-muted">(-${Math.round(maxDdPips)}p)</span></div></div>
    <div><div class="tf-text-muted text-[10px]">Profit / Loss Bersih</div><div class="font-mono-num font-bold text-sm ${netUsd >= 0 ? 'text-emerald-400' : 'text-rose-400'}">${fmtUsd(netUsd, true)} <span class="text-[10px] tf-text-muted">(${netPct >= 0 ? '+' : ''}${netPct.toFixed(1)}%)</span></div></div>`;
}

function makeBtTradeFingerprint(t) {
  const dir = String(t.type || 'BUY').toUpperCase().includes('SELL') ? 'SELL' : 'BUY';
  const dt =
    t.entryTime && Number(t.entryTime) > 946684800
      ? new Date(Number(t.entryTime) * 1000).toISOString().replace('T', ' ').slice(0, 16)
      : String(t.entryDate || '').trim().slice(0, 16);
  const entry = Number(t.entryPrice || 0).toFixed(2);
  const sl = Number(t.stopLoss || 0).toFixed(2);
  const tp = Number(t.takeProfit || 0).toFixed(2);
  return `${dir}|${dt}|${entry}|${sl}|${tp}`;
}

function makeBtActiveSigKey(o) {
  const dir = String(o.type || o.order_type || 'BUY').toUpperCase().includes('SELL') ? 'SELL' : 'BUY';
  return `${dir}|${Number(o.entryPrice ?? o.entry_price ?? 0).toFixed(2)}|${Number(o.stopLoss ?? o.stop_loss ?? 0).toFixed(2)}|${Number(o.takeProfit ?? o.take_profit ?? 0).toFixed(2)}`;
}

function isBtOrderAlreadyInJournal(o) {
  const st = String(o.status || '');
  if (st === 'CLOSED_TP' || st === 'CLOSED_SL' || st === 'CLOSED_EXPIRED') {
    return S.btExistingKeys && S.btExistingKeys.has(makeBtTradeFingerprint(o));
  }
  if (st === 'PENDING' || st === 'OPEN') {
    return S.btExistingActiveKeys && S.btExistingActiveKeys.has(makeBtActiveSigKey(o));
  }
  return false;
}

function getBtNewCounts() {
  const all = S.btOrders || [];
  let newClosed = 0;
  let dupClosed = 0;
  let newActive = 0;
  let dupActive = 0;
  for (const o of all) {
    const st = String(o.status || '');
    const exists = isBtOrderAlreadyInJournal(o);
    if (st === 'CLOSED_TP' || st === 'CLOSED_SL' || st === 'CLOSED_EXPIRED') {
      if (exists) dupClosed++;
      else newClosed++;
    } else if (st === 'PENDING' || st === 'OPEN') {
      if (exists) dupActive++;
      else newActive++;
    }
  }
  return { total: all.length, newClosed, dupClosed, newActive, dupActive, hasNew: newClosed > 0 || newActive > 0 };
}

function renderBtSaveButtonHtml() {
  const c = getBtNewCounts();
  if (c.total === 0) {
    return `<button type="button" id="btn-save-bt" disabled class="px-3 py-1.5 rounded-lg bg-slate-700/70 text-slate-400 text-xs font-bold cursor-not-allowed"><i class="bi bi-check2-circle mr-1"></i>Simpan &amp; Lanjut Live</button>`;
  }
  if (!c.hasNew) {
    return `<button type="button" id="btn-save-bt" disabled title="Semua posisi hasil backtest sudah tersimpan di Jurnal Transaksi (anti duplikat)" class="px-3 py-1.5 rounded-lg bg-slate-700/80 text-slate-400 border tf-border text-xs font-bold cursor-not-allowed"><i class="bi bi-check-all mr-1"></i>Sudah Ada Semua di Jurnal</button>`;
  }
  const parts = [];
  if (c.newClosed > 0) parts.push(`${c.newClosed} Baru`);
  if (c.newActive > 0) parts.push(`${c.newActive} Aktif`);
  return `<button type="button" id="btn-save-bt" onclick="saveVisualBacktest()" class="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold cursor-pointer"><i class="bi bi-check2-circle mr-1"></i>Simpan (${parts.join(' + ')}) &amp; Lanjut Live</button>`;
}

function updateBtSaveButtonVisual() {
  const btn = document.getElementById('btn-save-bt');
  if (!btn) return;
  const wrap = document.createElement('div');
  wrap.innerHTML = renderBtSaveButtonHtml();
  const next = wrap.firstElementChild;
  if (next) btn.replaceWith(next);
}

function renderBtOrdersLogInner() {
  const all = (S.btOrders || []).slice().reverse();
  if (all.length === 0) {
    return '<div class="tf-text-muted text-center py-3 text-xs">Tekan <strong>Start</strong> atau <strong>Step</strong> untuk melihat entri valid sesuai aturan paten H1 dengan Lot Margin Used 2%.</div>';
  }
  const counts = getBtNewCounts();
  const summaryBar = `<div class="flex flex-wrap items-center justify-between gap-2 pb-2 mb-1 border-b tf-border text-[11px] font-sans">
    <div class="flex flex-wrap items-center gap-2">
      <span class="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-400 font-bold">✨ Baru: ${counts.newClosed + counts.newActive}</span>
      <span class="px-2 py-0.5 rounded tf-surface-2 tf-text-muted font-bold">✓ Sudah di Jurnal / Aktif: ${counts.dupClosed + counts.dupActive}</span>
    </div>
    <span class="tf-text-muted">${counts.hasNew ? 'Hanya transaksi berlabel BARU yang akan disimpan (anti duplikat).' : 'Semua data sudah tersimpan di Jurnal — tombol Simpan dinonaktifkan.'}</span>
  </div>`;

  const rowsHtml = all.slice(0, 60).map((o) => {
    const dt = o.entryTime ? new Date(Number(o.entryTime) * 1000).toISOString().replace('T', ' ').slice(0, 16) : '-';
    const alreadySaved = isBtOrderAlreadyInJournal(o);
    const syncBadge = alreadySaved
      ? '<span class="px-1.5 py-0.5 rounded bg-slate-700/80 text-slate-300 font-sans font-bold text-[9px]">✓ DI JURNAL</span>'
      : '<span class="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 font-sans font-bold text-[9px]">✨ BARU</span>';
    let badge = '';
    let pipsCell = '<span class="tf-text-muted">-</span>';
    let pnlCell = '<span class="tf-text-muted">-</span>';
    if (o.status === 'PENDING') {
      badge = '<span class="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-400 font-sans font-bold text-[10px]">⏳ WAITING</span>';
    } else if (o.status === 'OPEN') {
      badge = '<span class="px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-400 font-sans font-bold text-[10px]">🟢 RUNNING</span>';
      pipsCell = `<span class="font-bold ${(o.floatingPips || 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}">${fmtPips(o.floatingPips || 0)}</span>`;
      pnlCell = `<span class="font-bold ${(o.floatingPnl || 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}">${fmtUsd(o.floatingPnl || 0, true)}</span>`;
    } else if (o.status === 'CLOSED_TP') {
      badge = '<span class="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-400 font-sans font-bold text-[10px]">🎯 TP HIT</span>';
      pipsCell = `<span class="font-bold text-emerald-400">${fmtPips(o.pips)}</span>`;
      pnlCell = `<span class="font-bold text-emerald-400">${fmtUsd(o.pnl, true)}</span>`;
    } else if (o.status === 'CLOSED_SL') {
      badge = '<span class="px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-400 font-sans font-bold text-[10px]">🛡️ SL HIT</span>';
      pipsCell = `<span class="font-bold text-rose-400">${fmtPips(o.pips)}</span>`;
      pnlCell = `<span class="font-bold text-rose-400">${fmtUsd(o.pnl, true)}</span>`;
    } else {
      badge = '<span class="px-1.5 py-0.5 rounded bg-purple-500/20 text-purple-400 font-sans font-bold text-[10px]">⏳ CANCEL 24J</span>';
      pipsCell = '<span class="tf-text-muted">0p</span>';
      pnlCell = '<span class="tf-text-muted">$0.00</span>';
    }
    const gradeBadge = o.setupGrade === 'A+'
      ? '<span class="ml-1 px-1 py-0.5 rounded bg-amber-500/20 text-amber-300 font-sans font-extrabold text-[9px]">L1 A+</span>'
      : o.setupGrade === 'L2'
      ? '<span class="ml-1 px-1 py-0.5 rounded bg-emerald-500/20 text-emerald-300 font-sans font-extrabold text-[9px]">L2</span>'
      : o.setupGrade === 'L3'
      ? '<span class="ml-1 px-1 py-0.5 rounded bg-purple-500/20 text-purple-300 font-sans font-extrabold text-[9px]">L3</span>'
      : '<span class="ml-1 px-1 py-0.5 rounded bg-sky-500/15 text-sky-300 font-sans font-bold text-[9px]">L1</span>';
    return `<tr class="hover:bg-[var(--surface-2)]/50 ${alreadySaved ? 'opacity-70' : ''}">
      <td class="py-1.5 pr-2 tf-text-muted">${o.no}</td>
      <td class="py-1.5 pr-2 whitespace-nowrap">${dt}</td>
      <td class="py-1.5 pr-2 whitespace-nowrap">${badge} ${syncBadge}</td>
      <td class="py-1.5 pr-2 font-bold ${o.type === 'BUY' ? 'text-emerald-400' : 'text-rose-400'}">${o.type}</td>
      <td class="py-1.5 pr-2 text-amber-400 font-bold whitespace-nowrap">${Number(o.lot || 0.01).toFixed(2)}${gradeBadge}</td>
      <td class="py-1.5 pr-2">${Number(o.entryPrice).toFixed(2)}</td>
      <td class="py-1.5 pr-2 text-rose-400">${Number(o.stopLoss).toFixed(2)}</td>
      <td class="py-1.5 pr-2 text-emerald-400">${Number(o.takeProfit).toFixed(2)}</td>
      <td class="py-1.5 pr-2 font-sans text-[11px] truncate max-w-[160px]" title="${esc(o.patternLabel || '')} • ${esc(o.sessionName || '')}">${esc(o.snrLevelName || 'SNR')} <span class="tf-text-muted">(${esc(o.patternLabel || 'SOP')}${o.sessionName ? ' • ' + esc(o.sessionName) : ''})</span></td>
      <td class="py-1.5 pr-2 text-right">1:${o.rrRatio || '-'}</td>
      <td class="py-1.5 pr-2 text-right">${pipsCell}</td>
      <td class="py-1.5 text-right">${pnlCell}</td>
    </tr>`;
  }).join('');

  return `${summaryBar}<table class="w-full text-[11px] text-left font-mono-num">
    <thead class="sticky top-0 bg-[var(--surface)] border-b tf-border tf-text-muted font-sans">
      <tr>
        <th class="py-1.5 pr-2">#</th>
        <th class="py-1.5 pr-2">Waktu</th>
        <th class="py-1.5 pr-2">Status &amp; Sinkron</th>
        <th class="py-1.5 pr-2">Arah</th>
        <th class="py-1.5 pr-2">Lot 2%</th>
        <th class="py-1.5 pr-2">Entry</th>
        <th class="py-1.5 pr-2">SL</th>
        <th class="py-1.5 pr-2">TP</th>
        <th class="py-1.5 pr-2">Level SNR</th>
        <th class="py-1.5 pr-2 text-right">RR</th>
        <th class="py-1.5 pr-2 text-right">Pips</th>
        <th class="py-1.5 text-right">Est. PnL</th>
      </tr>
    </thead>
    <tbody class="divide-y tf-border">${rowsHtml}</tbody>
  </table>`;
}

function renderBtCalendarMatrixInner() {
  const closed = (S.btOrders || []).filter((o) => o.status === 'CLOSED_TP' || o.status === 'CLOSED_SL');
  if (!closed.length) {
    return '<div class="tf-text-muted text-center py-6 text-xs">Belum ada transaksi TP/SL. Tekan <strong>Start</strong> atau <strong>Akhir</strong> untuk melihat rekapan matriks bulanan.</div>';
  }
  const yearMap = new Map();
  const totals = new Array(12).fill(0);
  const hasMonthTotal = new Array(12).fill(false);
  let grandTotal = 0;

  for (let i = 0; i < closed.length; i++) {
    const o = closed[i];
    const t = Number(o.entryTime || 0);
    if (!t) continue;
    const d = new Date(t * 1000);
    const yr = d.getUTCFullYear();
    const mo = d.getUTCMonth();
    const p = Number(o.pips || 0);
    if (!yearMap.has(yr)) yearMap.set(yr, { year: yr, months: new Array(12).fill(null), ytd: 0 });
    const row = yearMap.get(yr);
    row.months[mo] = (row.months[mo] === null ? 0 : row.months[mo]) + p;
    row.ytd += p;
    totals[mo] += p;
    hasMonthTotal[mo] = true;
    grandTotal += p;
  }

  const rows = Array.from(yearMap.values()).sort((a, b) => a.year - b.year);
  const fmtCell = (val) => {
    if (val === null || val === undefined) return '<td class="py-1.5 px-1.5 text-right tf-text-muted">-</td>';
    const cls = val > 0 ? 'text-emerald-400' : val < 0 ? 'text-rose-400' : 'tf-text-muted';
    return `<td class="py-1.5 px-1.5 text-right font-semibold ${cls}">${val > 0 ? '+' : ''}${val.toFixed(1)}</td>`;
  };

  return `<table class="w-full text-[11px] font-mono-num whitespace-nowrap">
    <thead class="sticky top-0 bg-[var(--surface)] border-b tf-border tf-text-muted font-sans">
      <tr>
        <th class="py-1.5 pr-2 text-left">Thn</th>
        ${MONTHS_ID.map((m) => `<th class="py-1.5 px-1.5 text-right">${m}</th>`).join('')}
        <th class="py-1.5 pl-2 text-right text-amber-400">YTD</th>
      </tr>
    </thead>
    <tbody class="divide-y tf-border">
      ${rows
        .map(
          (r) => `<tr class="hover:bg-[var(--surface-2)]/50">
            <td class="py-1.5 pr-2 font-bold text-slate-200">${r.year}</td>
            ${r.months.map((v) => fmtCell(v)).join('')}
            <td class="py-1.5 pl-2 text-right font-bold ${r.ytd >= 0 ? 'text-emerald-400' : 'text-rose-400'}">${r.ytd > 0 ? '+' : ''}${r.ytd.toFixed(1)}</td>
          </tr>`
        )
        .join('')}
    </tbody>
    <tfoot class="sticky bottom-0 bg-[var(--surface)] border-t-2 border-amber-500/40 font-bold">
      <tr>
        <td class="py-2 pr-2 text-amber-400 font-sans">TOTAL</td>
        ${totals
          .map((v, idx) =>
            !hasMonthTotal[idx]
              ? '<td class="py-2 px-1.5 text-right tf-text-muted">-</td>'
              : `<td class="py-2 px-1.5 text-right ${v >= 0 ? 'text-emerald-400' : 'text-rose-400'}">${v > 0 ? '+' : ''}${v.toFixed(1)}</td>`
          )
          .join('')}
        <td class="py-2 pl-2 text-right ${grandTotal >= 0 ? 'text-emerald-400' : 'text-rose-400'}">${grandTotal > 0 ? '+' : ''}${grandTotal.toFixed(1)}</td>
      </tr>
    </tfoot>
  </table>`;
}

function updateBtUi() {
  const c = document.getElementById('bt-bar-counter');
  const h = document.getElementById('bt-hud');
  const log = document.getElementById('bt-orders-log');
  const cal = document.getElementById('bt-calendar-matrix');
  const total = S.chartData?.candles?.length || 0;
  if (c) c.textContent = `Bar ${S.btIdx} / ${total}`;
  if (h) h.innerHTML = renderBtHudInner();
  if (log) log.innerHTML = renderBtOrdersLogInner();
  if (cal) cal.innerHTML = renderBtCalendarMatrixInner();
  updateBtSaveButtonVisual();
}

function ensureSnrTracker(allCandles) {
  if (!S.btSnrTracker && window.TFEngine && allCandles && allCandles.length) {
    S.btSnrTracker = window.TFEngine.createFastSnrTracker(allCandles, { maxLookbackBars: 700, pivotLeft: 8, pivotRight: 4 });
    S.btSnrTracker1500 = window.TFEngine.createFastSnrTracker(allCandles, { maxLookbackBars: 1500, pivotLeft: 8, pivotRight: 4, skipIndicators: true });
    S.btSnrTracker350 = window.TFEngine.createFastSnrTracker(allCandles, { maxLookbackBars: 350, pivotLeft: 6, pivotRight: 3, skipIndicators: true });
  }
  return S.btSnrTracker;
}

/**
 * stepBacktestEngine — 100% REAL LIVE PARITY S6 (H2-1 MAX-PRO 3-LAYER • IDENTIK BIT-FOR-BIT DENGAN BACKEND liveStrategyRunner.ts!)
 * - Layer 1 (Sniper 1B-Plus B-MAX, SNR 700): EMA 20/50/200+Slope + Daily EMA480 + RSI 55-78/22-45 + Strong Close >=65% + PinBar/Engulfing + Skip Jumat/12-15 UTC + Risk 3%/A+ 4.5%.
 * - Layer 2 (Mayor Flip Institutional, SNR 1.500): Level Flip RBS/SBR 1500 + Strong Close >=65% + EMA200 + RSI 50-80/20-50 + TP 0.65 ADR + Risk 2.5%.
 * - Layer 3 (Smart Monthly Continuity): HANYA aktif tgl >=10 jika bulan UTC berjalan masih 0 transaksi (SNR 700/350 + fallback EMA20/50 tgl >=16, Risk 1.0%, TP 0.70 ADR) -> 100% bulan terisi!
 */
function stepBacktestEngine(allCandles, endIdx) {
  if (!window.TFEngine || !allCandles || endIdx < 25) return;
  const candle = allCandles[endIdx - 1];
  const prevCandle = allCandles[endIdx - 2];
  if (!S.btMonthHasExecuted) S.btMonthHasExecuted = new Set();

  // 1. Evaluasi HANYA order aktif (maks 3) — O(1), Zero Look-Ahead & Fixed TP/SL tanpa intervensi!
  if (S.btActiveOrders.length > 0) {
    const curEqBefore = getBtCurrentEquityAndLot();
    const evalRes = window.TFEngine.evaluateOrdersOnCandle(S.btActiveOrders, candle, curEqBefore.lot);
    for (let j = 0; j < evalRes.newlyOpened.length; j++) {
      const op = evalRes.newlyOpened[j];
      if (op && op.entryTime) S.btMonthHasExecuted.add(new Date(Number(op.entryTime) * 1000).toISOString().slice(0, 7));
    }
    const nextActive = [];
    for (let i = 0; i < evalRes.updatedOrders.length; i++) {
      const updated = evalRes.updatedOrders[i];
      const idxInAll = updated._idx;
      if (idxInAll !== undefined && S.btOrders[idxInAll]) {
        S.btOrders[idxInAll] = updated;
      }
      if (updated.status === 'PENDING' || updated.status === 'OPEN') {
        nextActive.push(updated);
      } else if (updated.status === 'CLOSED_TP' || updated.status === 'CLOSED_SL') {
        S.btRealizedPnl += Number(updated.pnl || 0);
        if (updated.entryTime) S.btMonthHasExecuted.add(new Date(Number(updated.entryTime) * 1000).toISOString().slice(0, 7));
        if (updated.status === 'CLOSED_TP') {
          S.btConsecSl = 0;
        } else if (updated.status === 'CLOSED_SL') {
          S.btConsecSl = (S.btConsecSl || 0) + 1;
          if (S.btConsecSl >= 2) {
            S.btGlobalCooldownUntil = Math.max(S.btGlobalCooldownUntil || 0, Number(candle.time) + 24 * 3600);
          }
          S.btRecentSl.push({ type: updated.type, price: Number(updated.entryPrice), time: Number(candle.time) });
          if (S.btRecentSl.length > 30) S.btRecentSl.shift();
        }
      }
    }
    S.btActiveOrders = nextActive;
  }

  // 2. Hitung SNR 700 + 1500 (+ 350 khusus jika L3 eligible) via precomputed trackers (O(1) per bar!)
  const buyCount = S.btActiveOrders.filter((o) => o.type === 'BUY').length;
  const sellCount = S.btActiveOrders.filter((o) => o.type === 'SELL').length;
  const hasBuy = buyCount >= 2;
  const hasSell = sellCount >= 2;
  const activeCount = S.btActiveOrders.length;
  const isFinalBar = endIdx >= allCandles.length;
  if ((activeCount >= 3 || (hasBuy && hasSell)) && !isFinalBar) return;

  const tracker = ensureSnrTracker(allCandles);
  const dynamicSnr = tracker ? tracker.getLevelsAt(endIdx) : window.TFEngine.calculateSNRLevels(allCandles.slice(0, endIdx));
  S.btDynamicSnr = dynamicSnr;
  if (activeCount >= 3 || (hasBuy && hasSell)) return;

  const snr1500 = S.btSnrTracker1500 ? S.btSnrTracker1500.getLevelsAt(endIdx) : [];
  const dt = new Date(Number(candle.time) * 1000);
  const curYm = dt.toISOString().slice(0, 7);
  const monthHasExecuted = S.btMonthHasExecuted.has(curYm);
  const snr350 = (!monthHasExecuted && dt.getUTCDate() >= 10 && activeCount === 0 && S.btSnrTracker350)
    ? S.btSnrTracker350.getLevelsAt(endIdx)
    : [];

  const ema480Val = tracker ? tracker.getEma480At(endIdx) : Number(candle.close);
  const ema480Prev24 = tracker ? tracker.getEma480Prev24At(endIdx) : Number(candle.close);
  const ema200Val = tracker ? tracker.getEma200At(endIdx) : Number(candle.close);
  const ema200Prev24 = tracker ? tracker.getEma200Prev24At(endIdx) : Number(candle.close);
  const ema50Val = tracker ? tracker.getEma50At(endIdx) : Number(candle.close);
  const ema50Prev12 = tracker ? tracker.getEma50Prev12At(endIdx) : Number(candle.close);
  const ema20Val = tracker ? tracker.getEma20At(endIdx) : Number(candle.close);
  const rsi14Val = tracker ? tracker.getRsi14At(endIdx) : 50;
  const atr14Val = tracker ? tracker.getAtr14At(endIdx) : 2.5;
  const adr14Val = tracker ? tracker.getAdr14At(endIdx) : 15.0;

  // 3. Evaluasi Sinyal S6 3-Layer (100% identik bit-for-bit dengan backend Live Auto-Entry!)
  const setups = window.TFEngine.evaluateOpsiE3OnClosedCandle({
    candle,
    prevCandle,
    snrLevels: dynamicSnr,
    snrLevels1500: snr1500,
    snrLevels350: snr350,
    monthHasExecuted,
    ema480Val,
    ema480Prev24,
    ema200Val,
    ema200Prev24,
    ema50Val,
    ema50Prev12,
    ema20Val,
    rsi14Val,
    atr14Val,
    adr14Val,
    hasBuy,
    hasSell,
    activeOrders: S.btActiveOrders,
    recentSl: S.btRecentSl,
    globalCooldownUntil: S.btGlobalCooldownUntil || 0,
  });

  if (!setups.length) return;
  const curEq = getBtCurrentEquityAndLot();

  for (let i = 0; i < setups.length; i++) {
    const st = setups[i];
    if (S.btActiveOrders.length >= 3) break;
    const dynLot = curEq.lot; // Margin Used Flat 2% (seragam L1, L2, L3!)
    const tagStr = st.setupGrade === 'A+'
      ? ' [L1 A+]'
      : st.setupGrade === 'L2'
      ? ' [L2]'
      : st.setupGrade === 'L3'
      ? ' [L3]'
      : ' [L1]';
    const ord = {
      _idx: S.btOrders.length,
      id: `bt_${S.btSeq}_${candle.time}`,
      no: S.btSeq++,
      type: st.type,
      executionType: 'LIMIT',
      status: 'PENDING',
      lot: dynLot,
      layer: st.layer || 1,
      setupGrade: st.setupGrade || 'STD',
      riskPercent: 2.0,
      entryPrice: st.entryPrice,
      stopLoss: st.stopLoss,
      takeProfit: st.takeProfit,
      entryTime: candle.time,
      snrLevelName: st.snrLevelName,
      patternLabel: `${st.patternLabel}${tagStr}`,
      sessionName: st.sessionName,
      riskPips: st.riskPips,
      rewardPips: st.rewardPips,
      rrRatio: st.rrRatio,
    };
    S.btOrders.push(ord);
    S.btActiveOrders.push(ord);
  }
}

let _eqSyncTimer = null;
window.btPreviewInternalEquity = function (val) {
  const num = Number(val);
  if (Number.isFinite(num) && num >= 100) {
    S.btInternalStartEquity = num;
    try { localStorage.setItem('tf_internal_bt_equity', String(num)); } catch {}
    if (_eqSyncTimer) clearTimeout(_eqSyncTimer);
    _eqSyncTimer = setTimeout(() => { window.btSyncInternalEquity(num); }, 300);
  }
};

window.btSyncInternalEquity = async function (val) {
  const num = Math.max(100, Number(val) || 10000);
  S.btInternalStartEquity = num;
  try { localStorage.setItem('tf_internal_bt_equity', String(num)); } catch {}
  if (S.internalAccount) {
    S.internalAccount.balance = num;
    S.internalAccount.equity = num;
    S.internalAccount.recommendedLot = window.TFEngine
      ? window.TFEngine.calculateMarginUsedLot(num, S.internalAccount.leverage || 100, 2.0)
      : Number(S.internalAccount.recommendedLot || 0.2);
    renderAccountStripAndSidebar();
    const ordEq = document.getElementById('ord-live-equity');
    const ordMg = document.getElementById('ord-live-margin');
    const ordLot = document.getElementById('ord-lot');
    if (ordEq) ordEq.textContent = `${fmtUsd(num)} (1:${S.internalAccount.leverage || 100})`;
    if (ordMg) ordMg.textContent = `${fmtUsd(num * 0.02)} → ${S.internalAccount.recommendedLot.toFixed(2)} Lot`;
    if (ordLot) ordLot.value = S.internalAccount.recommendedLot.toFixed(2);
  }
  try {
    await api('/api/v1/accounts/acc_internal_sim/execution', {
      method: 'PATCH',
      body: { initialEquity: num },
    });
  } catch {}
};

window.btSetInternalStartEquity = async function (val) {
  const num = Math.max(100, Number(val) || 10000);
  S.btInternalStartEquity = num;
  S.btStartEquity = num;
  try { localStorage.setItem('tf_internal_bt_equity', String(num)); } catch {}
  const inp = document.getElementById('bt-internal-equity-input');
  if (inp) inp.value = String(num);
  await window.btSyncInternalEquity(num);
  if (S.btActive) {
    stopAllTimers();
    const cs = S.chartData?.candles || [];
    S.btIdx = S.btStartIdx || Math.min(cs.length, cs.length >= 205 ? 200 : 25);
    S.btOrders = [];
    S.btActiveOrders = [];
    S.btRecentSl = [];
    S.btConsecSl = 0;
    S.btGlobalCooldownUntil = 0;
    S.btMonthHasExecuted = new Set();
    S.btRealizedPnl = 0;
    S.btSeq = 1;
    if (cs.length >= 25) stepBacktestEngine(cs, S.btIdx);
    renderCurrentPage();
    toast(`Equity awal INTERNAL disamakan ke ${fmtUsd(num)} (Lot Margin Used Flat 2% otomatis menyesuaikan).`);
  }
};

window.openVisualBacktest = async function () {
  stopAllTimers();
  const acc = activeAcc();
  S.recBtActive = false;
  S.btActive = true;
  if (acc?.isInternal) {
    const idleInp = document.getElementById('bt-internal-equity-idle');
    const customEq = Number(idleInp?.value || S.btInternalStartEquity || acc?.equity || acc?.balance || 10000);
    S.btInternalStartEquity = Math.max(100, Number.isFinite(customEq) ? customEq : 10000);
    try { localStorage.setItem('tf_internal_bt_equity', String(S.btInternalStartEquity)); } catch {}
    S.btStartEquity = S.btInternalStartEquity;
    await window.btSyncInternalEquity(S.btStartEquity);
  } else {
    S.btStartEquity = Number(acc?.equity || acc?.balance || 10000);
  }
  S.btLeverage = Number(acc?.leverage || 100);
  S.btExistingKeys = new Set();
  S.btExistingActiveKeys = new Set();

  // Muat sidik jari transaksi Jurnal & sinyal aktif saat ini untuk anti-duplikat real-time!
  if (acc) {
    try {
      const [trRes, exRes] = await Promise.all([
        api(`/api/v1/accounts/${acc.id}/trades`),
        api(`/api/v1/accounts/${acc.id}/execution`),
      ]);
      const existingTrades = trRes.trades || [];
      S.trades = existingTrades;
      existingTrades.forEach((t) => S.btExistingKeys.add(makeBtTradeFingerprint(t)));
      (exRes.signalQueue || [])
        .filter((s) => s.status === 'QUEUED' || s.status === 'SENT')
        .forEach((s) => S.btExistingActiveKeys.add(makeBtActiveSigKey(s)));
    } catch {}
  }

  const cs = S.chartData?.candles || [];
  S.btSnrTracker = null;
  S.btSnrTracker1500 = null;
  S.btSnrTracker350 = null;
  ensureSnrTracker(cs);
  // Mulai dari Bar 200 agar EMA200 sudah matang sejak bar pertama (100% sinkron Live!)
  S.btStartIdx = Math.min(cs.length, cs.length >= 205 ? 200 : 25);
  S.btIdx = S.btStartIdx;
  S.btOrders = [];
  S.btActiveOrders = [];
  S.btRecentSl = [];
  S.btConsecSl = 0;
  S.btGlobalCooldownUntil = 0;
  S.btMonthHasExecuted = new Set();
  S.btRealizedPnl = 0;
  S.btSeq = 1;
  if (cs.length >= 25) stepBacktestEngine(cs, S.btIdx);
  renderCurrentPage();
};

window.closeVisualBacktest = function () {
  stopAllTimers();
  S.btActive = false;
  S.btPickMode = false;
  S.btOrders = [];
  S.btActiveOrders = [];
  S.btRecentSl = [];
  S.btConsecSl = 0;
  S.btGlobalCooldownUntil = 0;
  S.btRealizedPnl = 0;
  toast('Backtest ditutup tanpa menyimpan data ke Jurnal Transaksi.');
  renderCurrentPage();
};

window.btTogglePick = function () {
  S.btPickMode = !S.btPickMode;
  renderCurrentPage();
};

window.btJumpStart = function () {
  stopAllTimers();
  updateBtPlayBtnVisual(false);
  const cs = S.chartData?.candles || [];
  S.btSnrTracker = null;
  S.btSnrTracker1500 = null;
  S.btSnrTracker350 = null;
  ensureSnrTracker(cs);
  S.btIdx = Math.min(cs.length, cs.length >= 205 ? 200 : 25);
  S.btOrders = [];
  S.btActiveOrders = [];
  S.btRecentSl = [];
  S.btConsecSl = 0;
  S.btGlobalCooldownUntil = 0;
  S.btMonthHasExecuted = new Set();
  S.btRealizedPnl = 0;
  S.btSeq = 1;
  stepBacktestEngine(cs, S.btIdx);
  const visible = cs.slice(0, S.btIdx);
  if (S.lwCandleSeries) S.lwCandleSeries.setData(visible);
  if (S.lwEmaSeries && S.btSnrTracker && S.btSnrTracker.ema200) {
    const ep = [];
    for (let i = 0; i < visible.length; i++) ep.push({ time: visible[i].time, value: Number(S.btSnrTracker.ema200[i].toFixed(2)) });
    S.lwEmaSeries.setData(ep);
  }
  S.lastSnrSig = '';
  syncChartOverlays(visible, S.btDynamicSnr, S.btOrders, S.execution?.positions || [], false);
  updateBtUi();
};

window.btJumpEnd = function () {
  stopAllTimers();
  updateBtPlayBtnVisual(false);
  const cs = S.chartData?.candles || [];
  ensureSnrTracker(cs);
  const remaining = cs.length - S.btIdx;

  // Untuk dataset raksasa (> 6.000 bar, mis. 130.974 bar 2004–2026), proses dalam chunk non-blocking agar UI 100% responsif!
  if (remaining > 6000) {
    S.btPlaying = true;
    const chunkRun = () => {
      if (!S.btPlaying) return;
      const chunk = 3500;
      for (let k = 0; k < chunk && S.btIdx < cs.length; k++) {
        S.btIdx++;
        stepBacktestEngine(cs, S.btIdx);
      }
      const cEl = document.getElementById('bt-bar-counter');
      if (cEl) cEl.textContent = `Bar ${S.btIdx.toLocaleString('id-ID')} / ${cs.length.toLocaleString('id-ID')}`;
      const hEl = document.getElementById('bt-hud');
      if (hEl) hEl.innerHTML = renderBtHudInner();
      if (S.btIdx < cs.length) {
        S.btTimer = setTimeout(chunkRun, 0);
      } else {
        S.btPlaying = false;
        const winStart = Math.max(0, cs.length - 6000);
        const tail = cs.slice(winStart);
        if (S.lwCandleSeries) S.lwCandleSeries.setData(tail);
        if (S.lwEmaSeries && S.btSnrTracker && S.btSnrTracker.ema200) {
          const ep = [];
          for (let i = winStart; i < cs.length; i++) ep.push({ time: cs[i].time, value: Number(S.btSnrTracker.ema200[i].toFixed(2)) });
          S.lwEmaSeries.setData(ep);
        }
        S.lastSnrSig = '';
        syncChartOverlays(tail, S.btDynamicSnr, S.btOrders, S.execution?.positions || [], true);
        updateBtUi();
        toast(`Backtest selesai seluruh ${cs.length.toLocaleString('id-ID')} bar H1!`);
      }
    };
    chunkRun();
    return;
  }

  while (S.btIdx < cs.length) {
    S.btIdx++;
    stepBacktestEngine(cs, S.btIdx);
  }
  if (S.lwCandleSeries) S.lwCandleSeries.setData(cs);
  if (S.lwEmaSeries && S.btSnrTracker && S.btSnrTracker.ema200) {
    const ep = [];
    for (let i = 0; i < cs.length; i++) ep.push({ time: cs[i].time, value: Number(S.btSnrTracker.ema200[i].toFixed(2)) });
    S.lwEmaSeries.setData(ep);
  }
  S.lastSnrSig = '';
  syncChartOverlays(cs, S.btDynamicSnr, S.btOrders, S.execution?.positions || [], true);
  updateBtUi();
};

window.btStep = function () {
  const cs = S.chartData?.candles || [];
  if (S.btIdx >= cs.length) {
    stopAllTimers();
    syncChartOverlays(cs, S.btDynamicSnr, S.btOrders, S.execution?.positions || [], true);
    return;
  }
  const c = cs[S.btIdx];
  S.btIdx++;
  stepBacktestEngine(cs, S.btIdx);
  if (S.lwCandleSeries) S.lwCandleSeries.update(c);
  if (S.lwEmaSeries && S.btSnrTracker && S.btSnrTracker.ema200) {
    S.lwEmaSeries.update({ time: Number(c.time), value: Number(S.btSnrTracker.ema200[S.btIdx - 1].toFixed(2)) });
  }
  syncChartOverlays(cs.slice(0, S.btIdx), S.btDynamicSnr, S.btOrders, S.execution?.positions || [], S.btIdx >= cs.length);
  updateBtUi();
};

function updateBtPlayBtnVisual(playing) {
  const btn = document.getElementById('btn-bt-play') || document.querySelector('[onclick="btTogglePlay()"]');
  if (!btn) return;
  if (playing) {
    btn.className = 'px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer bg-amber-500 text-slate-950';
    btn.innerHTML = '<i class="bi bi-pause-fill mr-1"></i>Jeda';
  } else {
    btn.className = 'px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer bg-emerald-600 text-white';
    btn.innerHTML = '<i class="bi bi-play-fill mr-1"></i>Start';
  }
}

function btRunBatchFrame() {
  if (!S.btPlaying) return;
  const cs = S.chartData?.candles || [];
  if (S.btIdx >= cs.length) {
    stopAllTimers();
    syncChartOverlays(cs, S.btDynamicSnr, S.btOrders, S.execution?.positions || [], true);
    updateBtUi();
    updateBtPlayBtnVisual(false);
    toast('Visual Backtest selesai mencapai candle terbaru!');
    return;
  }

  const mult = Math.max(1, Math.min(100, Number(S.btSpeedMult || 10)));
  // Skala adaptif 1x -> 100x: ZERO bar skip! Otomatis lebih kencang untuk dataset raksasa 130k+ bar (2004–2026)
  const scaleBoost = cs.length > 20000 ? 4 : 1;
  const barsPerTick = mult <= 10 ? 1 : mult <= 30 ? Math.round((mult / 4) * scaleBoost) : mult <= 65 ? Math.round(mult * 0.7 * scaleBoost) : Math.round(mult * 1.5 * scaleBoost);
  const delayMs = mult <= 10 ? Math.round(400 / mult) : 16;

  ensureSnrTracker(cs);
  const startB = S.btIdx;
  for (let k = 0; k < barsPerTick && S.btIdx < cs.length; k++) {
    S.btIdx++;
    stepBacktestEngine(cs, S.btIdx);
  }

  const isDone = S.btIdx >= cs.length;
  S.btFrameCount = (S.btFrameCount || 0) + 1;
  if (S.lwCandleSeries) {
    // Incremental O(1) append jauh lebih cepat daripada rebuild full setData() setiap frame!
    const emaArr = S.btSnrTracker && S.btSnrTracker.ema200;
    for (let j = startB; j < S.btIdx; j++) {
      S.lwCandleSeries.update(cs[j]);
      if (S.lwEmaSeries && emaArr && j < emaArr.length) {
        S.lwEmaSeries.update({ time: Number(cs[j].time), value: Number(emaArr[j].toFixed(2)) });
      }
    }
  }

  // Pada kecepatan tinggi (>=50x), render overlay berat setiap 3 frame & selalu penuh di frame akhir (ZERO skip engine!)
  const heavyRefresh = isDone || mult < 50 || (S.btFrameCount % 3 === 0);
  if (heavyRefresh) {
    const visible = cs.slice(0, S.btIdx);
    syncChartOverlays(visible, S.btDynamicSnr, S.btOrders, S.execution?.positions || [], isDone);
    updateBtUi();
  } else {
    const cEl = document.getElementById('bt-bar-counter');
    if (cEl) cEl.textContent = `Bar ${S.btIdx} / ${cs.length}`;
    const hEl = document.getElementById('bt-hud');
    if (hEl) hEl.innerHTML = renderBtHudInner();
  }

  if (isDone) {
    stopAllTimers();
    updateBtPlayBtnVisual(false);
    toast('Visual Backtest selesai mencapai candle terbaru!');
    return;
  }

  if (delayMs <= 18) {
    S.btRafId = requestAnimationFrame(btRunBatchFrame);
  } else {
    S.btTimer = setTimeout(btRunBatchFrame, delayMs);
  }
}

window.btTogglePlay = function () {
  if (S.btPlaying) {
    stopAllTimers();
    updateBtPlayBtnVisual(false);
    return;
  }
  S.btPlaying = true;
  updateBtPlayBtnVisual(true);
  btRunBatchFrame();
};

window.btSetSpeed = function (val) {
  S.btSpeedMult = Math.max(1, Math.min(100, Number(val || 10)));
  const slider = document.getElementById('bt-speed-slider');
  const lbl = document.getElementById('bt-speed-label');
  if (slider) slider.value = String(S.btSpeedMult);
  if (lbl) lbl.textContent = `${S.btSpeedMult}x`;
};

window.btStepSpeed = function (dir) {
  const cur = Number(S.btSpeedMult || 10);
  let delta = 1;
  if (dir > 0) delta = cur < 10 ? 1 : cur < 20 ? 5 : 10;
  else delta = cur <= 10 ? -1 : cur <= 20 ? -5 : -10;
  btSetSpeed(cur + delta);
};

window.saveVisualBacktest = async function () {
  const acc = activeAcc();
  if (!acc) return;
  if (!S.btOrders || S.btOrders.length === 0) {
    toast('Belum ada data backtest untuk disimpan. Jalankan Start / Step dulu.', true);
    return;
  }
  const counts = getBtNewCounts();
  if (!counts.hasNew) {
    toast('Semua data backtest sudah tersimpan di Jurnal Transaksi (tidak ada data baru).', true);
    return;
  }
  stopAllTimers();
  try {
    // Kirim HANYA order baru yang belum ada di Jurnal / antrean aktif
    const newOrdersOnly = S.btOrders.filter((o) => !isBtOrderAlreadyInJournal(o));
    const decided = newOrdersOnly.filter((o) => o.status === 'CLOSED_TP' || o.status === 'CLOSED_SL');
    const eqNow = getBtCurrentEquityAndLot();
    const res = await api(`/api/v1/accounts/${acc.id}/backtest/commit`, {
      method: 'POST',
      body: {
        barsCount: S.btIdx,
        initialCapital: eqNow.baseEq,
        lotSize: eqNow.lot,
        orders: newOrdersOnly,
        metrics: {
          trades: decided.length,
          wins: decided.filter((o) => o.status === 'CLOSED_TP').length,
          losses: decided.filter((o) => o.status === 'CLOSED_SL').length,
          cancelled: newOrdersOnly.filter((o) => o.status === 'CLOSED_EXPIRED').length,
          netPips: decided.reduce((s, t) => s + Number(t.pips || 0), 0),
        },
      },
    });
    S.btActive = false;
    S.btPickMode = false;
    S.btOrders = [];
    await loadAccounts(true);
    toast(
      res.alreadySynced
        ? 'Semua data sudah sinkron di Jurnal Transaksi (0 duplikat).'
        : `Disimpan! ${res.savedTrades} transaksi baru masuk Jurnal Transaksi` +
          (res.skippedExistingTrades > 0 ? ` (${res.skippedExistingTrades} sudah ada dilewati)` : '') +
          (res.continuedSignals > 0 ? ` & ${res.continuedSignals} posisi aktif dilanjutkan otomatis ke live ${acc.platform}!` : '.')
    );
    if (res.continuedSignals > 0) S.chartBottomTab = 'queue';
    await renderCurrentPage();
  } catch (err) {
    toast(err.message, true);
  }
};

/* --- Order & Bottom Tab Actions --- */
window.setOrderDir = function (dir) {
  S.orderDir = dir;
  renderCurrentPage();
};

window.submitOrderSignal = async function (e) {
  e.preventDefault();
  const acc = activeAcc();
  if (!acc) return;
  try {
    await api(`/api/v1/accounts/${acc.id}/signals`, {
      method: 'POST',
      body: {
        orderType: S.orderDir,
        entryPrice: Number(document.getElementById('ord-entry').value),
        stopLoss: Number(document.getElementById('ord-sl').value),
        takeProfit: Number(document.getElementById('ord-tp').value),
        lot: Number(document.getElementById('ord-lot').value),
      },
    });
    toast(`Sinyal ${S.orderDir.replace('_', ' ')} masuk antrean EA ${acc.platform} #${acc.login}!`);
    S.chartBottomTab = 'queue';
    await renderCurrentPage();
  } catch (err) {
    toast(err.message, true);
  }
};

window.setChartBottomTab = function (tab) {
  S.chartBottomTab = tab;
  renderCurrentPage();
};

window.sedotFloatingToChart = async function () {
  S.recSyncedToChart = true;
  await loadAccounts(true);
  toast('Posisi aktif & floating broker berhasil disedot dan dipetakan ke chart!');
  await renderCurrentPage();
};

window.toggleSmartRecoveryMode = async function () {
  const acc = activeAcc();
  if (!acc) return;
  const nextMode = acc.operationMode === 'SMART_RECOVERY' ? 'NORMAL' : 'SMART_RECOVERY';
  try {
    const res = await api(`/api/v1/accounts/${acc.id}/execution`, {
      method: 'PATCH',
      body: { operationMode: nextMode, forceRecoveryMode: nextMode === 'SMART_RECOVERY' },
    });
    await loadAccounts(true);
    toast(
      res.account.operationMode === 'SMART_RECOVERY'
        ? `Smart Recovery AKTIF pada ${acc.platform} #${acc.login}. Otomatis kembali NORMAL saat semua posisi LUAR TF tertutup!`
        : `Akun ${acc.platform} #${acc.login} kembali ke MODE NORMAL.`
    );
    await renderCurrentPage();
  } catch (err) {
    toast(err.message, true);
  }
};

window.startRecoveryBacktest = function () {
  stopAllTimers();
  const acc = activeAcc();
  S.btActive = false;
  S.recSyncedToChart = true;
  S.recBtActive = true;
  S.btStartEquity = Number(acc?.equity || acc?.balance || 10000);
  S.btLeverage = Number(acc?.leverage || 100);
  const candles = S.chartData?.candles || [];
  const positions = S.execution?.positions || [];
  S.recStartIdx = computeLastOpenBarIndex(candles, positions);
  S.recIdx = S.recStartIdx;
  S.btOrders = [];
  S.btActiveOrders = [];
  S.btRecentSl = [];
  S.btConsecSl = 0;
  S.btGlobalCooldownUntil = 0;
  S.btMonthHasExecuted = new Set();
  S.btRealizedPnl = 0;
  S.btSeq = 1;
  if (candles.length >= 25) {
    S.btSnrTracker = null;
    S.btSnrTracker1500 = null;
    S.btSnrTracker350 = null;
    ensureSnrTracker(candles);
    stepBacktestEngine(candles, S.recIdx);
  }
  renderCurrentPage();
};

window.closeRecoveryBacktest = function () {
  stopAllTimers();
  S.recBtActive = false;
  S.btOrders = [];
  renderCurrentPage();
};

window.recBtStep = function () {
  const cs = S.chartData?.candles || [];
  if (S.recIdx >= cs.length) {
    stopAllTimers();
    syncChartOverlays(cs, S.btDynamicSnr, S.btOrders, S.execution?.positions || [], true);
    return;
  }
  const c = cs[S.recIdx];
  S.recIdx++;
  stepBacktestEngine(cs, S.recIdx);
  const visible = cs.slice(0, S.recIdx);
  if (S.lwCandleSeries) S.lwCandleSeries.update(c);
  syncChartOverlays(visible, S.btDynamicSnr, S.btOrders, S.execution?.positions || [], S.recIdx >= cs.length);
  const el = document.getElementById('rec-bar-counter');
  if (el) el.textContent = `Bar ${S.recIdx} / ${cs.length}`;
};

window.recBtReset = function () {
  stopAllTimers();
  const cs = S.chartData?.candles || [];
  S.recIdx = S.recStartIdx;
  S.btOrders = [];
  S.btActiveOrders = [];
  S.btRecentSl = [];
  S.btConsecSl = 0;
  S.btGlobalCooldownUntil = 0;
  S.btMonthHasExecuted = new Set();
  S.btRealizedPnl = 0;
  S.btSeq = 1;
  stepBacktestEngine(cs, S.recIdx);
  const visible = cs.slice(0, S.recIdx);
  if (S.lwCandleSeries) S.lwCandleSeries.setData(visible);
  S.lastSnrSig = '';
  syncChartOverlays(visible, S.btDynamicSnr, S.btOrders, S.execution?.positions || [], false);
  const el = document.getElementById('rec-bar-counter');
  if (el) el.textContent = `Bar ${S.recIdx} / ${cs.length}`;
};

window.recBtTogglePlay = function () {
  if (S.recBtPlaying) {
    stopAllTimers();
    renderCurrentPage();
    return;
  }
  S.recBtPlaying = true;
  S.recTimer = setInterval(() => {
    const cs = S.chartData?.candles || [];
    if (S.recIdx >= cs.length) {
      stopAllTimers();
      renderCurrentPage();
      toast('Backtest Smart Recovery mencapai candle terbaru!');
      return;
    }
    recBtStep();
  }, S.recBtSpeedMs);
  renderCurrentPage();
};

function getFilteredJournalTrades() {
  const term = String(S.journalSearch || '').toLowerCase().trim();
  const fPer = String(S.journalFilterPeriod || '');
  const fType = String(S.journalFilterType || '');
  const fSnr = String(S.journalFilterSnr || '');
  const fRes = String(S.journalFilterResult || '');
  return (S.trades || []).filter((t) => {
    if (fPer && !String(t.entryDate || '').startsWith(fPer)) return false;
    if (fType && String(t.type || '').toUpperCase() !== fType) return false;
    if (fSnr && String(t.snrLevelName || t.setupName || '-').trim() !== fSnr) return false;
    if (fRes && String(t.result || '').toUpperCase() !== fRes) return false;
    if (term) {
      const hay = `${t.no} ${t.entryDate} ${t.type} ${t.lot} ${t.entryPrice} ${t.stopLoss} ${t.takeProfit} ${t.result} ${t.snrLevelName} ${t.notes}`.toLowerCase();
      if (!hay.includes(term)) return false;
    }
    return true;
  });
}

function renderJournalRowsMarkup(filtered, autoLot) {
  const closed = filtered.filter((t) => t.result === 'TP' || t.result === 'SL');
  const wins = closed.filter((t) => t.result === 'TP').length;
  const fWr = closed.length ? ((wins / closed.length) * 100).toFixed(1) : '0.0';
  const fPips = closed.reduce((s, t) => s + Number(t.pips || 0), 0);
  const fUsd = closed.reduce((s, t) => {
    const u = Number.isFinite(Number(t.pnl)) && Number(t.pnl) !== 0 ? Number(t.pnl) : Number(t.pips || 0) * 10 * Number(t.lot || autoLot);
    return s + u;
  }, 0);

  if (filtered.length === 0) {
    return `<div class="p-6 text-center text-xs tf-text-muted rounded-xl tf-surface-2">Tidak ada transaksi yang cocok dengan filter yang dipilih.</div>`;
  }

  return `
      <!-- Ringkasan Cepat Hasil Filter -->
      <div class="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono-num px-2.5 py-1.5 rounded-xl tf-surface-2">
        <span>Menampilkan <strong>${filtered.length}</strong> dari <strong>${S.trades.length}</strong> baris</span>
        <div class="flex flex-wrap items-center gap-3">
          <span>WR: <strong class="text-emerald-400">${fWr}%</strong> (${wins}/${closed.length})</span>
          <span>Pips: <strong class="${fPips >= 0 ? 'text-emerald-400' : 'text-rose-400'}">${fmtPips(fPips)}</strong></span>
          <span>PnL: <strong class="${fUsd >= 0 ? 'text-emerald-400' : 'text-rose-400'}">${fmtUsd(fUsd, true)}</strong></span>
        </div>
      </div>

      <!-- Desktop Table (9 Kolom termasuk Lot) -->
      <div class="hidden md:block overflow-x-auto max-h-[460px] overflow-y-auto">
        <table class="w-full text-xs text-left">
          <thead class="sticky top-0 bg-[var(--surface)] border-b tf-border tf-text-muted">
            <tr>
              <th class="py-2 pr-2">#</th>
              <th class="py-2 pr-3">Tanggal</th>
              <th class="py-2 pr-3">Tipe</th>
              <th class="py-2 pr-3">Lot</th>
              <th class="py-2 pr-3">Entry / SL / TP</th>
              <th class="py-2 pr-3">Level SNR</th>
              <th class="py-2 pr-3">Hasil</th>
              <th class="py-2 pr-3 text-right">Pips</th>
              <th class="py-2 text-right">PnL ($)</th>
            </tr>
          </thead>
          <tbody class="divide-y tf-border font-mono-num">
            ${filtered.slice(0, 100).map((t) => {
              const tradeLot = Number(t.lot || autoLot);
              const usd = Number.isFinite(Number(t.pnl)) && Number(t.pnl) !== 0 ? Number(t.pnl) : Number(t.pips || 0) * 10 * tradeLot;
              return `<tr class="hover:bg-[var(--surface-2)]/50">
                <td class="py-2 pr-2 tf-text-muted">${esc(t.no)}</td>
                <td class="py-2 pr-3 whitespace-nowrap font-sans">${esc(t.entryDate)}</td>
                <td class="py-2 pr-3 font-bold ${t.type === 'BUY' ? 'text-emerald-400' : 'text-rose-400'}">${esc(t.type)}</td>
                <td class="py-2 pr-3 text-amber-400 font-bold">${tradeLot.toFixed(2)}</td>
                <td class="py-2 pr-3 whitespace-nowrap">${Number(t.entryPrice).toFixed(2)} / ${Number(t.stopLoss).toFixed(2)} / ${Number(t.takeProfit).toFixed(2)}</td>
                <td class="py-2 pr-3 font-sans truncate max-w-[160px]">${esc(t.snrLevelName || t.setupName || '-')}</td>
                <td class="py-2 pr-3"><span class="px-2 py-0.5 rounded font-sans font-bold text-[10px] ${t.result === 'TP' ? 'bg-emerald-500/15 text-emerald-400' : t.result === 'EXPIRED' ? 'bg-purple-500/15 text-purple-400' : 'bg-rose-500/15 text-rose-400'}">${esc(t.result)}</span></td>
                <td class="py-2 pr-3 text-right font-bold ${Number(t.pips) >= 0 ? 'text-emerald-400' : 'text-rose-400'}">${fmtPips(t.pips)}</td>
                <td class="py-2 text-right font-bold ${usd >= 0 ? 'text-emerald-400' : 'text-rose-400'}">${fmtUsd(usd, true)}</td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>

      <!-- Mobile M-Banking List (dengan Lot) -->
      <div class="md:hidden divide-y tf-border">
        ${filtered.slice(0, 50).map((t) => {
          const tradeLot = Number(t.lot || autoLot);
          const usd = Number.isFinite(Number(t.pnl)) && Number(t.pnl) !== 0 ? Number(t.pnl) : Number(t.pips || 0) * 10 * tradeLot;
          return `<div class="py-2.5 flex items-center justify-between gap-2 text-xs">
            <div class="min-w-0">
              <div class="font-bold flex items-center gap-1.5 flex-wrap">
                <span class="${t.type === 'BUY' ? 'text-emerald-400' : 'text-rose-400'}">${esc(t.type)}</span>
                <span class="font-mono-num text-amber-400">${tradeLot.toFixed(2)} Lot</span>
                <span class="font-mono-num">@ ${Number(t.entryPrice).toFixed(2)}</span>
                <span class="px-1.5 py-0.5 rounded text-[9px] ${t.result === 'TP' ? 'bg-emerald-500/15 text-emerald-400' : t.result === 'EXPIRED' ? 'bg-purple-500/15 text-purple-400' : 'bg-rose-500/15 text-rose-400'}">${esc(t.result)}</span>
              </div>
              <div class="text-[11px] tf-text-muted truncate">${esc(t.entryDate)} • ${esc(t.snrLevelName || 'ForgeSNR')}</div>
            </div>
            <div class="text-right font-mono-num shrink-0">
              <div class="font-bold ${Number(t.pips) >= 0 ? 'text-emerald-400' : 'text-rose-400'}">${fmtPips(t.pips)}</div>
              <div class="text-[10px] tf-text-muted">${fmtUsd(usd, true)}</div>
            </div>
          </div>`;
        }).join('')}
      </div>`;
}

window.applyJournalFilter = function (field, val) {
  if (field === 'period') S.journalFilterPeriod = val;
  else if (field === 'type') S.journalFilterType = val;
  else if (field === 'snr') S.journalFilterSnr = val;
  else if (field === 'result') S.journalFilterResult = val;
  else if (field === 'search') S.journalSearch = val;
  else if (field === 'reset') {
    S.journalFilterPeriod = '';
    S.journalFilterType = '';
    S.journalFilterSnr = '';
    S.journalFilterResult = '';
    S.journalSearch = '';
    const ids = ['jf-period', 'jf-type', 'jf-snr', 'jf-result', 'jf-search'];
    ids.forEach((id) => { const el = document.getElementById(id); if (el) el.value = ''; });
  }
  const acc = activeAcc();
  const autoLot = Number(S.stats?.marginUsedLot || acc?.recommendedLot || 0.2);
  const filtered = getFilteredJournalTrades();
  const titleEl = document.getElementById('journal-list-title');
  const wrapEl = document.getElementById('journal-table-wrap');
  const resetBtn = document.getElementById('btn-jf-reset');
  const hasAny = Boolean(S.journalFilterPeriod || S.journalFilterType || S.journalFilterSnr || S.journalFilterResult || S.journalSearch);
  if (titleEl) titleEl.textContent = `Daftar Jurnal Transaksi (${filtered.length} baris)`;
  if (wrapEl) wrapEl.innerHTML = renderJournalRowsMarkup(filtered, autoLot);
  if (resetBtn) resetBtn.classList.toggle('hidden', !hasAny);
};

/* ==================== PAGE 2: JURNAL TRANSAKSI ==================== */
async function renderJournalPage(stage, acc) {
  const [trRes, stRes] = await Promise.all([
    api(`/api/v1/accounts/${acc.id}/trades`),
    api(`/api/v1/accounts/${acc.id}/stats`),
  ]);
  S.trades = trRes.trades || [];
  S.stats = stRes;
  const autoLot = Number(stRes.marginUsedLot || acc.recommendedLot || 0.2);

  // Kumpulkan opsi filter dinamis langsung dari data aktual di tabel!
  const MONTHS_ID = { '01': 'Jan', '02': 'Feb', '03': 'Mar', '04': 'Apr', '05': 'Mei', '06': 'Jun', '07': 'Jul', '08': 'Agu', '09': 'Sep', '10': 'Okt', '11': 'Nov', '12': 'Des' };
  const periodOpts = Array.from(new Set(S.trades.map((t) => String(t.entryDate || '').slice(0, 7)).filter((p) => /^\d{4}-\d{2}$/.test(p)))).sort().reverse();
  const typeOpts = Array.from(new Set(S.trades.map((t) => String(t.type || '').toUpperCase()).filter(Boolean))).sort();
  const snrOpts = Array.from(new Set(S.trades.map((t) => String(t.snrLevelName || t.setupName || '-').trim()).filter(Boolean))).sort();
  const resultOpts = Array.from(new Set(S.trades.map((t) => String(t.result || '').toUpperCase()).filter(Boolean))).sort();

  // Pastikan filter aktif masih valid untuk akun/dataset saat ini
  if (S.journalFilterPeriod && !periodOpts.includes(S.journalFilterPeriod)) S.journalFilterPeriod = '';
  if (S.journalFilterType && !typeOpts.includes(S.journalFilterType)) S.journalFilterType = '';
  if (S.journalFilterSnr && !snrOpts.includes(S.journalFilterSnr)) S.journalFilterSnr = '';
  if (S.journalFilterResult && !resultOpts.includes(S.journalFilterResult)) S.journalFilterResult = '';

  const filtered = getFilteredJournalTrades();
  const hasAnyFilter = Boolean(S.journalFilterPeriod || S.journalFilterType || S.journalFilterSnr || S.journalFilterResult || S.journalSearch);

  const ov = stRes.kpis || {};
  stage.innerHTML = `
    <div class="tf-surface rounded-2xl p-4 space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex flex-wrap items-center gap-2 text-xs">
          <span class="px-2.5 py-1 rounded-xl bg-amber-500/15 text-amber-400 font-bold"><i class="bi bi-lock-fill mr-1"></i>Rule Paten (${esc(acc.platform)} #${esc(acc.login)})</span>
          <span class="px-2.5 py-1 rounded-xl tf-surface-2 font-mono-num font-bold">Total: ${S.trades.length} Trade</span>
          <span class="px-2.5 py-1 rounded-xl bg-emerald-500/15 text-emerald-400 font-mono-num font-bold">WR ${(ov.winRate || 0).toFixed(2)}%</span>
        </div>
        <div class="flex flex-wrap items-center gap-1.5 text-xs">
          <button type="button" onclick="openAddTradeModal()" class="px-3 py-1.5 rounded-xl bg-emerald-600 text-white font-bold cursor-pointer"><i class="bi bi-plus-lg mr-1"></i>Input Manual</button>
          <button type="button" onclick="exportJournalCsv()" class="px-3 py-1.5 rounded-xl tf-surface-2 font-bold cursor-pointer"><i class="bi bi-download mr-1"></i>CSV</button>
          <button type="button" id="btn-reset-journal" onclick="openResetJournalModal()" class="px-3 py-1.5 rounded-xl bg-rose-600/90 hover:bg-rose-500 text-white font-bold cursor-pointer"><i class="bi bi-trash3 mr-1"></i>Reset Data</button>
          <button type="button" onclick="openPage('statistik')" class="px-3 py-1.5 rounded-xl bg-sky-600 text-white font-bold cursor-pointer">Cek Statistik →</button>
        </div>
      </div>

      <!-- Dual Performance Curve Toggle -->
      <div class="flex items-center justify-between gap-2 pt-1">
        <div class="inline-flex p-1 rounded-xl tf-surface-2 text-xs">
          <button type="button" onclick="setJournalChartMode('pips')" class="px-3 py-1 rounded-lg font-bold cursor-pointer ${S.journalChartMode === 'pips' ? 'bg-amber-500 text-slate-950' : 'tf-text-muted'}">Grafik 1: Akumulasi Pips</button>
          <button type="button" onclick="setJournalChartMode('usd')" class="px-3 py-1 rounded-lg font-bold cursor-pointer ${S.journalChartMode === 'usd' ? 'bg-amber-500 text-slate-950' : 'tf-text-muted'}">Grafik 2: Saldo USD</button>
        </div>
        <span class="text-xs font-mono-num font-bold ${(ov.netPips || 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}">${fmtPips(ov.netPips || 0)} • ${fmtUsd(ov.netPnlUsd || 0, true)}</span>
      </div>
      <div class="h-60"><canvas id="chart-journal-curve"></canvas></div>
    </div>

    <!-- Tabel Jurnal Lengkap (Filter Select Instan + Desktop 9 Kolom + Mobile M-Banking List) -->
    <div class="tf-surface rounded-2xl p-4 space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h3 id="journal-list-title" class="font-heading font-bold text-sm">Daftar Jurnal Transaksi (${filtered.length} baris)</h3>
        <button type="button" id="btn-jf-reset" onclick="applyJournalFilter('reset', '')" class="${hasAnyFilter ? '' : 'hidden'} px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-400 text-[11px] font-bold cursor-pointer"><i class="bi bi-x-circle mr-1"></i>Reset Filter</button>
      </div>

      <!-- Bar Filter Select Option Langsung (Sesuai Data Aktual Tabel) -->
      <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2 text-xs">
        <select id="jf-period" onchange="applyJournalFilter('period', this.value)" aria-label="Filter Periode" class="px-2.5 py-1.5 rounded-xl tf-surface-2 border tf-border outline-none focus:border-amber-500 cursor-pointer">
          <option value="">Semua Periode (${periodOpts.length})</option>
          ${periodOpts.map((p) => {
            const [y, m] = p.split('-');
            const lbl = `${MONTHS_ID[m] || m} ${y}`;
            return `<option value="${esc(p)}" ${S.journalFilterPeriod === p ? 'selected' : ''}>${esc(lbl)}</option>`;
          }).join('')}
        </select>

        <select id="jf-type" onchange="applyJournalFilter('type', this.value)" aria-label="Filter Tipe" class="px-2.5 py-1.5 rounded-xl tf-surface-2 border tf-border outline-none focus:border-amber-500 cursor-pointer">
          <option value="">Semua Tipe</option>
          ${typeOpts.map((tp) => `<option value="${esc(tp)}" ${S.journalFilterType === tp ? 'selected' : ''}>${esc(tp)}</option>`).join('')}
        </select>

        <select id="jf-snr" onchange="applyJournalFilter('snr', this.value)" aria-label="Filter Level SNR" class="px-2.5 py-1.5 rounded-xl tf-surface-2 border tf-border outline-none focus:border-amber-500 cursor-pointer">
          <option value="">Semua Level SNR (${snrOpts.length})</option>
          ${snrOpts.map((sn) => `<option value="${esc(sn)}" ${S.journalFilterSnr === sn ? 'selected' : ''}>${esc(sn)}</option>`).join('')}
        </select>

        <select id="jf-result" onchange="applyJournalFilter('result', this.value)" aria-label="Filter Hasil" class="px-2.5 py-1.5 rounded-xl tf-surface-2 border tf-border outline-none focus:border-amber-500 cursor-pointer">
          <option value="">Semua Hasil</option>
          ${resultOpts.map((rs) => `<option value="${esc(rs)}" ${S.journalFilterResult === rs ? 'selected' : ''}>${esc(rs)}</option>`).join('')}
        </select>

        <input id="jf-search" type="search" value="${esc(S.journalSearch)}" oninput="applyJournalFilter('search', this.value)" placeholder="Cari harga, tanggal, SNR..." class="col-span-2 sm:col-span-2 lg:col-span-1 px-3 py-1.5 rounded-xl tf-surface-2 border tf-border text-xs outline-none focus:border-amber-500">
      </div>

      <div id="journal-table-wrap" class="space-y-3">
        ${renderJournalRowsMarkup(filtered, autoLot)}
      </div>
    </div>
  `;

  // Render Journal Performance Curve — Menampilkan TANGGAL di sumbu X + Hover Tooltip angka per tanggal!
  const eq = stRes.equityCurve || [];
  const ctx = document.getElementById('chart-journal-curve');
  if (ctx && typeof Chart !== 'undefined') {
    const isPips = S.journalChartMode === 'pips';
    S.charts.journal = new Chart(ctx, {
      type: 'line',
      data: {
        labels: eq.map((p) => p.label),
        datasets: [
          {
            label: isPips ? 'Akumulasi Pips' : 'Saldo USD',
            data: eq.map((p) => (isPips ? p.cumPips : p.equity)),
            borderColor: '#10b981',
            backgroundColor: 'rgba(16,185,129,0.12)',
            fill: true,
            tension: 0.25,
            pointRadius: 0,
            pointHoverRadius: 5,
            pointHoverBackgroundColor: '#f59e0b',
            pointHoverBorderColor: '#ffffff',
            pointHoverBorderWidth: 2,
            borderWidth: 2,
          },
        ],
      },
      options: {
        animation: false,
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { display: false },
          tooltip: {
            enabled: true,
            backgroundColor: 'rgba(15, 23, 42, 0.95)',
            titleColor: '#f59e0b',
            bodyColor: '#f8fafc',
            borderColor: 'rgba(245, 158, 11, 0.5)',
            borderWidth: 1,
            padding: 10,
            displayColors: false,
            callbacks: {
              title: (items) => {
                const pt = eq[items[0]?.dataIndex ?? 0];
                return pt ? `📅 ${pt.fullDate || pt.label}` : '';
              },
              label: (item) => {
                const pt = eq[item.dataIndex];
                if (!pt) return '';
                const lines = [
                  `Akumulasi Pips: ${fmtPips(pt.cumPips)}`,
                  `Saldo USD: ${fmtUsd(pt.equity)}`,
                ];
                if (pt.result && pt.result !== 'START') {
                  lines.push(`Transaksi (${pt.result}): ${fmtPips(pt.tradePips)} (${fmtUsd(pt.tradeUsd, true)})`);
                }
                return lines;
              },
            },
          },
        },
        scales: {
          x: {
            ticks: { maxTicksLimit: 9, maxRotation: 0, autoSkip: true, color: '#94a3b8', font: { size: 11 } },
            grid: { display: false },
          },
          y: {
            ticks: {
              color: '#94a3b8',
              callback: (v) => (isPips ? `${Number(v).toLocaleString('en-US')}p` : `$${Number(v).toLocaleString('en-US')}`),
            },
            grid: { color: 'rgba(148,163,184,0.1)' },
          },
        },
      },
    });
  }
}

window.setJournalParams = function (m, l) {
  if (m !== null) S.journalModal = Math.max(100, Number(m) || 5000);
  if (l !== null) S.journalLot = Math.max(0.01, Number(l) || 1.9);
  renderCurrentPage();
};

window.setJournalChartMode = function (mode) {
  S.journalChartMode = mode;
  renderCurrentPage();
};

window.submitManualTrade = async function (e) {
  e.preventDefault();
  const acc = activeAcc();
  if (!acc) return;
  try {
    await api(`/api/v1/accounts/${acc.id}/trades`, {
      method: 'POST',
      body: {
        type: document.getElementById('mt-type').value,
        result: document.getElementById('mt-res').value,
        entryPrice: Number(document.getElementById('mt-entry').value),
        stopLoss: Number(document.getElementById('mt-sl').value),
        takeProfit: Number(document.getElementById('mt-tp').value),
        pips: Number(document.getElementById('mt-pips').value),
        entryDate: document.getElementById('mt-date').value,
        lot: Number(acc.recommendedLot || 0.2),
        snrLevelName: document.getElementById('mt-notes').value || 'Manual ForgeSNR',
      },
    });
    closeAddTradeModal();
    await loadAccounts(true);
    toast('Transaksi manual berhasil disimpan ke SQLite!');
    await renderCurrentPage();
  } catch (err) {
    toast(err.message, true);
  }
};

window.exportJournalCsv = function () {
  if (!S.trades.length) return toast('Tidak ada transaksi untuk diekspor.', true);
  const header = 'No,Tanggal,Tipe,Entry,SL,TP,Hasil,Pips,Lot,SNR\n';
  const rows = S.trades.map((t) => `${t.no},"${t.entryDate}",${t.type},${t.entryPrice},${t.stopLoss},${t.takeProfit},${t.result},${t.pips},${t.lot},"${(t.snrLevelName || '').replace(/"/g, '')}"`).join('\n');
  const blob = new Blob([header + rows], { type: 'text/csv;charset=utf-8;' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `tradingforge-jurnal-${activeAcc()?.login || 'data'}.csv`;
  a.click();
  toast('CSV Jurnal berhasil diunduh!');
};

/* ==================== PAGE 3: DASHBOARD STATISTIK (LENGKAP — LOT OTOMATIS MARGIN USED 3%) ==================== */
async function renderStatistikPage(stage, acc) {
  const st = await api(`/api/v1/accounts/${acc.id}/stats`);
  S.stats = st;
  const k = st.kpis || {};
  const base = st.baseline || {};
  const cal = st.calendarMatrix || { rows: [], totals: new Array(12).fill(null), grandTotal: 0 };
  const yearly = st.yearlySummary || [];
  const monthly = st.monthlySummary || [];
  const bySnr = st.snrBreakdown || [];
  const snrComp = st.snrComparison || [];
  const winBreak = st.consecutiveProfitBreakdown || [];
  const lossBreak = st.consecutiveLossBreakdown || [];
  const equityBase = Number(st.equityBase || acc.equity || acc.balance || 10000);
  const autoLot = Number(st.marginUsedLot || acc.recommendedLot || 0.2);

  const showYr = S.statTableView === 'all' || S.statTableView === 'yearly';
  const showCal = S.statTableView === 'all' || S.statTableView === 'monthly';
  const showSnr = S.statTableView === 'all' || S.statTableView === 'snr';
  const pctStr = (v) => `${Number(v || 0) >= 0 ? '+' : ''}${Number(v || 0).toFixed(2)}%`;

  stage.innerHTML = `
    <!-- Pita Rule Paten (Lot & Equity otomatis mengikuti Margin Used 3% akun MT4/MT5) -->
    <div class="tf-surface rounded-2xl p-3.5 border-amber-500/40 bg-amber-500/5 flex flex-wrap items-center justify-between gap-3 text-xs">
      <div class="space-y-0.5">
        <div class="font-heading font-bold text-sm flex items-center gap-1.5">
          <i class="bi bi-lock-fill text-amber-400"></i>
          <span>Dashboard Statistik Lengkap (${esc(acc.platform)} #${esc(acc.login)})</span>
        </div>
        <div class="tf-text-muted">Rule Paten <strong>S6-PRO (High-Pips &amp; Loss-Minimized • 100% Bulan Terisi)</strong> (Sinkron Live = Backtest = Smart Recovery): <strong>L1 Sniper SNR 700 + L1B Impulsive Pullback EMA20</strong> (≥0.35 ADR • Body ≥40% • EMA 20/50/200+Slope+EMA480) • <strong>L2 Mayor Flip SNR 1.500</strong> (RBS/SBR + EMA200 &amp; EMA50) • <strong>L3 Monthly Continuity</strong> (Tgl ≥10 jika 0 trade/bln) • <strong>Cap SL $30 (300p)</strong> / TP $50 (500p) • <strong>Jeda 24J pasca 2 SL Beruntun</strong> • <strong>Lot Margin Used Flat 2%</strong> (${autoLot.toFixed(2)} Lot) • (${k.validTrades || 0} valid / ${k.totalTrades || 0} total).</div>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <button type="button" onclick="openPage('sop')" class="px-3 py-1.5 rounded-xl tf-surface-2 font-bold cursor-pointer">Aturan Baku →</button>
      </div>
    </div>

    <!-- 1. RINGKASAN UTAMA (4 KARTU VIDEO 4: Total Trade, Probability/WR, Avg R:R, Avg Holding Period) -->
    <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
      <div class="tf-surface rounded-2xl p-4 space-y-1">
        <div class="text-[11px] tf-text-muted font-semibold flex items-center justify-between"><span>Total Trade Valid</span><i class="bi bi-activity text-sky-400"></i></div>
        <div class="font-mono-num font-bold text-2xl">${(k.validTrades || 0).toLocaleString('id-ID')} <span class="text-xs font-normal tf-text-muted">x</span></div>
        <div class="text-[11px] font-mono-num">
          <span class="text-emerald-400 font-bold">${k.winCount || 0} TP</span> •
          <span class="text-rose-400 font-bold">${k.lossCount || 0} SL</span> •
          <span class="text-purple-400">${k.expiredCount || 0} Exp</span>
        </div>
      </div>

      <div class="tf-surface rounded-2xl p-4 space-y-1">
        <div class="text-[11px] tf-text-muted font-semibold flex items-center justify-between"><span>Probability (Win Rate)</span><i class="bi bi-bullseye text-emerald-400"></i></div>
        <div class="font-mono-num font-bold text-2xl text-emerald-400">${(k.winRate || 0).toFixed(2)}%</div>
        <div class="text-[11px] tf-text-muted font-mono-num">Profit Factor: <strong class="text-amber-400">${(k.profitFactor || 0).toFixed(2)}</strong> • Base WR: ${(base.winRate || 0).toFixed(1)}%</div>
      </div>

      <div class="tf-surface rounded-2xl p-4 space-y-1">
        <div class="text-[11px] tf-text-muted font-semibold flex items-center justify-between"><span>Avg. Risk : Reward</span><i class="bi bi-scales text-amber-400"></i></div>
        <div class="font-mono-num font-bold text-2xl text-amber-400">${esc(k.avgRiskToReward || '1:1.5')}</div>
        <div class="text-[11px] tf-text-muted">Rasio Imbal Hasil rata-rata per order</div>
      </div>

      <div class="tf-surface rounded-2xl p-4 space-y-1">
        <div class="text-[11px] tf-text-muted font-semibold flex items-center justify-between"><span>Avg. Holding Period</span><i class="bi bi-clock-history text-purple-400"></i></div>
        <div class="font-mono-num font-bold text-lg sm:text-xl text-sky-400 truncate">${esc(k.avgHoldingPeriodFormatted || '0 Days 00:00:00')}</div>
        <div class="text-[11px] tf-text-muted">~<strong class="text-slate-200">${k.avgHoldingPeriodDays || 0}</strong> hari kalender per posisi</div>
      </div>
    </div>

    <!-- 2. RINGKASAN PROFIT USD (Total Profit, Avg/Trade, Avg/Bulan, Avg/Tahun) -->
    <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
      <div class="tf-surface rounded-2xl p-4 space-y-1 border-emerald-500/25">
        <div class="text-[11px] tf-text-muted font-semibold">Total Profit ($)</div>
        <div class="font-mono-num font-bold text-xl ${(k.netPnlUsd || 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}">${fmtUsd(k.netPnlUsd || 0, true)}</div>
        <div class="text-[11px] font-mono-num font-bold ${(k.totalProfitPercent || 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}">${pctStr(k.totalProfitPercent)} dari Equity ${fmtUsd(equityBase)} (Margin Used Flat 2%)</div>
      </div>
      <div class="tf-surface rounded-2xl p-4 space-y-1">
        <div class="text-[11px] tf-text-muted font-semibold">Avg. Profit / Trade</div>
        <div class="font-mono-num font-bold text-xl ${(k.avgProfitPerTradeUsd || 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}">${fmtUsd(k.avgProfitPerTradeUsd || 0, true)}</div>
        <div class="text-[11px] font-mono-num tf-text-muted">${pctStr(k.avgProfitPerTradePercent)} / transaksi</div>
      </div>
      <div class="tf-surface rounded-2xl p-4 space-y-1">
        <div class="text-[11px] tf-text-muted font-semibold">Avg. Profit / Bulan</div>
        <div class="font-mono-num font-bold text-xl ${(k.avgProfitPerMonthUsd || 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}">${fmtUsd(k.avgProfitPerMonthUsd || 0, true)}</div>
        <div class="text-[11px] font-mono-num tf-text-muted">${pctStr(k.avgProfitPerMonthPercent)} / bulan (${monthly.length} bln)</div>
      </div>
      <div class="tf-surface rounded-2xl p-4 space-y-1">
        <div class="text-[11px] tf-text-muted font-semibold">Avg. Profit / Tahun</div>
        <div class="font-mono-num font-bold text-xl ${(k.avgProfitPerYearUsd || 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}">${fmtUsd(k.avgProfitPerYearUsd || 0, true)}</div>
        <div class="text-[11px] font-mono-num tf-text-muted">${pctStr(k.avgProfitPerYearPercent)} / tahun (${yearly.length} thn)</div>
      </div>
    </div>

    <!-- 3. RINGKASAN PIPS (Total Pips + Max DD, Avg/Trade, Avg/Bulan, Avg/Tahun) -->
    <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
      <div class="tf-surface rounded-2xl p-4 space-y-1">
        <div class="text-[11px] tf-text-muted font-semibold">Total Pips &amp; Max Drawdown</div>
        <div class="font-mono-num font-bold text-xl ${(k.netPips || 0) >= 0 ? 'text-sky-400' : 'text-rose-400'}">${fmtPips(k.netPips || 0)}</div>
        <div class="text-[11px] font-mono-num">Max DD: <strong class="text-rose-400">-${Number(k.maxDrawdownPct || 0).toFixed(2)}%</strong> <span class="tf-text-muted">(-${Math.round(k.maxDrawdownPips || 0)}p / ${fmtUsd(-(k.maxDrawdownUsd || 0))})</span></div>
      </div>
      <div class="tf-surface rounded-2xl p-4 space-y-1">
        <div class="text-[11px] tf-text-muted font-semibold">Avg. Pips / Trade</div>
        <div class="font-mono-num font-bold text-xl ${(k.avgPipsPerTrade || 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}">${fmtPips(k.avgPipsPerTrade || 0)}</div>
        <div class="text-[11px] tf-text-muted">Pips rata-rata per order</div>
      </div>
      <div class="tf-surface rounded-2xl p-4 space-y-1">
        <div class="text-[11px] tf-text-muted font-semibold">Avg. Pips / Bulan</div>
        <div class="font-mono-num font-bold text-xl ${(k.avgPipsPerMonth || 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}">${fmtPips(k.avgPipsPerMonth || 0)}</div>
        <div class="text-[11px] tf-text-muted">Pips rata-rata per bulan</div>
      </div>
      <div class="tf-surface rounded-2xl p-4 space-y-1">
        <div class="text-[11px] tf-text-muted font-semibold">Avg. Pips / Tahun</div>
        <div class="font-mono-num font-bold text-xl ${(k.avgPipsPerYear || 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}">${fmtPips(k.avgPipsPerYear || 0)}</div>
        <div class="text-[11px] tf-text-muted">Pips rata-rata per tahun</div>
      </div>
    </div>

    <!-- 4. CONSECUTIVE PERFORMANCE (RUNTUTAN PROFIT & LOSS BERUNTUN + 2 TABEL BREAKDOWN) -->
    <div class="tf-surface rounded-2xl p-4 space-y-4">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h3 class="font-heading font-bold text-sm flex items-center gap-2"><i class="bi bi-lightning-charge-fill text-amber-400"></i><span>Consecutive Performance (Runtutan Profit &amp; Loss Beruntun)</span></h3>
        <span class="text-[11px] tf-text-muted">Distribusi beruntun dalam ${k.validTrades || 0} data transaksi valid</span>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div class="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-between">
          <div>
            <div class="text-xs font-bold text-emerald-400">Consecutive Profit Maksimal</div>
            <div class="text-[11px] tf-text-muted mt-0.5">Runtutan Take Profit tanpa putus</div>
          </div>
          <div class="text-right font-mono-num">
            <div class="text-2xl font-bold text-emerald-400">${k.maxWinStreak || 0} X</div>
            <div class="text-xs font-bold text-emerald-300">(+${Number(k.maxWinStreakPips || 0).toFixed(1)} Pips)</div>
          </div>
        </div>
        <div class="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 flex items-center justify-between">
          <div>
            <div class="text-xs font-bold text-rose-400">Consecutive Loss Maksimal</div>
            <div class="text-[11px] tf-text-muted mt-0.5">Runtutan Stop Loss tanpa putus</div>
          </div>
          <div class="text-right font-mono-num">
            <div class="text-2xl font-bold text-rose-400">${k.maxLossStreak || 0} X</div>
            <div class="text-xs font-bold text-rose-300">(-${Math.abs(Number(k.maxLossStreakPips || 0)).toFixed(1)} Pips)</div>
          </div>
        </div>
      </div>

      <div class="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
        <div class="p-3 rounded-xl tf-surface-2 space-y-2">
          <div class="font-bold text-emerald-400">Consecutive Profit dalam ${k.validTrades || 0} data trading</div>
          ${winBreak.length === 0 ? '<div class="tf-text-muted">Belum ada runtutan profit ≥ 2X.</div>' : `
            <table class="w-full font-mono-num">
              <thead class="border-b tf-border tf-text-muted font-sans"><tr><th class="py-1.5 text-left">Streak</th><th class="py-1.5 text-center">Kejadian</th><th class="py-1.5 text-right">Total Pips</th><th class="py-1.5 text-right">Est. Profit</th></tr></thead>
              <tbody class="divide-y tf-border">
                ${winBreak.map((w) => `<tr><td class="py-1.5 font-sans font-bold text-emerald-400">${esc(w.streakName)}</td><td class="py-1.5 text-center font-bold">${w.occurrences}x</td><td class="py-1.5 text-right text-emerald-400 font-bold">+${w.totalPips.toFixed(1)}p</td><td class="py-1.5 text-right text-emerald-400">${fmtUsd(w.profitUsd, true)}</td></tr>`).join('')}
              </tbody>
            </table>
          `}
        </div>
        <div class="p-3 rounded-xl tf-surface-2 space-y-2">
          <div class="font-bold text-rose-400">Consecutive Loss dalam ${k.validTrades || 0} data trading</div>
          ${lossBreak.length === 0 ? '<div class="tf-text-muted">Belum ada runtutan loss ≥ 2X.</div>' : `
            <table class="w-full font-mono-num">
              <thead class="border-b tf-border tf-text-muted font-sans"><tr><th class="py-1.5 text-left">Streak</th><th class="py-1.5 text-center">Kejadian</th><th class="py-1.5 text-right">Total Pips</th><th class="py-1.5 text-right">Est. Loss</th></tr></thead>
              <tbody class="divide-y tf-border">
                ${lossBreak.map((l) => `<tr><td class="py-1.5 font-sans font-bold text-rose-400">${esc(l.streakName)}</td><td class="py-1.5 text-center font-bold">${l.occurrences}x</td><td class="py-1.5 text-right text-rose-400 font-bold">-${Math.abs(l.totalPips).toFixed(1)}p</td><td class="py-1.5 text-right text-rose-400">${fmtUsd(-Math.abs(l.profitUsd), true)}</td></tr>`).join('')}
              </tbody>
            </table>
          `}
        </div>
      </div>
    </div>

    <!-- 5. GRAFIK KURVA EKUITAS & NET PIPS BULANAN -->
    <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
      <div class="tf-surface rounded-2xl p-4 space-y-2">
        <div class="font-heading font-bold text-sm">Kurva Ekuitas Saldo USD (${esc(acc.label)})</div>
        <div class="h-56"><canvas id="chart-stat-equity"></canvas></div>
      </div>
      <div class="tf-surface rounded-2xl p-4 space-y-2">
        <div class="font-heading font-bold text-sm">Net Pips Bulanan</div>
        <div class="h-56"><canvas id="chart-stat-monthly"></canvas></div>
      </div>
    </div>

    <!-- 6. VIEW SWITCHER TABEL (Default: Tampilkan Semua Tabel) -->
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex flex-wrap items-center gap-1.5 text-xs">
        <button type="button" onclick="S.statTableView='all'; renderCurrentPage();" class="px-3 py-1.5 rounded-xl font-bold cursor-pointer ${S.statTableView === 'all' ? 'bg-sky-600 text-white' : 'tf-surface-2'}"><i class="bi bi-layers mr-1"></i>Tampilkan Semua Tabel (Default)</button>
        <button type="button" onclick="S.statTableView='yearly'; renderCurrentPage();" class="px-3 py-1.5 rounded-xl font-bold cursor-pointer ${S.statTableView === 'yearly' ? 'bg-sky-600 text-white' : 'tf-surface-2'}"><i class="bi bi-bar-chart mr-1"></i>Rekapan Tahunan</button>
        <button type="button" onclick="S.statTableView='monthly'; renderCurrentPage();" class="px-3 py-1.5 rounded-xl font-bold cursor-pointer ${S.statTableView === 'monthly' ? 'bg-sky-600 text-white' : 'tf-surface-2'}"><i class="bi bi-calendar3 mr-1"></i>Rekapan Bulanan</button>
        <button type="button" onclick="S.statTableView='snr'; renderCurrentPage();" class="px-3 py-1.5 rounded-xl font-bold cursor-pointer ${S.statTableView === 'snr' ? 'bg-sky-600 text-white' : 'tf-surface-2'}"><i class="bi bi-sliders mr-1"></i>Komparasi Parameter</button>
      </div>
      <span class="px-2.5 py-1 rounded-xl bg-emerald-500/15 text-emerald-400 text-xs font-mono-num font-bold">${k.validTrades || 0} / ${k.totalTrades || 0} Transaksi Aktif</span>
    </div>

    ${showYr ? `
      <!-- 7. HASIL REKAPAN TAHUNAN (YEARLY SUMMARY TABLE) -->
      <div class="tf-surface rounded-2xl p-4 space-y-2.5">
        <h3 class="font-heading font-bold text-sm">Hasil Rekapan Tahunan (Yearly Summary)</h3>
        <div class="overflow-x-auto">
          <table class="w-full text-xs text-left font-mono-num">
            <thead class="border-b tf-border tf-text-muted font-sans">
              <tr><th class="py-2 pr-3">Tahun</th><th class="py-2 pr-3 text-center">Total Trade</th><th class="py-2 pr-3 text-center">TP / SL</th><th class="py-2 pr-3 text-center">Win Rate</th><th class="py-2 pr-3 text-right">Hasil Pip</th><th class="py-2 pr-3 text-right">Hasil ($)</th><th class="py-2 text-right">Status</th></tr>
            </thead>
            <tbody class="divide-y tf-border">
              ${yearly.length === 0 ? '<tr><td colspan="7" class="py-4 text-center tf-text-muted font-sans">Belum ada data tahunan.</td></tr>' : yearly.map((y) => `<tr>
                <td class="py-2.5 pr-3 font-bold">Tahun ${y.year}</td>
                <td class="py-2.5 pr-3 text-center font-bold">${y.trades}</td>
                <td class="py-2.5 pr-3 text-center"><span class="text-emerald-400">${y.wins}</span> / <span class="text-rose-400">${y.losses}</span></td>
                <td class="py-2.5 pr-3 text-center text-emerald-400 font-bold">${y.winRate.toFixed(1)}%</td>
                <td class="py-2.5 pr-3 text-right font-bold ${y.netPips >= 0 ? 'text-emerald-400' : 'text-rose-400'}">${fmtPips(y.netPips)}</td>
                <td class="py-2.5 pr-3 text-right font-bold ${y.netPnlUsd >= 0 ? 'text-emerald-400' : 'text-rose-400'}">${fmtUsd(y.netPnlUsd, true)}</td>
                <td class="py-2.5 text-right"><span class="px-2 py-0.5 rounded font-sans text-[10px] font-bold ${y.netPips >= 0 ? 'bg-emerald-500/15 text-emerald-400' : 'bg-rose-500/15 text-rose-400'}">${y.netPips >= 0 ? 'PROFIT' : 'LOSS'}</span></td>
              </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>
    ` : ''}

    ${showCal ? `
      <!-- 8. MATRIKS KINERJA BULANAN PER TAHUN (YEAR × MONTH PIVOT TABLE) -->
      <div id="stats-pivot-matrix-card" class="tf-surface rounded-2xl p-4 space-y-2.5">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 class="font-heading font-bold text-sm">Matriks Kinerja Bulanan per Tahun (Monthly Net Pips Pivot)</h3>
            <p class="text-[11px] tf-text-muted">Distribusi akumulasi pip per bulan kalender Jan–Des beserta YTD dan Grand Total (tahun 4-digit bersih).</p>
          </div>
          <div class="flex flex-wrap items-center gap-2.5">
            <span class="font-mono-num font-bold text-sm text-emerald-400">Grand Total: ${fmtPips(cal.grandTotal || 0)}</span>
            <button type="button" data-no-capture="true" onclick="copyPivotMatrixImage(this, 'stats-pivot-matrix-card', 'TradingForge_Matriks_Pips')" title="Salin gambar tabel penuh ke clipboard (siap paste di WA, Telegram, dll — Desktop & HP)" class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-400 text-xs font-bold cursor-pointer transition">
              <i class="bi bi-image"></i><span>Copy Gambar</span>
            </button>
          </div>
        </div>
        <div class="overflow-x-auto">
          <table class="w-full text-xs font-mono-num">
            <thead class="border-b tf-border tf-text-muted">
              <tr>
                <th class="py-2 pr-3 text-left font-sans">Tahun</th>
                ${MONTHS_ID.map((mo) => `<th class="py-2 px-1.5 text-right font-sans">${mo}</th>`).join('')}
                <th class="py-2 pl-3 text-right font-sans text-amber-400">YTD</th>
              </tr>
            </thead>
            <tbody class="divide-y tf-border">
              ${(cal.rows || []).map((r) => `<tr>
                <td class="py-2.5 pr-3 font-bold">${r.year}</td>
                ${r.months.map((v) => `<td class="py-2.5 px-1.5 text-right ${v === null || v === 0 ? 'tf-text-muted' : v > 0 ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}">${v === null || v === 0 ? '-' : (v > 0 ? '+' : '') + Number(v).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}</td>`).join('')}
                <td class="py-2.5 pl-3 text-right font-bold ${r.ytd >= 0 ? 'text-emerald-400' : 'text-rose-400'}">${(r.ytd >= 0 ? '+' : '') + Number(r.ytd).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}</td>
              </tr>`).join('')}
              <tr class="bg-amber-500/10 font-bold border-t-2 border-amber-500/40">
                <td class="py-2.5 pr-3 font-sans text-amber-400">TOTAL</td>
                ${(cal.totals || []).map((v) => `<td class="py-2.5 px-1.5 text-right ${v === null || v === 0 ? 'tf-text-muted' : v > 0 ? 'text-emerald-400' : 'text-rose-400'}">${v === null || v === 0 ? '-' : (v > 0 ? '+' : '') + Number(v).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}</td>`).join('')}
                <td class="py-2.5 pl-3 text-right text-emerald-400">${(cal.grandTotal >= 0 ? '+' : '') + Number(cal.grandTotal || 0).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- 9. HASIL REKAPAN BULANAN (MONTHLY SUMMARY TABLE) -->
      <div class="tf-surface rounded-2xl p-4 space-y-2.5">
        <h3 class="font-heading font-bold text-sm">Hasil Bulanan (Monthly Summary)</h3>
        <div class="overflow-x-auto max-h-96 overflow-y-auto">
          <table class="w-full text-xs text-left font-mono-num">
            <thead class="sticky top-0 bg-[var(--surface)] border-b tf-border tf-text-muted font-sans">
              <tr><th class="py-2 pr-3">Bulan</th><th class="py-2 pr-3 text-center">Trade</th><th class="py-2 pr-3 text-center">TP / SL</th><th class="py-2 pr-3 text-center">Win Rate</th><th class="py-2 pr-3 text-right">Hasil Pip</th><th class="py-2 pr-3 text-right">Hasil ($)</th><th class="py-2 text-right">Status</th></tr>
            </thead>
            <tbody class="divide-y tf-border">
              ${monthly.length === 0 ? '<tr><td colspan="7" class="py-4 text-center tf-text-muted font-sans">Belum ada data bulanan.</td></tr>' : monthly.map((mo) => `<tr>
                <td class="py-2 pr-3 font-sans font-bold">${esc(mo.monthLabel || mo.month)}</td>
                <td class="py-2 pr-3 text-center">${mo.trades}</td>
                <td class="py-2 pr-3 text-center"><span class="text-emerald-400">${mo.wins}</span> / <span class="text-rose-400">${mo.losses}</span></td>
                <td class="py-2 pr-3 text-center text-emerald-400 font-bold">${mo.winRate.toFixed(1)}%</td>
                <td class="py-2 pr-3 text-right font-bold ${mo.netPips >= 0 ? 'text-emerald-400' : 'text-rose-400'}">${fmtPips(mo.netPips)}</td>
                <td class="py-2 pr-3 text-right font-bold ${mo.netPnlUsd >= 0 ? 'text-emerald-400' : 'text-rose-400'}">${fmtUsd(mo.netPnlUsd, true)}</td>
                <td class="py-2 text-right"><span class="px-2 py-0.5 rounded font-sans text-[10px] font-bold ${mo.netPips >= 0 ? 'bg-emerald-500/15 text-emerald-400' : 'bg-rose-500/15 text-rose-400'}">${mo.netPips >= 0 ? 'PROFIT' : 'LOSS'}</span></td>
              </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>
    ` : ''}

    ${showSnr ? `
      <!-- 10. KOMPARASI PARAMETER & LEVEL SNR -->
      <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div class="tf-surface rounded-2xl p-4 space-y-2.5">
          <h3 class="font-heading font-bold text-sm">Komparasi Jarak Level SNR</h3>
          <div class="overflow-x-auto">
            <table class="w-full text-xs text-left font-mono-num">
              <thead class="border-b tf-border tf-text-muted font-sans">
                <tr><th class="py-2 pr-3">Jarak SNR</th><th class="py-2 pr-3 text-center">Trade</th><th class="py-2 pr-3 text-center">Win Rate</th><th class="py-2 text-right">Net Pips</th></tr>
              </thead>
              <tbody class="divide-y tf-border">
                ${snrComp.map((s) => `<tr>
                  <td class="py-2 pr-3 font-sans font-semibold">${esc(s.label)}</td>
                  <td class="py-2 pr-3 text-center">${s.trades}</td>
                  <td class="py-2 pr-3 text-center text-emerald-400 font-bold">${s.winRate.toFixed(1)}%</td>
                  <td class="py-2 text-right font-bold ${s.netPips >= 0 ? 'text-emerald-400' : 'text-rose-400'}">${fmtPips(s.netPips)}</td>
                </tr>`).join('')}
              </tbody>
            </table>
          </div>
        </div>

        <div class="tf-surface rounded-2xl p-4 space-y-2.5">
          <h3 class="font-heading font-bold text-sm">Performa per Nama Level SNR</h3>
          <div class="overflow-x-auto max-h-64 overflow-y-auto">
            <table class="w-full text-xs text-left font-mono-num">
              <thead class="sticky top-0 bg-[var(--surface)] border-b tf-border tf-text-muted font-sans">
                <tr><th class="py-2 pr-3">Level SNR</th><th class="py-2 pr-3 text-center">Trade</th><th class="py-2 pr-3 text-center">Win Rate</th><th class="py-2 text-right">Net Pips</th></tr>
              </thead>
              <tbody class="divide-y tf-border">
                ${bySnr.slice(0, 12).map((s) => `<tr>
                  <td class="py-2 pr-3 font-sans font-semibold truncate max-w-[180px]">${esc(s.level)}</td>
                  <td class="py-2 pr-3 text-center">${s.trades}</td>
                  <td class="py-2 pr-3 text-center text-emerald-400 font-bold">${s.winRate.toFixed(1)}%</td>
                  <td class="py-2 text-right font-bold ${s.netPips >= 0 ? 'text-emerald-400' : 'text-rose-400'}">${fmtPips(s.netPips)}</td>
                </tr>`).join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    ` : ''}
  `;

  if (typeof Chart !== 'undefined') {
    const eq = st.equityCurve || [];
    const eqCtx = document.getElementById('chart-stat-equity');
    if (eqCtx) {
      S.charts.statEq = new Chart(eqCtx, {
        type: 'line',
        data: {
          labels: eq.map((p) => p.label),
          datasets: [{ data: eq.map((p) => p.usd ?? p.equity), borderColor: '#f59e0b', backgroundColor: 'rgba(245,158,11,0.12)', fill: true, tension: 0.25, pointRadius: 0, pointHoverRadius: 5, pointHoverBackgroundColor: '#10b981', borderWidth: 2 }],
        },
        options: {
          animation: false,
          responsive: true,
          maintainAspectRatio: false,
          interaction: { mode: 'index', intersect: false },
          plugins: {
            legend: { display: false },
            tooltip: {
              backgroundColor: 'rgba(15, 23, 42, 0.95)',
              titleColor: '#f59e0b',
              bodyColor: '#f8fafc',
              borderColor: 'rgba(245, 158, 11, 0.5)',
              borderWidth: 1,
              displayColors: false,
              callbacks: {
                title: (items) => `📅 ${eq[items[0]?.dataIndex ?? 0]?.fullDate || ''}`,
                label: (item) => {
                  const pt = eq[item.dataIndex];
                  return pt ? [`Saldo USD: ${fmtUsd(pt.equity)}`, `Akumulasi Pips: ${fmtPips(pt.cumPips)}`] : '';
                },
              },
            },
          },
          scales: { x: { ticks: { maxTicksLimit: 8, maxRotation: 0, color: '#94a3b8' }, grid: { display: false } }, y: { ticks: { color: '#94a3b8' }, grid: { color: 'rgba(148,163,184,0.1)' } } },
        },
      });
    }
    const moCtx = document.getElementById('chart-stat-monthly');
    if (moCtx) {
      S.charts.statMo = new Chart(moCtx, {
        type: 'bar',
        data: {
          labels: monthly.map((x) => x.month),
          datasets: [{ data: monthly.map((x) => x.netPips), backgroundColor: monthly.map((x) => (x.netPips >= 0 ? '#10b981' : '#f43f5e')), borderRadius: 6 }],
        },
        options: { animation: false, responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { x: { ticks: { color: '#94a3b8' }, grid: { display: false } }, y: { ticks: { color: '#94a3b8' }, grid: { color: 'rgba(148,163,184,0.1)' } } } },
      });
    }
  }
}

/* ==================== PAGE 4: TRADERS FAMILY HUB ==================== */
async function renderTfHubPage(stage, acc) {
  const chartRes = await api(`/api/v1/accounts/${acc.id}/chart?limit=1500`);
  const candles = chartRes.candles || [];
  const lastPrice = acc.bid > 0 ? acc.bid : (candles[candles.length - 1]?.close || 3620);
  const snr = chartRes.snrLevels || [];
  const sup = snr.find((l) => l.type === 'SUPPORT') || { price: lastPrice - 12 };
  const res = snr.find((l) => l.type === 'RESISTANCE') || { price: lastPrice + 12 };

  const cards = [
    { dir: 'BUY LIMIT', entry: sup.price, sl: sup.price - 10, tp: sup.price + 20, color: 'emerald', zone: 'Support S1 H1 (ForgeSNR)' },
    { dir: 'SELL LIMIT', entry: res.price, sl: res.price + 10, tp: res.price - 20, color: 'rose', zone: 'Resistance R1 H1 (ForgeSNR)' },
  ];

  stage.innerHTML = `
    <div class="tf-surface rounded-2xl p-4 space-y-2">
      <h2 class="font-heading font-bold text-base">Traders Family Signal Hub — XAUUSD H1</h2>
      <p class="text-xs tf-text-muted">Sinyal Dual Pending Order paten otomatis dihitung dari feed broker asli ${esc(acc.platform)} #${esc(acc.login)} (${candles.length} bar H1).</p>
    </div>
    <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
      ${cards.map((c) => `<div class="tf-surface rounded-2xl p-4 space-y-3">
        <div class="flex items-center justify-between">
          <span class="px-2.5 py-1 rounded-xl bg-${c.color}-500/15 text-${c.color}-400 font-heading font-bold text-xs">${c.dir} • XAUUSD</span>
          <span class="text-[11px] tf-text-muted">${c.zone}</span>
        </div>
        <div class="grid grid-cols-3 gap-2 font-mono-num text-center text-xs">
          <div class="p-2.5 rounded-xl tf-surface-2"><div class="text-[10px] tf-text-muted">ENTRY</div><div class="font-bold text-sm">${c.entry.toFixed(2)}</div></div>
          <div class="p-2.5 rounded-xl tf-surface-2"><div class="text-[10px] tf-text-muted">SL (100p)</div><div class="font-bold text-sm text-rose-400">${c.sl.toFixed(2)}</div></div>
          <div class="p-2.5 rounded-xl tf-surface-2"><div class="text-[10px] tf-text-muted">TP (200p)</div><div class="font-bold text-sm text-emerald-400">${c.tp.toFixed(2)}</div></div>
        </div>
        <button type="button" onclick="copyText('XAUUSD ${c.dir} @ ${c.entry.toFixed(2)} | SL ${c.sl.toFixed(2)} | TP ${c.tp.toFixed(2)}')" class="w-full py-2 rounded-xl tf-surface-2 hover:border-amber-500 text-xs font-bold cursor-pointer"><i class="bi bi-clipboard-check mr-1"></i>Salin Format Sinyal</button>
      </div>`).join('')}
    </div>`;
}

/* ==================== PAGE 5: ATURAN BAKU (SOP) ==================== */
function renderSopPage(stage) {
  const r = S.patenRules || {};
  stage.innerHTML = `
    <div class="tf-surface rounded-2xl p-5 space-y-4">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 class="font-heading font-bold text-lg">ForgeSNR Matrix Protocol™ — SOP Paten S6-PRO (High-Pips &amp; Loss-Minimized • 100% Bulan Terisi)</h2>
          <p class="text-xs tf-text-muted mt-0.5">Arsitektur adaptif S6-PRO (L1 Sniper SNR 700 + L1B Impulsive Macro Pullback + L2 Mayor Flip SNR 1.500 + L3 Monthly Continuity) dengan Cap SL $30 (300p) &amp; Circuit-Breaker 2 SL → Jeda 24J — dijalankan identik bit-for-bit di Visual Backtest H1, Smart Recovery, dan Live Auto-Entry MT4/MT5.</p>
        </div>
        <span class="px-3 py-1.5 rounded-xl bg-amber-500/15 text-amber-400 text-xs font-bold"><i class="bi bi-lock-fill mr-1"></i>SOP Paten S6-PRO</span>
      </div>

      <div class="grid grid-cols-2 md:grid-cols-3 gap-3 text-xs">
        <div class="p-3.5 rounded-2xl tf-surface-2"><div class="tf-text-muted text-[11px]">Arsitektur Multi-SNR (H1)</div><div class="font-heading font-bold text-sm mt-1">L1: 700+EMA20 • L2: 1.500 Flip • L3: 700/350</div></div>
        <div class="p-3.5 rounded-2xl tf-surface-2"><div class="tf-text-muted text-[11px]">Mode Order &amp; Kuota Aktif</div><div class="font-heading font-bold text-sm mt-1 text-amber-400">LIMIT ONLY (Maks 2/Arah • Total 3)</div></div>
        <div class="p-3.5 rounded-2xl tf-surface-2"><div class="tf-text-muted text-[11px]">Konfluensi Tren &amp; Makro</div><div class="font-heading font-bold text-sm mt-1 text-indigo-400">EMA 20/50/200+Slope • Daily EMA 480 • RSI</div></div>
        <div class="p-3.5 rounded-2xl tf-surface-2"><div class="tf-text-muted text-[11px]">Proteksi SL &amp; Circuit-Breaker</div><div class="font-heading font-bold text-sm mt-1 text-rose-400">Cap SL $30 (300p) • Jeda 24J pasca 2 SL</div></div>
        <div class="p-3.5 rounded-2xl tf-surface-2"><div class="tf-text-muted text-[11px]">TP Dinamis (Non-Flat)</div><div class="font-heading font-bold text-sm mt-1 text-sky-400">RR 1:1–1:3 • Max TP $50 (500p)</div></div>
        <div class="p-3.5 rounded-2xl tf-surface-2"><div class="tf-text-muted text-[11px]">Manajemen Lot (Baku)</div><div class="font-heading font-bold text-sm mt-1 text-emerald-400">Margin Used Flat 2% (Seragam L1–L3)</div></div>
      </div>

      <div class="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
        <div class="p-4 rounded-2xl tf-surface-2 space-y-2 border border-sky-500/25">
          <div class="font-heading font-bold text-sm text-sky-400"><i class="bi bi-layers-fill mr-1"></i>Aturan Engine S6-PRO (100% Real Live = Backtest = Smart Recovery)</div>
          <ul class="space-y-1.5 tf-text-muted list-disc pl-4">
            <li><strong class="text-amber-400">Layer 1A — Sniper SNR 700 Bar:</strong> Wajib <strong>Close searah EMA 20/50/200 + Slope + Daily EMA 480</strong>, RSI 55–78 (BUY) / 22–45 (SELL), Candle Searah <strong>Strong Close ≥ 65%</strong>, PinBar/Engulfing/RBS-SBR, TP Cap <strong>1,00 ADR</strong>, Skip Jumat &amp; 12–15 UTC.</li>
            <li><strong class="text-cyan-400">Layer 1B — Impulsive Macro Pullback (Peningkat Pips):</strong> Menangkap akselerasi tren makro penuh (<strong>EMA 20/50/200+Slope + Daily EMA 480</strong>) saat retest <strong>EMA 20</strong> dengan candle impulsif <strong>Range ≥ 0,35 ADR</strong>, <strong>Body ≥ 40%</strong>, Strong Close ≥ 65%, RSI 55–75 / 25–45, TP Cap <strong>0,75 ADR</strong>.</li>
            <li><strong class="text-emerald-400">Layer 2 — Mayor Flip Institutional (SNR 1.500 Bar):</strong> Khusus level <strong>Flip RBS/SBR</strong> di SNR Mayor <strong>1.500 Bar</strong> + Candle Searah <strong>Strong Close ≥ 65%</strong> + Wajib searah <strong>EMA 200 &amp; EMA 50</strong> + RSI(14) 50–80 / 20–50, TP Cap <strong>0,65 ADR</strong>.</li>
            <li><strong class="text-purple-400">Layer 3 — Smart Monthly Continuity (100% Bulan Terisi):</strong> Tidur total jika bulan berjalan sudah ada transaksi. Baru aktif otomatis mulai <strong>tanggal ≥ 10</strong> jika bulan UTC berjalan masih <strong>0 transaksi</strong> (SNR 700/350 searah EMA 50, fallback EMA 20/50 tgl ≥ 16, TP Cap <strong>0,70 ADR</strong>).</li>
            <li><strong class="text-rose-400">Pemangkas Loss (Cap SL $30 + Jeda 2 SL):</strong> Plafon SL dikunci maksimal <strong>$30.00 (300 pips)</strong> sedangkan TP dinamis hingga <strong>$50.00 (500 pips, RR 1:1–1:3)</strong>. Jika terjadi <strong>2 SL beruntun</strong>, sistem otomatis mengaktifkan <strong>jeda global 24 jam</strong> untuk memutus rantai whipsaw. Lot baku <strong>Margin Used Flat 2%</strong> &amp; <strong>Fixed TP/SL</strong> tanpa intervensi saat running.</li>
          </ul>
        </div>
        <div class="p-4 rounded-2xl tf-surface-2 space-y-2">
          <div class="font-heading font-bold text-sm text-amber-400"><i class="bi bi-funnel-fill mr-1"></i>Filter Waktu, Hari &amp; Validasi Outcome-Blind</div>
          <ul class="space-y-1.5 tf-text-muted list-disc pl-4">
            <li><strong class="text-rose-400">Skip Hari Jumat (UTC):</strong> Tidak memasang pending limit baru pada hari Jumat untuk menghindari anomali penutupan pekan &amp; gap akhir pekan.</li>
            <li><strong class="text-rose-400">Jeda News Overlap (12:00–15:59 UTC / 19:00–22:59 WIB):</strong> Tidak pasang limit baru saat jam rilis berita utama USD. Posisi yang sudah running tetap berjalan normal.</li>
            <li><strong class="text-emerald-400">Jam Aktif Pasang Limit (Senin–Kamis, WIB):</strong> Sesi Asia (07:00–13:59), Sesi London Awal (14:00–18:59), dan Sesi NY Sore / Late NY (23:00–06:59 WIB).</li>
            <li><strong class="text-slate-200">Anti Stale Limit (24 Jam) &amp; Zero Look-Ahead (C+1):</strong> Sinyal dievaluasi saat candle H1 tutup (<code>C</code>), hanya boleh terjemput mulai candle berikutnya (<code>C+1</code>), dan otomatis expired setelah 24 jam jika tak tersentuh.</li>
            <li><strong class="text-slate-200">Anti Greedy Tight SL &amp; SL-First Tie-Break:</strong> Tolak SL &lt; 50p dengan RR &gt; 1:2, tolak RR &gt; 1:3, dan selalu gunakan <em>SL-first</em> saat TP &amp; SL tersentuh di candle yang sama.</li>
          </ul>
        </div>
      </div>
    </div>`;
}

/* ==================== PAGE 6: DATABASE CHART (DATA HISTORY PAIR INTERNAL) ==================== */
async function renderChartDbPage(stage) {
  const res = await api('/api/v1/chart-db');
  const pairs = res.pairs || [];
  S.chartDbPairs = pairs;
  const fmtDt = (ts) => (ts > 0 ? new Date(ts * 1000).toISOString().replace('T', ' ').slice(0, 16) : '-');

  stage.innerHTML = `
    <div class="grid grid-cols-1 lg:grid-cols-12 gap-4 text-xs">
      <!-- DAFTAR PAIR TERSIMPAN DI DATABASE CHART -->
      <div class="lg:col-span-8 tf-surface rounded-2xl p-4 space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 class="font-heading font-bold text-base flex items-center gap-2"><i class="bi bi-database-fill text-sky-400"></i><span>Database Chart Internal (H1)</span></h2>
            <p class="tf-text-muted mt-0.5">Data history pair yang diimpor dari internet / file CSV-JSON tersimpan permanen di sini. <strong>Tidak ikut terhapus</strong> saat akun MT4/MT5 dihapus, dan tetap bisa dipakai untuk Backtest maupun Open Posisi meski tanpa koneksi broker.</p>
          </div>
          <span class="px-2.5 py-1 rounded-xl bg-sky-500/15 text-sky-400 font-mono-num font-bold">${pairs.length} Pair Aktif</span>
        </div>

        ${pairs.length === 0 ? `
          <div class="p-6 rounded-xl tf-surface-2 text-center tf-text-muted">Belum ada data history pair di Database Chart. Unggah file CSV/JSON atau klik <strong>Tarik Data Internet</strong> di panel sebelah.</div>
        ` : `
          <div class="overflow-x-auto">
            <table class="w-full text-left font-mono-num">
              <thead class="border-b tf-border tf-text-muted font-sans">
                <tr>
                  <th class="py-2 pr-3">Pair</th>
                  <th class="py-2 pr-3">TF</th>
                  <th class="py-2 pr-3 text-right">Total Bar</th>
                  <th class="py-2 pr-3">Rentang History (UTC)</th>
                  <th class="py-2 pr-3 font-sans">Sumber</th>
                  <th class="py-2 text-right font-sans">Aksi</th>
                </tr>
              </thead>
              <tbody class="divide-y tf-border">
                ${pairs.map((p) => `<tr>
                  <td class="py-2.5 pr-3 font-bold text-amber-400">${esc(p.symbol)}</td>
                  <td class="py-2.5 pr-3">H1</td>
                  <td class="py-2.5 pr-3 text-right font-bold text-emerald-400">${Number(p.bars_count || 0).toLocaleString('id-ID')}</td>
                  <td class="py-2.5 pr-3 text-[11px] whitespace-nowrap">${fmtDt(p.first_time)} → ${fmtDt(p.last_time)}</td>
                  <td class="py-2.5 pr-3 font-sans text-[11px] tf-text-muted max-w-[160px] truncate" title="${esc(p.source_label)}">${esc(p.source_label || 'Internal DB')}</td>
                  <td class="py-2.5 text-right whitespace-nowrap font-sans">
                    <div class="inline-flex items-center gap-1">
                      <button type="button" onclick="useChartDbPair('${esc(p.symbol)}')" class="px-2.5 py-1 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-[11px] font-bold cursor-pointer"><i class="bi bi-graph-up-arrow mr-1"></i>Buka Chart</button>
                      <button type="button" onclick="syncChartDbInternet('${esc(p.symbol)}')" title="Perbarui candle terbaru dari internet" class="px-2 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-400 text-[11px] font-bold cursor-pointer"><i class="bi bi-cloud-download"></i></button>
                      <button type="button" onclick="deleteChartDbPair('${esc(p.symbol)}')" title="Hapus pair dari Database Chart" class="px-2 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-400 text-[11px] font-bold cursor-pointer"><i class="bi bi-trash"></i></button>
                    </div>
                  </td>
                </tr>`).join('')}
              </tbody>
            </table>
          </div>
        `}
      </div>

      <!-- IMPORT FILE CSV/JSON & SYNC INTERNET -->
      <div class="lg:col-span-4 space-y-4">
        <div class="tf-surface rounded-2xl p-4 space-y-3">
          <h3 class="font-heading font-bold text-sm flex items-center gap-1.5"><i class="bi bi-cloud-arrow-down-fill text-emerald-400"></i><span>Tarik Data H1 (Dukascopy / Internet)</span></h3>
          <p class="tf-text-muted text-[11px]">Mendukung langsung feed institusional <strong>Dukascopy Swiss Bank</strong> (<code>dukascopy-node</code>, XAUUSD sejak 5 Mei 2003) &amp; fallback otomatis Yahoo Finance H1.</p>
          <div class="grid grid-cols-2 gap-2">
            <select id="cdb-sync-sym" class="px-2.5 py-2 rounded-xl tf-surface-2 font-mono-num font-bold outline-none">
              <option value="XAUUSD">XAUUSD (Gold)</option>
              <option value="EURUSD">EURUSD</option>
              <option value="GBPUSD">GBPUSD</option>
              <option value="USDJPY">USDJPY</option>
              <option value="BTCUSD">BTCUSD</option>
              <option value="XAGUSD">XAGUSD (Silver)</option>
            </select>
            <select id="cdb-sync-prov" class="px-2.5 py-2 rounded-xl tf-surface-2 font-bold outline-none">
              <option value="auto">Auto (Dukascopy → Yahoo)</option>
              <option value="dukascopy">Dukascopy Bank (2003+)</option>
              <option value="yahoo">Yahoo Finance (2 Thn)</option>
            </select>
          </div>
          <div class="grid grid-cols-2 gap-2">
            <div><label class="block text-[10px] tf-text-muted mb-0.5">Dari (Dukascopy)</label><input id="cdb-sync-from" type="date" value="2003-05-05" class="w-full px-2.5 py-1.5 rounded-xl tf-surface-2 font-mono-num text-[11px] outline-none"></div>
            <div><label class="block text-[10px] tf-text-muted mb-0.5">Sampai</label><input id="cdb-sync-to" type="date" value="${new Date().toISOString().slice(0, 10)}" class="w-full px-2.5 py-1.5 rounded-xl tf-surface-2 font-mono-num text-[11px] outline-none"></div>
          </div>
          <button type="button" id="btn-cdb-sync" onclick="syncChartDbInternet(document.getElementById('cdb-sync-sym').value)" class="w-full py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold cursor-pointer">
            <i class="bi bi-download mr-1"></i>Tarik Data H1 Sekarang
          </button>
        </div>

        <div class="tf-surface rounded-2xl p-4 space-y-3">
          <h3 class="font-heading font-bold text-sm flex items-center gap-1.5"><i class="bi bi-upload text-amber-400"></i><span>Upload File History (CSV / JSON / JSONL)</span></h3>
          <form onsubmit="submitChartDbUpload(event)" class="space-y-2.5">
            <div>
              <label class="block font-bold mb-1">Kode Pair</label>
              <input id="cdb-up-sym" type="text" required value="XAUUSD" placeholder="XAUUSD, EURUSD, ..." class="w-full px-3 py-2 rounded-xl tf-surface-2 font-mono-num font-bold uppercase outline-none">
            </div>
            <div>
              <label class="block font-bold mb-1">Label Sumber (Opsional)</label>
              <input id="cdb-up-src" type="text" placeholder="mis. Dukascopy H1 / HistData / MT5 CSV" class="w-full px-3 py-2 rounded-xl tf-surface-2 outline-none">
            </div>
            <div>
              <label class="block font-bold mb-1">Pilih File (.csv, .json, .jsonl)</label>
              <input id="cdb-up-file" type="file" accept=".csv,.json,.jsonl,.txt" required class="w-full px-2.5 py-2 rounded-xl tf-surface-2 text-[11px] cursor-pointer">
            </div>
            <button type="submit" id="btn-cdb-upload" class="w-full py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-heading font-bold cursor-pointer">
              <i class="bi bi-database-add mr-1"></i>Import ke Database Chart
            </button>
          </form>
        </div>
      </div>
    </div>`;
}

window.useChartDbPair = async function (symbol) {
  const acc = activeAcc();
  if (!acc) return;
  try {
    await api(`/api/v1/accounts/${acc.id}/chart-source`, {
      method: 'PATCH',
      body: { chartSource: 'DATABASE', symbol },
    });
    await loadAccounts(true);
    toast(`Chart dialihkan ke Database Chart ${symbol} H1.`);
    await openPage('chart');
  } catch (err) {
    toast(err.message, true);
  }
};

window.syncChartDbInternet = async function (symbol) {
  const btn = document.getElementById('btn-cdb-sync');
  const provider = document.getElementById('cdb-sync-prov')?.value || 'auto';
  const fromDate = document.getElementById('cdb-sync-from')?.value || '';
  const toDate = document.getElementById('cdb-sync-to')?.value || '';
  if (btn) { btn.disabled = true; btn.textContent = 'Mengunduh...'; }
  try {
    const res = await api('/api/v1/chart-db/sync-internet', {
      method: 'POST',
      body: { symbol, provider, fromDate, toDate },
    });
    await loadAccounts(true);
    toast(
      `Berhasil (${String(res.provider || 'internet').toUpperCase()})! ${res.synced.toLocaleString('id-ID')} bar H1 ${res.symbol} disinkronkan (Total: ${res.totalBars.toLocaleString('id-ID')} bar).` +
      (res.fallbackFromDukascopy ? ' (Fallback Yahoo: Dukascopy diblokir ISP lokal)' : '')
    );
    await renderCurrentPage();
  } catch (err) {
    toast(err.message, true);
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = '<i class="bi bi-download mr-1"></i>Tarik Data H1 Sekarang'; }
  }
};

window.submitChartDbUpload = async function (e) {
  e.preventDefault();
  const sym = (document.getElementById('cdb-up-sym')?.value || 'XAUUSD').trim().toUpperCase();
  const src = (document.getElementById('cdb-up-src')?.value || '').trim() || `Upload Manual ${sym} H1`;
  const fileInput = document.getElementById('cdb-up-file');
  const file = fileInput?.files?.[0];
  if (!file) return toast('Pilih file CSV/JSON/JSONL terlebih dahulu.', true);
  const btn = document.getElementById('btn-cdb-upload');
  if (btn) { btn.disabled = true; btn.textContent = 'Mengimpor...'; }
  try {
    const rawText = await file.text();
    const res = await api('/api/v1/chart-db/import', {
      method: 'POST',
      body: { symbol: sym, timeframe: '1h', sourceLabel: src, rawText },
    });
    await loadAccounts(true);
    toast(`Import sukses! ${res.imported.toLocaleString('id-ID')} bar ${res.symbol} H1 masuk Database Chart (Total: ${res.totalBars.toLocaleString('id-ID')}).`);
    await renderCurrentPage();
  } catch (err) {
    toast(err.message, true);
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = '<i class="bi bi-database-add mr-1"></i>Import ke Database Chart'; }
  }
};

window.deleteChartDbPair = async function (symbol) {
  try {
    const res = await api(`/api/v1/chart-db/${encodeURIComponent(symbol)}`, { method: 'DELETE' });
    await loadAccounts(true);
    toast(`Database Chart ${symbol} dihapus (${Number(res.removed || 0).toLocaleString('id-ID')} bar).`);
    await renderCurrentPage();
  } catch (err) {
    toast(err.message, true);
  }
};

/* ==================== PAGE 7: KONEKSI & AKUN (API Key + WA/TG Routing + Profil) ==================== */
async function renderKoneksiPage(stage, acc) {
  const notifRes = await api(`/api/v1/accounts/${acc.id}/notifications`);
  S.notifData = notifRes;
  const origin = window.location.origin;

  stage.innerHTML = `
    <div class="flex flex-wrap items-center gap-1.5 text-xs">
      <button type="button" onclick="S.koneksiSubTab='ea'; renderCurrentPage();" class="px-3.5 py-2 rounded-xl font-bold cursor-pointer ${S.koneksiSubTab === 'ea' ? 'bg-amber-500 text-slate-950' : 'tf-surface-2'}"><i class="bi bi-key-fill mr-1"></i>API Key &amp; EA MT4/MT5</button>
      <button type="button" onclick="S.koneksiSubTab='notif'; renderCurrentPage();" class="px-3.5 py-2 rounded-xl font-bold cursor-pointer ${S.koneksiSubTab === 'notif' ? 'bg-amber-500 text-slate-950' : 'tf-surface-2'}"><i class="bi bi-bell-fill mr-1"></i>Routing WA &amp; Telegram</button>
      <button type="button" onclick="S.koneksiSubTab='profile'; renderCurrentPage();" class="px-3.5 py-2 rounded-xl font-bold cursor-pointer ${S.koneksiSubTab === 'profile' ? 'bg-amber-500 text-slate-950' : 'tf-surface-2'}"><i class="bi bi-person-gear mr-1"></i>Profil &amp; Sandi</button>
    </div>

    ${S.koneksiSubTab === 'ea' ? `
      <div class="grid grid-cols-1 lg:grid-cols-12 gap-4 text-xs">
        <div class="lg:col-span-7 tf-surface rounded-2xl p-4 space-y-3">
          ${acc.isInternal ? `
            <div class="flex items-center justify-between gap-2">
              <h3 class="font-heading font-bold text-sm">Realtime Internal Chart Feed — Aktif 24/7 Tanpa MetaTrader</h3>
              <span class="px-2 py-0.5 rounded-lg ${acc.status === 'ONLINE' ? 'bg-emerald-500/15 text-emerald-400' : 'bg-sky-500/15 text-sky-400'} font-bold text-[10px]">${acc.status === 'ONLINE' ? '● LIVE REALTIME' : 'INTERNAL DB'}</span>
            </div>
            <p class="tf-text-muted leading-relaxed">Mode <strong>Internal Chart</strong> terhubung otomatis ke feed harga spot realtime (<strong>${esc(acc.server || 'Gold-API Spot Live / Yahoo Live')}</strong>) sehingga candle H1 terus bergerak, mengeksekusi simulasi order virtual (PENDING → RUNNING → TP/SL), dan mengirim sinyal <strong>SOP Paten F6-B</strong> secara otomatis ke WhatsApp &amp; Telegram meski <strong>0 akun MT4/MT5</strong> terkoneksi.</p>
            <div class="grid grid-cols-2 sm:grid-cols-3 gap-2">
              <div class="p-2.5 rounded-xl tf-surface-2"><div class="tf-text-muted text-[10px]">Sumber Feed Live</div><div class="font-bold text-emerald-400 mt-0.5 truncate">${esc(acc.server || 'Spot Realtime')}</div></div>
              <div class="p-2.5 rounded-xl tf-surface-2"><div class="tf-text-muted text-[10px]">Harga Live (Bid / Ask)</div><div class="font-mono-num font-bold mt-0.5">${acc.bid > 0 ? `$${acc.bid.toFixed(2)} / $${acc.ask.toFixed(2)}` : 'Menunggu tick...'}</div></div>
              <div class="p-2.5 rounded-xl tf-surface-2"><div class="tf-text-muted text-[10px]">Auto-Sinyal F6-B</div><div class="font-bold mt-0.5 ${acc.executionEnabled && !S.globalKillSwitch ? 'text-emerald-400' : 'text-rose-400'}">${acc.executionEnabled && !S.globalKillSwitch ? 'AKTIF (ON)' : 'DIJEDA (OFF)'}</div></div>
            </div>
            <div class="flex flex-wrap gap-2 pt-1">
              <button type="button" onclick="S.koneksiSubTab='notif'; renderCurrentPage();" class="px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold cursor-pointer"><i class="bi bi-bell-fill mr-1"></i>Atur Routing WA &amp; Telegram Internal →</button>
              <button type="button" onclick="openAddAccountModal()" class="px-3 py-2 rounded-xl tf-surface-2 font-bold cursor-pointer"><i class="bi bi-plus-lg mr-1"></i>Tambah Akun MT4/MT5</button>
            </div>
          ` : `
            <div class="flex items-center justify-between">
              <h3 class="font-heading font-bold text-sm">Koneksi EA — ${esc(acc.label)} (${esc(acc.platform)} #${esc(acc.login)})</h3>
              ${acc.isLegacyKeyCompatible ? '<span class="px-2 py-0.5 rounded-lg bg-emerald-500/15 text-emerald-400 font-bold text-[10px]">Kompatibel API Key Lama</span>' : ''}
            </div>
            <div class="space-y-2">
              <div>
                <div class="tf-text-muted mb-1">Endpoint URL (Masukkan di WebRequest MT4/MT5):</div>
                <div class="flex gap-2">
                  <input readonly value="${esc(origin)}/api.php" class="flex-1 px-3 py-2 rounded-xl tf-surface-2 font-mono-num">
                  <button type="button" onclick="copyText('${esc(origin)}/api.php')" class="px-3 py-2 rounded-xl tf-surface-2 font-bold cursor-pointer">Salin</button>
                </div>
              </div>
              <div>
                <div class="tf-text-muted mb-1">API Key Akun:</div>
                <div class="flex gap-2">
                  <input readonly value="${esc(acc.apiKey || acc.apiKeyPrefix)}" class="flex-1 px-3 py-2 rounded-xl tf-surface-2 font-mono-num text-amber-400 font-bold">
                  <button type="button" onclick="copyText('${esc(acc.apiKey || '')}')" class="px-3 py-2 rounded-xl tf-surface-2 font-bold cursor-pointer">Salin</button>
                </div>
              </div>
            </div>
            <div class="flex flex-wrap gap-2 pt-1">
              <button type="button" onclick="testPingEa('${esc(acc.id)}')" class="px-3 py-2 rounded-xl bg-emerald-600 text-white font-bold cursor-pointer"><i class="bi bi-wifi mr-1"></i>Test Ping EA</button>
              <button type="button" onclick="rotateAccountKey('${esc(acc.id)}')" class="px-3 py-2 rounded-xl tf-surface-2 font-bold cursor-pointer"><i class="bi bi-arrow-clockwise mr-1"></i>Rotate API Key</button>
              <a href="/api/v1/ea/download/mt5" class="px-3 py-2 rounded-xl bg-amber-500 text-slate-950 font-bold"><i class="bi bi-download mr-1"></i>Unduh EA MT5 (.mq5)</a>
              <a href="/api/v1/ea/download/mt4" class="px-3 py-2 rounded-xl bg-sky-600 text-white font-bold"><i class="bi bi-download mr-1"></i>Unduh EA MT4 (.mq4)</a>
            </div>
          `}
        </div>

        <div class="lg:col-span-5 tf-surface rounded-2xl p-4 space-y-3">
          <div class="flex items-center justify-between">
            <h3 class="font-heading font-bold text-sm">Daftar Multi-Akun (${S.accounts.length})</h3>
            <button type="button" onclick="openAddAccountModal()" class="px-2.5 py-1 rounded-lg bg-amber-500 text-slate-950 font-bold cursor-pointer">+ Akun</button>
          </div>
          <div class="space-y-2">
            ${S.accounts.map((a) => `<div class="p-2.5 rounded-xl tf-surface-2 flex items-center justify-between gap-2">
              <div class="min-w-0">
                <div class="font-bold truncate">${esc(a.platform)} • ${esc(a.label)}</div>
                <div class="text-[10px] font-mono-num tf-text-muted">#${esc(a.login)} • ${esc(a.status)} • Mode ${esc(a.operationMode)}</div>
              </div>
              <div class="flex items-center gap-1.5 shrink-0">
                <button type="button" onclick="toggleAccountExecution('${esc(a.id)}', ${!a.executionEnabled})" class="px-2 py-1 rounded-lg text-[10px] font-bold cursor-pointer ${a.executionEnabled ? 'bg-emerald-500/20 text-emerald-400' : 'bg-rose-500/20 text-rose-400'}">${a.executionEnabled ? 'ON' : 'OFF'}</button>
                <button type="button" onclick="deleteAccount('${esc(a.id)}')" class="p-1.5 rounded-lg text-rose-400 hover:bg-rose-500/15 cursor-pointer" title="Hapus Akun & Bersihkan Data Chart Broker"><i class="bi bi-trash"></i></button>
              </div>
            </div>`).join('')}
          </div>
        </div>
      </div>
    ` : ''}

    ${S.koneksiSubTab === 'notif' ? `
      <div class="tf-surface rounded-2xl p-4 space-y-4 text-xs">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 class="font-heading font-bold text-sm">Routing Notifikasi WA &amp; Telegram — ${esc(acc.label)} (${esc(acc.platform)} #${esc(acc.login)})</h3>
            <p class="tf-text-muted">Pengaturan khusus per akun MetaTrader. <strong>Hanya 6 status order</strong> (Pending Order, Aktif/Running, Kena TP, Kena SL, Expired, Cancel Manual) yang dikirim ke WA/Telegram.</p>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <select id="notif-test-ev" onchange="sendTestNotification('${esc(acc.id)}', true)" aria-label="Pilih status tes notifikasi" class="px-2.5 py-1.5 rounded-xl tf-surface-2 border tf-border text-xs outline-none cursor-pointer">
              ${(notifRes.events || []).map((ev) => `<option value="${esc(ev)}">${esc(EVENT_LABELS[ev] || ev)}</option>`).join('')}
            </select>
            <button type="button" onclick="openAddChannelModal()" class="px-3 py-1.5 rounded-xl bg-amber-500 text-slate-950 font-bold cursor-pointer"><i class="bi bi-plus-lg mr-1"></i>Tambah Channel WA/TG</button>
            <button type="button" onclick="sendTestNotification('${esc(acc.id)}', false)" class="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold cursor-pointer"><i class="bi bi-send-check mr-1"></i>Tes Kirim WA/TG</button>
          </div>
        </div>

        ${(notifRes.channels || []).length === 0 ? `
          <div class="p-5 rounded-xl tf-surface-2 text-center space-y-2">
            <div class="font-bold">Belum ada channel Telegram atau WhatsApp Fonnte terdaftar.</div>
            <p class="tf-text-muted">Klik <strong>Tambah Channel WA/TG</strong> untuk menghubungkan grup/chat Telegram atau nomor WhatsApp tujuan khusus akun <strong>${esc(acc.platform)} #${esc(acc.login)}</strong>.</p>
          </div>
        ` : `
          <div class="overflow-x-auto">
            <table class="w-full text-left">
              <thead class="border-b tf-border tf-text-muted">
                <tr>
                  <th class="py-2 pr-3">Channel &amp; Token</th>
                  ${(notifRes.events || []).map((ev) => `<th class="py-2 px-2 text-center whitespace-nowrap">${esc(EVENT_LABELS[ev] || ev)}</th>`).join('')}
                  <th class="py-2 pl-2 text-right whitespace-nowrap">Aksi</th>
                </tr>
              </thead>
              <tbody class="divide-y tf-border">
                ${(notifRes.channels || []).map((ch) => `<tr>
                  <td class="py-2.5 pr-3">
                    <div class="font-bold flex items-center gap-1.5">
                      <span class="px-1.5 py-0.5 rounded text-[9px] font-bold ${ch.provider === 'TELEGRAM' ? 'bg-sky-500/20 text-sky-400' : 'bg-emerald-500/20 text-emerald-400'}">${esc(ch.provider)}</span>
                      <span>${esc(ch.label)}</span>
                    </div>
                    <div class="text-[10px] font-mono-num tf-text-muted">${esc(ch.target)}${ch.tokenPreview ? ` • Token: ${esc(ch.tokenPreview)}` : ''}</div>
                  </td>
                  ${(notifRes.events || []).map((ev) => {
                    const on = Boolean(notifRes.routingMatrix?.[ch.id]?.[ev]);
                    return `<td class="py-2.5 px-2 text-center"><input type="checkbox" class="w-4 h-4 accent-amber-500 cursor-pointer" ${on ? 'checked' : ''} onchange="toggleNotifRule('${esc(acc.id)}','${esc(ch.id)}','${esc(ev)}',this.checked)"></td>`;
                  }).join('')}
                  <td class="py-2.5 pl-2 text-right whitespace-nowrap">
                    <div class="inline-flex items-center gap-1">
                      <button type="button" onclick="sendTestNotification('${esc(acc.id)}', false, '${esc(ch.id)}')" title="Tes kirim ke channel ini" class="px-2 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-400 text-[11px] font-bold cursor-pointer"><i class="bi bi-send"></i></button>
                      <button type="button" onclick="openEditChannelModal('${esc(ch.id)}')" title="Edit token & konfigurasi" class="px-2 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-400 text-[11px] font-bold cursor-pointer"><i class="bi bi-pencil-square mr-0.5"></i>Edit</button>
                      <button type="button" onclick="deleteChannel('${esc(ch.id)}')" title="Hapus channel" class="px-2 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-400 text-[11px] font-bold cursor-pointer"><i class="bi bi-trash"></i></button>
                    </div>
                  </td>
                </tr>`).join('')}
              </tbody>
            </table>
          </div>
        `}

        <!-- Status Hasil Tes Pengiriman Real-Time (Menampilkan alasan sukses / error Fonnte & Telegram) -->
        <div id="notif-dispatch-log" class="hidden p-3 rounded-xl tf-surface-2 border tf-border space-y-1.5 text-[11px]"></div>

        <!-- Live Preview Format Pesan WA/Telegram Akun Ini -->
        <div class="p-3.5 rounded-xl tf-surface-2 border tf-border space-y-2">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <span class="font-heading font-bold text-xs text-emerald-400"><i class="bi bi-whatsapp mr-1"></i>Preview Format Pesan WA &amp; Telegram (${esc(acc.platform)} #${esc(acc.login)})</span>
            <span class="text-[10px] tf-text-muted">Harga titik 2 desimal • Tanpa notifikasi non-order</span>
          </div>
          <pre id="notif-wa-preview" class="p-3 rounded-xl bg-[var(--bg)] border tf-border font-mono-num text-[11px] leading-relaxed whitespace-pre-wrap text-slate-200 overflow-x-auto">${esc(notifRes.samplePreview || '')}</pre>
        </div>
      </div>
    ` : ''}

    ${S.koneksiSubTab === 'profile' ? `
      <div class="tf-surface rounded-2xl p-5 max-w-lg space-y-3 text-xs">
        <h3 class="font-heading font-bold text-sm">Profil Administrator &amp; Ubah Sandi</h3>
        <form onsubmit="saveProfile(event)" class="space-y-3">
          <div><label class="block font-bold mb-1">Nama Tampilan</label><input id="pf-name" type="text" value="Administrator TradingForge" class="w-full px-3 py-2 rounded-xl tf-surface-2 outline-none"></div>
          <div><label class="block font-bold mb-1">Email</label><input id="pf-email" type="email" value="admin@tradingforge.id" class="w-full px-3 py-2 rounded-xl tf-surface-2 outline-none"></div>
          <div><label class="block font-bold mb-1">Sandi Baru (kosongkan jika tidak diubah)</label><input id="pf-pass" type="password" placeholder="Minimal 6 karakter" class="w-full px-3 py-2 rounded-xl tf-surface-2 outline-none"></div>
          <button type="submit" class="px-4 py-2 rounded-xl bg-amber-500 text-slate-950 font-heading font-bold cursor-pointer">Simpan Perubahan</button>
        </form>
      </div>
    ` : ''}
  `;
}

window.copyText = async function (txt) {
  try {
    await navigator.clipboard.writeText(txt);
    toast('Berhasil disalin ke clipboard!');
  } catch {
    toast('Salin manual: ' + txt);
  }
};

window.testPingEa = async function (accId) {
  try {
    await api(`/api/v1/accounts/${accId}/ea/test-ping`, { method: 'POST', body: {} });
    toast('Sinyal TEST_PING dikirim ke antrean EA!');
  } catch (err) {
    toast(err.message, true);
  }
};

window.rotateAccountKey = async function (accId) {
  try {
    await api(`/api/v1/accounts/${accId}/api-keys/rotate`, { method: 'POST', body: {} });
    await loadAccounts(true);
    toast('API Key baru berhasil dibuat! Perbarui di input EA MT4/MT5.');
    renderCurrentPage();
  } catch (err) {
    toast(err.message, true);
  }
};

window.deleteAccount = async function (accId) {
  try {
    const res = await api(`/api/v1/accounts/${accId}`, { method: 'DELETE' });
    await loadAccounts(true);
    toast(`Akun & ${Number(res.deletedBrokerCandles || 0).toLocaleString('id-ID')} candle broker dibersihkan total (Database Chart internal tetap aman).`);
    renderCurrentPage();
  } catch (err) {
    toast(err.message, true);
  }
};

window.submitAddChannel = async function (e) {
  e.preventDefault();
  try {
    const editId = document.getElementById('ch-edit-id')?.value.trim() || '';
    const provider = document.getElementById('ch-prov').value;
    const token = document.getElementById('ch-token').value.trim();
    const target = document.getElementById('ch-target').value.trim();
    const label = document.getElementById('ch-label').value.trim();
    const countryCode = (document.getElementById('ch-cc')?.value || '62').replace(/\D/g, '') || '62';
    const acc = activeAcc();

    const credentials = provider === 'TELEGRAM'
      ? { botToken: token, chatId: target }
      : { token, target, countryCode };

    if (editId) {
      await api(`/api/v1/notifications/channels/${encodeURIComponent(editId)}`, {
        method: 'PUT',
        body: { provider, label, target, countryCode, credentials },
      });
      closeAddChannelModal();
      toast('Konfigurasi & token channel berhasil diperbarui!');
    } else {
      await api('/api/v1/notifications/channels', {
        method: 'POST',
        body: {
          provider,
          accountId: acc ? acc.id : undefined,
          label,
          target,
          credentials,
        },
      });
      closeAddChannelModal();
      toast('Channel notifikasi berhasil disimpan & 6 event order diaktifkan untuk akun ini!');
    }
    renderCurrentPage();
  } catch (err) {
    toast(err.message, true);
  }
};

window.toggleNotifRule = async function (accId, channelId, eventType, enabled) {
  try {
    await api(`/api/v1/accounts/${accId}/notifications`, {
      method: 'PUT',
      body: { channelId, eventType, enabled },
    });
    toast(`Routing ${eventType} ${enabled ? 'diaktifkan' : 'dimatikan'}.`);
  } catch (err) {
    toast(err.message, true);
  }
};

window.deleteChannel = async function (chId) {
  try {
    await api(`/api/v1/notifications/channels/${chId}`, { method: 'DELETE' });
    toast('Channel dihapus.');
    renderCurrentPage();
  } catch (err) {
    toast(err.message, true);
  }
};

window.sendTestNotification = async function (accId, dryRun = false, channelId = '') {
  try {
    const sel = document.getElementById('notif-test-ev');
    const eventType = sel ? sel.value : 'PENDING_ORDER';
    const payload = { dryRun: Boolean(dryRun), eventType };
    if (channelId) payload.channelId = channelId;

    const res = await api(`/api/v1/accounts/${accId}/notifications/test`, {
      method: 'POST',
      body: payload,
    });
    const pre = document.getElementById('notif-wa-preview');
    if (pre && res.previewMessage) pre.textContent = res.previewMessage;

    const results = res.results || [];
    const sentOk = results.filter((r) => r.sent).length;
    const failed = results.filter((r) => !r.sent);

    const logBox = document.getElementById('notif-dispatch-log');
    if (logBox && !dryRun && results.length > 0) {
      logBox.classList.remove('hidden');
      logBox.innerHTML = `
        <div class="font-bold text-xs flex items-center justify-between">
          <span>Hasil Pengiriman (${EVENT_LABELS[eventType] || eventType}): ${sentOk}/${results.length} berhasil</span>
          <button type="button" onclick="this.closest('#notif-dispatch-log').classList.add('hidden')" class="tf-text-muted hover:text-white cursor-pointer"><i class="bi bi-x-lg"></i></button>
        </div>
        <div class="space-y-1">
          ${results.map((r) => `<div class="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[var(--bg)] border tf-border">
            <span class="font-bold ${r.sent ? 'text-emerald-400' : 'text-rose-400'}">${r.sent ? '✅' : '❌'} [${esc(r.provider)}] ${esc(r.label)}</span>
            <span class="${r.sent ? 'text-emerald-400' : 'text-rose-400'}">${r.sent ? 'Terkirim' : esc(r.error || 'Gagal')}</span>
          </div>`).join('')}
        </div>`;
    }

    if (dryRun) return;
    if (results.length === 0) {
      toast(`Preview ${EVENT_LABELS[eventType] || eventType} diperbarui. Belum ada channel aktif dicentang.`, true);
    } else if (failed.length > 0) {
      toast(`Terkirim ${sentOk}/${results.length}. Gagal (${failed[0].label}): ${failed[0].error || 'Error API'}`, true);
    } else {
      toast(`Berhasil! Pesan ${EVENT_LABELS[eventType] || eventType} terkirim ke ${sentOk}/${results.length} channel.`);
    }
  } catch (err) {
    toast(err.message, true);
  }
};

window.saveProfile = async function (e) {
  e.preventDefault();
  try {
    await api('/api/v1/auth/profile', {
      method: 'PUT',
      body: {
        name: document.getElementById('pf-name').value,
        email: document.getElementById('pf-email').value,
        password: document.getElementById('pf-pass').value,
      },
    });
    toast('Profil administrator diperbarui!');
  } catch (err) {
    toast(err.message, true);
  }
};

/* ==================== REALTIME LIVE TICK LOOP (1.5s) & BOOTSTRAP ==================== */
async function pollLiveTick() {
  if (document.hidden) return;
  const acc = activeAcc();
  if (!acc) return;
  try {
    const tick = await api(`/api/v1/accounts/${acc.id}/live-tick`);
    if (!tick || !tick.success) return;

    // Sinkronkan state akun di memori
    acc.bid = tick.bid;
    acc.ask = tick.ask;
    acc.balance = tick.balance;
    acc.equity = tick.equity;
    acc.leverage = tick.leverage;
    acc.recommendedLot = tick.recommendedLot;
    acc.status = tick.status;
    acc.operationMode = tick.operationMode;

    // Update live price, status ONLINE/STALE, equity, dan Margin Used 2% Lot di DOM secara halus tanpa flicker
    const liveStr = tick.bid > 0 ? `$${Number(tick.bid).toFixed(2)}` : (tick.lastBar ? `$${Number(tick.lastBar.close).toFixed(2)}` : '$0.00');
    const hdrPrice = document.getElementById('hdr-live-price');
    const sidePrice = document.getElementById('side-acc-price');
    const sideBal = document.getElementById('side-acc-bal');
    const sideStat = document.getElementById('side-acc-status');
    const ordEq = document.getElementById('ord-live-equity');
    const ordMg = document.getElementById('ord-live-margin');
    const ordLot = document.getElementById('ord-lot');

    if (hdrPrice) hdrPrice.textContent = liveStr;
    if (sidePrice) sidePrice.textContent = liveStr;
    if (sideBal) sideBal.textContent = fmtUsd(tick.equity || tick.balance);
    if (sideStat) {
      const cls = tick.status === 'ONLINE' ? 'text-emerald-500' : tick.status === 'STALE' ? 'text-amber-400' : 'text-slate-400';
      const dot = tick.status === 'ONLINE' ? 'bg-emerald-500' : tick.status === 'STALE' ? 'bg-amber-400' : 'bg-slate-400';
      sideStat.className = `inline-flex items-center gap-1 font-semibold ${cls}`;
      sideStat.innerHTML = `<span class="w-1.5 h-1.5 rounded-full ${dot}"></span>${esc(tick.status)}`;
    }
    if (ordEq) ordEq.textContent = `${fmtUsd(tick.equity || tick.balance)} (1:${tick.leverage || 100})`;
    if (ordMg) ordMg.textContent = `${fmtUsd(tick.marginUsedUsd)} → ${Number(tick.recommendedLot || 0.01).toFixed(2)} Lot`;
    if (ordLot && document.activeElement !== ordLot) {
      ordLot.value = Number(tick.recommendedLot || 0.01).toFixed(2);
    }

    // REALTIME CANDLESTICK UPDATE saat mode Live Chart (bukan sedang Backtest): candle terakhir ikut bergerak persis MT4/MT5!
    if (S.page === 'chart' && !S.btActive && !S.recBtActive && S.lwCandleSeries && tick.lastBar && Number(tick.lastBar.time) > 0) {
      const bar = {
        time: Number(tick.lastBar.time),
        open: Number(tick.lastBar.open),
        high: Number(tick.lastBar.high),
        low: Number(tick.lastBar.low),
        close: Number(tick.bid > 0 ? tick.bid : tick.lastBar.close),
      };
      if (bar.close > bar.high) bar.high = bar.close;
      if (bar.close < bar.low) bar.low = bar.close;
      try {
        S.lwCandleSeries.update(bar);
        // Perpanjang ujung kanan garis SNR ke bar live terkini
        for (let i = 0; i < S.lwSnrSeries.length; i++) {
          const lvl = (S.btDynamicSnr || [])[i];
          if (lvl) S.lwSnrSeries[i].update({ time: bar.time, value: Number(lvl.basePrice || lvl.price) });
        }
      } catch {}
    }
  } catch {}
}

/* ==================== COPY GAMBAR MATRIKS PENUH (DESKTOP & HP • ALA SIM-ARROHMAH) ==================== */
window.copyPivotMatrixImage = async function (btnEl, targetId, filePrefix) {
  const targetEl = document.getElementById(targetId || 'stats-pivot-matrix-card');
  if (!targetEl) {
    toast('Tabel matriks tidak ditemukan.', true);
    return;
  }
  if (typeof window.html2canvas !== 'function') {
    toast('Library gambar belum siap, coba 1 detik lagi.', true);
    return;
  }

  const origHtml = btnEl ? (btnEl.getAttribute('data-orig-html') || btnEl.innerHTML) : '';
  if (btnEl) {
    if (!btnEl.getAttribute('data-orig-html')) btnEl.setAttribute('data-orig-html', origHtml);
    if (btnEl._tfRestoreTimer) {
      clearTimeout(btnEl._tfRestoreTimer);
      btnEl._tfRestoreTimer = null;
    }
    btnEl.disabled = true;
    btnEl.innerHTML = '<i class="bi bi-arrow-repeat animate-spin"></i><span>Menyalin...</span>';
  }

  const isDark = document.documentElement.getAttribute('data-theme') !== 'light';
  const bgColor = isDark ? '#0f172a' : '#ffffff';
  const borderColor = isDark ? 'rgba(148,163,184,0.22)' : 'rgba(15,23,42,0.12)';

  const renderFullMatrixBlob = async () => {
    // Tunggu 1 frame agar indikator "Menyalin..." tampil halus
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));

    // Buat panggung offscreen lebar desktop (>= 1160px) agar di HP sekalipun tabel tercapture PENUH tanpa terpotong!
    const host = document.createElement('div');
    host.id = 'tf-matrix-capture-host';
    host.style.cssText = [
      'position:fixed',
      'left:-99999px',
      'top:0',
      'width:1180px',
      'padding:0',
      'margin:0',
      'z-index:-1',
      'pointer-events:none',
      `background:${bgColor}`,
    ].join(';');

    const clone = targetEl.cloneNode(true);
    clone.removeAttribute('id');
    clone.querySelectorAll('[data-no-capture="true"]').forEach((el) => el.remove());

    clone.style.setProperty('width', '100%', 'important');
    clone.style.setProperty('max-width', 'none', 'important');
    clone.style.setProperty('overflow', 'visible', 'important');
    clone.style.setProperty('background', bgColor, 'important');
    clone.style.setProperty('padding', '20px 24px', 'important');
    clone.style.setProperty('border-radius', '16px', 'important');
    clone.style.setProperty('border', `1px solid ${borderColor}`, 'important');
    clone.style.setProperty('box-shadow', 'none', 'important');

    // Buka semua scroll horizontal & vertikal (penting untuk HP & box backtest max-h-80!)
    clone.querySelectorAll('.overflow-x-auto, .overflow-y-auto, .max-h-80').forEach((wrap) => {
      wrap.style.setProperty('overflow', 'visible', 'important');
      wrap.style.setProperty('max-height', 'none', 'important');
      wrap.style.setProperty('height', 'auto', 'important');
      wrap.style.setProperty('width', '100%', 'important');
    });

    // Nonaktifkan sticky thead/tfoot agar urutan baris & TOTAL 100% utuh di gambar
    clone.querySelectorAll('thead, tfoot').forEach((sec) => {
      sec.style.setProperty('position', 'static', 'important');
    });
    clone.querySelectorAll('table').forEach((tbl) => {
      tbl.style.setProperty('width', '100%', 'important');
      tbl.style.setProperty('table-layout', 'auto', 'important');
    });
    clone.querySelectorAll('th, td').forEach((cell) => {
      cell.style.setProperty('white-space', 'nowrap', 'important');
    });

    // Tambahkan footer stempel info TradingForge yang rapi di bawah tabel hasil gambar
    const acc = activeAcc();
    const accLabel = acc ? `${acc.label || acc.platform}${acc.login ? ' #' + acc.login : ''}` : 'XAUUSD';
    const nowStr = new Date().toLocaleString('id-ID', {
      timeZone: 'Asia/Jakarta',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
    const footer = document.createElement('div');
    footer.style.cssText = [
      'margin-top:14px',
      'padding-top:10px',
      `border-top:1px dashed ${borderColor}`,
      'display:flex',
      'justify-content:space-between',
      'align-items:center',
      'font-size:11px',
      `color:${isDark ? '#94a3b8' : '#475569'}`,
      'font-family:Inter,system-ui,sans-serif',
    ].join(';');
    footer.innerHTML =
      `<span><strong style="color:#f59e0b">TradingForge v4</strong> • XAUUSD H1 (SOP S6-PRO • Margin Used Flat 2%)</span>` +
      `<span>Akun: <strong>${esc(accLabel)}</strong> • ${esc(nowStr)} WIB</span>`;
    clone.appendChild(footer);

    host.appendChild(clone);
    document.body.appendChild(host);

    try {
      // Pastikan lebar host menyesuaikan lebar penuh tabel bila tabel melebihi 1180px
      const innerTbl = clone.querySelector('table');
      const neededW = Math.max(1180, innerTbl ? Math.ceil(innerTbl.scrollWidth) + 56 : 1180);
      host.style.width = `${neededW}px`;
      const fullW = Math.ceil(clone.scrollWidth);
      const fullH = Math.ceil(clone.scrollHeight);

      const canvas = await window.html2canvas(clone, {
        scale: 2,
        width: fullW,
        height: fullH,
        windowWidth: fullW + 40,
        windowHeight: fullH + 40,
        scrollX: 0,
        scrollY: 0,
        backgroundColor: bgColor,
        useCORS: true,
        logging: false,
        removeContainer: true,
      });

      window.__lastMatrixCopyMeta = {
        cssWidth: fullW,
        cssHeight: fullH,
        pixelWidth: canvas.width,
        pixelHeight: canvas.height,
        viewportWidth: window.innerWidth,
      };

      return await new Promise((resolve, reject) => {
        try {
          canvas.toBlob((b) => {
            if (!b) reject(new Error('Gagal menghasilkan gambar PNG.'));
            else resolve(b);
          }, 'image/png');
        } catch (err) {
          reject(err);
        }
      });
    } finally {
      if (host.parentNode) host.parentNode.removeChild(host);
    }
  };

  let copiedOk = false;
  try {
    let blob = null;
    const canClipboardImg = Boolean(
      navigator.clipboard &&
      typeof navigator.clipboard.write === 'function' &&
      typeof window.ClipboardItem === 'function'
    );

    if (canClipboardImg) {
      // 1. Prioritas Safari/iOS/Android Chrome: passing Promise<Blob> langsung di dalam gesture klik!
      const blobPromise = renderFullMatrixBlob().then((b) => {
        blob = b;
        return b;
      });
      try {
        await navigator.clipboard.write([new window.ClipboardItem({ 'image/png': blobPromise })]);
        copiedOk = true;
      } catch (_promiseClipErr) {
        // 2. Fallback browser yang hanya menerima resolved Blob di ClipboardItem
        if (!blob) blob = await blobPromise;
        try {
          await navigator.clipboard.write([new window.ClipboardItem({ 'image/png': blob })]);
          copiedOk = true;
        } catch (_blobClipErr) {
          copiedOk = false;
        }
      }
    } else {
      blob = await renderFullMatrixBlob();
    }

    if (copiedOk) {
      toast('Gambar Matriks tersalin penuh! Siap paste (Ctrl+V / Tempel di WA).');
    } else if (blob) {
      const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
      const fname = `${filePrefix || 'TradingForge_Matriks_Pips'}_${stamp}.png`;
      let shared = false;
      // 3. Fallback HP (non-HTTPS LAN): Web Share Sheet langsung ke WA/Telegram jika tersedia
      try {
        const pngFile = new File([blob], fname, { type: 'image/png' });
        if (navigator.share && navigator.canShare && navigator.canShare({ files: [pngFile] })) {
          await navigator.share({
            files: [pngFile],
            title: 'Matriks Kinerja Bulanan TradingForge',
          });
          shared = true;
          copiedOk = true;
          toast('Gambar Matriks penuh siap dibagikan!');
        }
      } catch (shareErr) {
        if (shareErr && shareErr.name === 'AbortError') {
          shared = true;
        }
      }
      // 4. Fallback terakhir: otomatis unduh PNG resolusi penuh
      if (!shared) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = fname;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => {
          try { URL.revokeObjectURL(url); } catch {}
        }, 1500);
        toast(`Gambar penuh terunduh (${fname}) — siap kirim/paste.`);
      }
    }
  } catch (err) {
    console.error('Copy gambar matriks gagal:', err);
    toast(`Gagal menyalin gambar: ${err?.message || err}`, true);
  } finally {
    if (btnEl) {
      btnEl.disabled = false;
      if (copiedOk) {
        btnEl.innerHTML = '<i class="bi bi-check-lg"></i><span>Tersalin</span>';
        btnEl._tfRestoreTimer = setTimeout(() => {
          btnEl.innerHTML = origHtml;
          btnEl._tfRestoreTimer = null;
        }, 1600);
      } else {
        btnEl.innerHTML = origHtml;
      }
    }
  }
};

async function boot() {
  try {
    await loadAccounts(false);
    await openPage('chart');
    // 1. Realtime live tick & candle streamer setiap 2.5 detik (halus tanpa membebani scroll/menu!)
    setInterval(pollLiveTick, 2500);
    // 2. Full account/mode sync setiap 12 detik (termasuk deteksi auto-transition SMART_RECOVERY -> NORMAL)
    setInterval(async () => {
      try {
        await loadAccounts(true);
      } catch {}
    }, 12000);
  } catch (err) {
    const stage = document.getElementById('page-stage');
    if (stage) {
      stage.innerHTML = `<div class="tf-surface rounded-2xl p-6 text-rose-400 text-xs font-semibold">Gagal terhubung ke API TradingForge v4: ${esc(err.message)}</div>`;
    }
  }
}

document.addEventListener('DOMContentLoaded', boot);
