import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import {
  extractCleanYear,
  getSetting,
  hashApiKey,
  hashPassword,
  setSetting,
  verifyPassword,
  type SqliteDB,
} from '../db/index.js';
import { ALL_NOTIFICATION_EVENTS, PATEN_RULES, type NotificationEventType } from '../config/patenRules.js';
import {
  calculateFixedRiskLot,
  calculateMarginUsedLot,
  classifyBrokerPositions,
  computeFullAnalytics,
  detectSnrLevels,
  getXauusdSession,
  type Candle,
  type TradeRecord,
} from '../engine/snrEngine.js';
import { dispatchAccountNotification, formatOrderNotification } from '../engine/notifications.js';

function mapAccountRow(db: SqliteDB, row: Record<string, any>) {
  const now = Math.floor(Date.now() / 1000);
  const staleSec = getSetting<number>(db, 'stale_threshold_sec', 120);
  const lastHb = Number(row.last_heartbeat_at || 0);
  const ageSec = lastHb > 0 ? Math.max(0, now - lastHb) : 999999;
  const status = lastHb > 0 && ageSec <= staleSec ? 'ONLINE' : lastHb > 0 ? 'STALE' : 'OFFLINE';

  let positions: Array<Record<string, unknown>> = [];
  let orders: Array<Record<string, unknown>> = [];
  try { positions = JSON.parse(String(row.positions_json || '[]')); } catch { positions = []; }
  try { orders = JSON.parse(String(row.orders_json || '[]')); } catch { orders = []; }

  const classified = classifyBrokerPositions(positions, Number(row.magic_number || PATEN_RULES.defaultMagicNumber));
  const isInternal = String(row.platform || '') === 'INTERNAL' || String(row.id) === 'acc_internal_sim';
  const sym = String(row.chart_symbol || 'XAUUSD').toUpperCase();
  const brokerCandleCount = isInternal
    ? 0
    : (db.prepare("SELECT COUNT(*) as c FROM broker_charts WHERE account_id = ? AND timeframe = '1h'").get(row.id) as { c: number }).c
      || (db.prepare('SELECT COUNT(*) as c FROM broker_charts WHERE account_id = ?').get(row.id) as { c: number }).c;
  const internalMeta = db
    .prepare("SELECT bars_count FROM internal_chart_meta WHERE symbol = ? AND timeframe = '1h'")
    .get(sym) as { bars_count: number } | undefined;
  const internalCandleCount = Number(internalMeta?.bars_count || 0);
  const chartSource = isInternal
    ? 'DATABASE'
    : String(row.chart_source || 'BROKER') === 'DATABASE'
      ? 'DATABASE'
      : brokerCandleCount > 0
        ? 'BROKER'
        : internalCandleCount > 0
          ? 'DATABASE'
          : 'BROKER';
  const candleCount = chartSource === 'DATABASE' ? internalCandleCount : brokerCandleCount;
  const tradeCount = (db.prepare('SELECT COUNT(*) as c FROM trades WHERE account_id = ? AND is_deleted = 0').get(row.id) as { c: number }).c;
  const keyRow = db.prepare('SELECT key_prefix, raw_key, is_legacy FROM api_keys WHERE account_id = ? AND is_active = 1 LIMIT 1').get(row.id) as
    | { key_prefix: string; raw_key: string; is_legacy: number }
    | undefined;

  return {
    id: String(row.id),
    label: String(row.label),
    platform: String(row.platform || 'MT5'),
    isInternal,
    login: Number(row.login || 0),
    broker: String(row.broker || ''),
    server: String(row.server || ''),
    currency: String(row.currency || 'USD'),
    balance: Number(row.balance || 0),
    equity: Number(row.equity || 0),
    leverage: Number(row.leverage || 100),
    magicNumber: Number(row.magic_number || PATEN_RULES.defaultMagicNumber),
    chartSymbol: sym,
    chartSource,
    preferredChartSource: String(row.chart_source || (isInternal ? 'DATABASE' : 'BROKER')),
    timeframe: '1h',
    digits: Number(row.digits || 2),
    bid: Number(row.bid || 0),
    ask: Number(row.ask || 0),
    candleCount,
    brokerCandleCount,
    internalCandleCount,
    tradeCount,
    openPositionsCount: classified.positions.length,
    externalPositionsCount: classified.externalCount,
    tfPositionsCount: classified.tfCount,
    pendingOrdersCount: orders.length,
    positions: classified.positions,
    orders,
    executionEnabled: row.execution_enabled === 1,
    recoveryEnabled: row.recovery_enabled === 1,
    operationMode: String(row.operation_mode || 'NORMAL'),
    status: isInternal ? (lastHb > 0 && ageSec <= staleSec ? 'ONLINE' : 'INTERNAL') : status,
    lastHeartbeatAt: lastHb,
    lastHeartbeatAgeSec: ageSec,
    recommendedLot: calculateMarginUsedLot(Number(row.equity || row.balance || 10000), Number(row.leverage || 100)),
    apiKeyPrefix: keyRow?.key_prefix || '',
    apiKey: keyRow?.raw_key || '',
    isLegacyKeyCompatible: keyRow?.is_legacy === 1,
  };
}

function loadAccountTrades(db: SqliteDB, accountId: string): TradeRecord[] {
  const rows = db
    .prepare('SELECT * FROM trades WHERE account_id = ? AND is_deleted = 0 ORDER BY entry_time DESC, trade_no DESC')
    .all(accountId) as Array<Record<string, any>>;
  return rows.map((r) => {
    let extra: Record<string, any> = {};
    try { extra = JSON.parse(String(r.data_json || '{}')); } catch { extra = {}; }
    return {
      id: String(r.id),
      no: Number(r.trade_no || 0),
      symbol: String(r.symbol || 'XAUUSD'),
      type: String(r.type || 'BUY') === 'SELL' ? 'SELL' : 'BUY',
      executionType: String(r.execution_type || 'LIMIT'),
      entryPrice: Number(r.entry_price || 0),
      stopLoss: Number(r.stop_loss || 0),
      takeProfit: Number(r.take_profit || 0),
      entryTime: Number(r.entry_time || 0),
      entryDate: String(r.entry_date || ''),
      exitPrice: r.exit_price !== null ? Number(r.exit_price) : null,
      exitTime: r.exit_time !== null ? Number(r.exit_time) : null,
      exitDate: r.exit_date ? String(r.exit_date) : null,
      openedAtTime: extra.openedAtTime ? Number(extra.openedAtTime) : null,
      status: String(r.status || 'CLOSED_TP'),
      result: String(r.result || 'TP'),
      pips: Number(r.pips || 0),
      pnl: Number(r.pnl || 0),
      lot: Number(r.lot || PATEN_RULES.defaultLotSize),
      timeframe: String(r.timeframe || '1h'),
      snrDistance: Number(r.snr_distance || 0),
      snrLookbackBars: Number(r.snr_lookback_bars || PATEN_RULES.lookbackBars),
      snrLevelName: String(r.snr_level_name || ''),
      setupName: String(r.setup_name || ''),
      durationFormatted: String(r.duration_formatted || ''),
      notes: String(r.notes || ''),
    };
  });
}

function makeTradeFingerprint(t: {
  type?: string;
  entryTime?: number | null;
  entryDate?: string | null;
  entryPrice?: number | null;
  stopLoss?: number | null;
  takeProfit?: number | null;
}): string {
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

function checkDirectionalSignalSlot(
  db: SqliteDB,
  acc: Record<string, any>,
  orderType: string,
  entryPrice = 0
): { allowed: boolean; direction: 'BUY' | 'SELL'; reason?: string } {
  const direction: 'BUY' | 'SELL' = String(orderType).toUpperCase().includes('SELL') ? 'SELL' : 'BUY';
  const now = Math.floor(Date.now() / 1000);
  const magic = Number(acc.magic_number || PATEN_RULES.defaultMagicNumber);
  const maxSameDir = PATEN_RULES.maxSameDirPositions;
  const maxTotal = PATEN_RULES.maxTotalActivePositions;

  // 1. Cek sinyal QUEUED/SENT aktif di antrean
  const activeSignals = db
    .prepare(
      `SELECT id, order_type, entry_price FROM signals
       WHERE account_id = ? AND action = 'ORDER_CREATE' AND status IN ('QUEUED', 'SENT')
         AND (expires_at = 0 OR expires_at > ?)`
    )
    .all(acc.id, now) as Array<{ id: string; order_type: string; entry_price: number }>;

  let buyCount = 0;
  let sellCount = 0;
  let sameDirDetail = '';
  const sameDirPrices: number[] = [];

  for (const s of activeSignals) {
    const d = String(s.order_type || '').toUpperCase().includes('SELL') ? 'SELL' : 'BUY';
    const px = Number(s.entry_price || 0);
    if (d === 'BUY') buyCount++;
    else sellCount++;
    if (d === direction) {
      if (px > 0) sameDirPrices.push(px);
      if (!sameDirDetail) sameDirDetail = `sinyal ${s.order_type} @ ${px.toFixed(2)} (antrean)`;
    }
  }

  // 2. Cek posisi aktif milik TradingForge di broker
  let positions: Array<Record<string, unknown>> = [];
  let orders: Array<Record<string, unknown>> = [];
  try { positions = JSON.parse(String(acc.positions_json || '[]')); } catch { positions = []; }
  try { orders = JSON.parse(String(acc.orders_json || '[]')); } catch { orders = []; }

  const classified = classifyBrokerPositions(positions, magic);
  for (const rawPos of classified.positions) {
    const p = rawPos as Record<string, any>;
    if (p.source !== 'TRADINGFORGE') continue;
    const d = String(p.type || '').toUpperCase().includes('SELL') ? 'SELL' : 'BUY';
    const px = Number(p.openPrice || p.price_open || 0);
    if (d === 'BUY') buyCount++;
    else sellCount++;
    if (d === direction) {
      if (px > 0) sameDirPrices.push(px);
      if (!sameDirDetail) sameDirDetail = `posisi ${p.type} #${p.ticket} @ ${px.toFixed(2)}`;
    }
  }

  // 3. Cek pending order milik TradingForge di broker
  for (const o of orders) {
    const oMagic = Number(o.magic ?? o.magicNumber ?? 0);
    if (oMagic !== 0 && oMagic !== magic) continue;
    const d = String(o.type || o.orderType || '').toUpperCase().includes('SELL') ? 'SELL' : 'BUY';
    const px = Number(o.openPrice || o.price || 0);
    if (d === 'BUY') buyCount++;
    else sellCount++;
    if (d === direction) {
      if (px > 0) sameDirPrices.push(px);
      if (!sameDirDetail) sameDirDetail = `pending ${String(o.type || o.orderType)} @ ${px.toFixed(2)}`;
    }
  }

  if (entryPrice > 0 && sameDirPrices.some((px) => Math.abs(px - entryPrice) <= 3.0)) {
    return {
      allowed: false,
      direction,
      reason: `Ditolak (Anti-Duplikat): Sudah ada ${sameDirDetail || `posisi/sinyal ${direction} di zona harga sama`}. Posisi ke-2 searah wajib di level SNR berbeda (jarak > $3.00).`,
    };
  }
  if (direction === 'BUY' && buyCount >= maxSameDir) {
    return {
      allowed: false,
      direction,
      reason: `Ditolak: Kuota maksimal ${maxSameDir} posisi/sinyal BUY (1B-Plus B-MAX) sudah terisi.`,
    };
  }
  if (direction === 'SELL' && sellCount >= maxSameDir) {
    return {
      allowed: false,
      direction,
      reason: `Ditolak: Kuota maksimal ${maxSameDir} posisi/sinyal SELL (1B-Plus B-MAX) sudah terisi.`,
    };
  }
  if (buyCount + sellCount >= maxTotal) {
    return {
      allowed: false,
      direction,
      reason: `Ditolak: Kuota maksimal ${maxTotal} posisi/sinyal aktif total (1B-Plus B-MAX) sudah terisi.`,
    };
  }

  return { allowed: true, direction };
}

export function registerApiRoutes(app: FastifyInstance, db: SqliteDB): void {
  // Healthcheck
  app.get('/api/v1/health', async () => {
    const accounts = (db.prepare('SELECT COUNT(*) as c FROM mt_accounts').get() as { c: number }).c;
    return {
      success: true,
      service: 'trading-forge-api',
      version: '4.0.0',
      sqliteMode: 'WAL',
      accounts,
      session: getXauusdSession(),
      patenRules: PATEN_RULES,
      timestamp: new Date().toISOString(),
    };
  });

  // Auth Login & Profile
  app.post('/api/v1/auth/login', async (req, reply) => {
    const body = (req.body as Record<string, string>) || {};
    const user = db.prepare('SELECT * FROM users WHERE username = ?').get(String(body.username || '').trim()) as
      | Record<string, any>
      | undefined;
    if (!user || !verifyPassword(String(body.password || ''), String(user.password_hash))) {
      return reply.code(401).send({ success: false, error: 'Username atau kata sandi salah' });
    }
    return {
      success: true,
      user: { id: user.id, username: user.username, name: user.name, email: user.email, role: user.role },
    };
  });

  app.put('/api/v1/auth/profile', async (req) => {
    const body = (req.body as Record<string, string>) || {};
    const name = String(body.name || 'Administrator TradingForge').trim();
    const email = String(body.email || 'admin@tradingforge.id').trim();
    const newPass = String(body.password || '');
    if (newPass.length >= 6) {
      db.prepare('UPDATE users SET name = ?, email = ?, password_hash = ? WHERE id = ?').run(
        name,
        email,
        hashPassword(newPass),
        'usr_admin_1'
      );
    } else {
      db.prepare('UPDATE users SET name = ?, email = ? WHERE id = ?').run(name, email, 'usr_admin_1');
    }
    return { success: true };
  });

  // System Global Kill-Switch & Paten Rules
  app.get('/api/v1/system', async () => ({
    success: true,
    globalKillSwitch: getSetting<{ paused: boolean; reason?: string }>(db, 'global_kill_switch', { paused: false }),
    patenRules: PATEN_RULES,
    session: getXauusdSession(),
  }));

  app.post('/api/v1/system/kill-switch', async (req) => {
    const body = (req.body as Record<string, any>) || {};
    const paused = Boolean(body.paused);
    const reason = String(body.reason || '');
    setSetting(db, 'global_kill_switch', { paused, reason });
    const count = (db.prepare('SELECT COUNT(*) as c FROM mt_accounts').get() as { c: number }).c;
    return { success: true, globalKillSwitch: paused, reason, affectedAccounts: count };
  });

  // Multi-Account MT4 & MT5 List & Create (eksklusif akun broker + kirim juga internalAccount & chartDbPairs)
  app.get('/api/v1/accounts', async () => {
    const brokerRows = db
      .prepare("SELECT * FROM mt_accounts WHERE platform != 'INTERNAL' AND id != 'acc_internal_sim' ORDER BY created_at ASC")
      .all() as Array<Record<string, any>>;
    const internalRow = db
      .prepare("SELECT * FROM mt_accounts WHERE id = 'acc_internal_sim' LIMIT 1")
      .get() as Record<string, any> | undefined;
    const chartDbPairs = db
      .prepare('SELECT symbol, timeframe, source_label, bars_count, first_time, last_time, updated_at FROM internal_chart_meta ORDER BY bars_count DESC, symbol ASC')
      .all();
    const kill = getSetting<{ paused: boolean }>(db, 'global_kill_switch', { paused: false });
    return {
      success: true,
      globalKillSwitch: kill.paused,
      session: getXauusdSession(),
      patenRules: PATEN_RULES,
      accounts: brokerRows.map((r) => mapAccountRow(db, r)),
      internalAccount: internalRow ? mapAccountRow(db, internalRow) : null,
      chartDbPairs,
    };
  });

  app.post('/api/v1/accounts', async (req, reply) => {
    const body = (req.body as Record<string, any>) || {};
    const platform = String(body.platform || 'MT5').toUpperCase() === 'MT4' ? 'MT4' : 'MT5';
    const login = Number(body.login || 0);
    const label = String(body.label || `${platform} #${login || 'Baru'}`).trim();
    const broker = String(body.broker || 'MetaQuotes Ltd.').trim();
    const server = String(body.server || 'MetaQuotes-Demo').trim();
    const now = Math.floor(Date.now() / 1000);
    const id = `acc_${platform.toLowerCase()}_${login || now}_${Math.random().toString(16).slice(2, 6)}`;

    db.prepare(
      `INSERT INTO mt_accounts
       (id, label, platform, login, broker, server, currency, balance, equity, leverage, magic_number,
        chart_symbol, timeframe, digits, execution_enabled, recovery_enabled, operation_mode, status, created_at, chart_source)
       VALUES (?, ?, ?, ?, ?, ?, 'USD', ?, ?, ?, ?, ?, '1h', 2, ?, 1, 'NORMAL', 'OFFLINE', ?, 'BROKER')`
    ).run(
      id,
      label,
      platform,
      login,
      broker,
      server,
      Number(body.balance || 0),
      Number(body.equity || body.balance || 0),
      Number(body.leverage || 100),
      Number(body.magicNumber || PATEN_RULES.defaultMagicNumber),
      String(body.chartSymbol || 'XAUUSD').toUpperCase(),
      body.executionEnabled ? 1 : 0,
      now
    );

    const useLegacy = Boolean(body.useLegacyKey);
    const rawKey = useLegacy
      ? String(body.customApiKey || process.env.DEFAULT_LEGACY_API_KEY || 'tf_live_3cf375561b08a7fa')
      : `tf_${platform.toLowerCase()}_${crypto.randomBytes(10).toString('hex')}`;

    db.prepare(
      `INSERT OR REPLACE INTO api_keys (id, account_id, key_hash, key_prefix, raw_key, is_legacy, is_active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?)`
    ).run(
      `key_${id}`,
      id,
      hashApiKey(rawKey),
      `${rawKey.slice(0, 10)}...${rawKey.slice(-4)}`,
      rawKey,
      useLegacy ? 1 : 0,
      now
    );

    const row = db.prepare('SELECT * FROM mt_accounts WHERE id = ?').get(id) as Record<string, any>;
    return reply.code(201).send({ success: true, account: mapAccountRow(db, row) });
  });

  // Hapus akun MT4/MT5 -> BERSIHKAN TOTAL semua data broker_charts & data akun tersebut (KECUALI internal_charts Database Chart!)
  app.delete('/api/v1/accounts/:accountId', async (req, reply) => {
    const { accountId } = req.params as { accountId: string };
    if (accountId === 'acc_internal_sim') {
      return reply.code(400).send({ success: false, error: 'Mode Internal Database Chart tidak dapat dihapus.' });
    }
    const deletedBrokerCandles = (
      db.prepare('SELECT COUNT(*) as c FROM broker_charts WHERE account_id = ?').get(accountId) as { c: number }
    ).c;

    db.exec('BEGIN');
    try {
      db.prepare('DELETE FROM broker_charts WHERE account_id = ?').run(accountId);
      db.prepare('DELETE FROM heartbeats WHERE account_id = ?').run(accountId);
      db.prepare('DELETE FROM signals WHERE account_id = ?').run(accountId);
      db.prepare('DELETE FROM execution_acks WHERE account_id = ?').run(accountId);
      db.prepare('DELETE FROM api_keys WHERE account_id = ?').run(accountId);
      db.prepare('DELETE FROM trades WHERE account_id = ?').run(accountId);
      db.prepare('DELETE FROM backtest_runs WHERE account_id = ?').run(accountId);
      db.prepare('DELETE FROM account_notification_rules WHERE account_id = ?').run(accountId);
      db.prepare('DELETE FROM mt_accounts WHERE id = ?').run(accountId);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    return { success: true, deletedBrokerCandles };
  });

  // Switch Sumber Chart per akun (BROKER vs DATABASE Chart) & Pair aktif
  app.patch('/api/v1/accounts/:accountId/chart-source', async (req, reply) => {
    const { accountId } = req.params as { accountId: string };
    const body = (req.body as Record<string, any>) || {};
    const acc = db.prepare('SELECT * FROM mt_accounts WHERE id = ?').get(accountId) as Record<string, any> | undefined;
    if (!acc) return reply.code(404).send({ success: false, error: 'Account not found' });

    const isInternal = acc.platform === 'INTERNAL' || acc.id === 'acc_internal_sim';
    const nextSource = isInternal
      ? 'DATABASE'
      : String(body.chartSource || acc.chart_source || 'BROKER').toUpperCase() === 'DATABASE'
        ? 'DATABASE'
        : 'BROKER';
    const nextSym = String(body.symbol || acc.chart_symbol || 'XAUUSD').toUpperCase().replace(/[^A-Z0-9._-]/g, '');

    db.prepare('UPDATE mt_accounts SET chart_source = ?, chart_symbol = ? WHERE id = ?').run(nextSource, nextSym || 'XAUUSD', accountId);
    const updated = db.prepare('SELECT * FROM mt_accounts WHERE id = ?').get(accountId) as Record<string, any>;
    return { success: true, account: mapAccountRow(db, updated) };
  });

  // Per-Account Execution ON/OFF & Operation Mode (NORMAL vs SMART_RECOVERY)
  app.patch('/api/v1/accounts/:accountId/execution', async (req, reply) => {
    const { accountId } = req.params as { accountId: string };
    const body = (req.body as Record<string, any>) || {};
    const existing = db.prepare('SELECT * FROM mt_accounts WHERE id = ?').get(accountId) as Record<string, any> | undefined;
    if (!existing) return reply.code(404).send({ success: false, error: 'Account not found' });

    const execOn = body.executionEnabled !== undefined ? (body.executionEnabled ? 1 : 0) : existing.execution_enabled;
    const recOn = body.recoveryEnabled !== undefined ? (body.recoveryEnabled ? 1 : 0) : existing.recovery_enabled;
    let opMode = body.operationMode === 'SMART_RECOVERY' || body.operationMode === 'NORMAL'
      ? body.operationMode
      : existing.operation_mode;

    // Jika diminta masuk SMART_RECOVERY, cek apakah ada posisi luar TF; jika 0, tetap NORMAL
    let positions: Array<Record<string, unknown>> = [];
    try { positions = JSON.parse(String(existing.positions_json || '[]')); } catch { positions = []; }
    const classified = classifyBrokerPositions(positions, Number(existing.magic_number || PATEN_RULES.defaultMagicNumber));
    if (opMode === 'SMART_RECOVERY' && classified.externalCount === 0 && !body.forceRecoveryMode) {
      opMode = 'NORMAL';
    }

    // Sinkronkan modal/equity awal Internal Chart jika dikirim dari UI backtest
    const isInternal = existing.platform === 'INTERNAL' || accountId === 'acc_internal_sim';
    if (isInternal && body.initialEquity !== undefined) {
      const nextEq = Math.max(100, Number(body.initialEquity) || 10000);
      const floating = positions.reduce((s, p) => s + Number((p as Record<string, any>).profit || 0), 0);
      setSetting(db, 'internal_bt_initial_equity', nextEq);
      db.prepare('UPDATE mt_accounts SET balance = ?, equity = ?, execution_enabled = ?, recovery_enabled = ?, operation_mode = ? WHERE id = ?').run(
        nextEq,
        Number((nextEq + floating).toFixed(2)),
        execOn,
        recOn,
        opMode,
        accountId
      );
    } else {
      db.prepare('UPDATE mt_accounts SET execution_enabled = ?, recovery_enabled = ?, operation_mode = ? WHERE id = ?').run(
        execOn,
        recOn,
        opMode,
        accountId
      );
    }
    const updated = db.prepare('SELECT * FROM mt_accounts WHERE id = ?').get(accountId) as Record<string, any>;
    return { success: true, account: mapAccountRow(db, updated) };
  });

  // Ultra-lightweight Realtime Live Tick & Latest M30 Bar (dipanggil 1-2 detik sekali oleh Live Chart SPA)
  app.get('/api/v1/accounts/:accountId/live-tick', async (req, reply) => {
    const { accountId } = req.params as { accountId: string };
    const acc = db.prepare('SELECT * FROM mt_accounts WHERE id = ?').get(accountId) as Record<string, any> | undefined;
    if (!acc) return reply.code(404).send({ success: false, error: 'Account not found' });

    const mapped = mapAccountRow(db, acc);
    const lastBar =
      mapped.chartSource === 'DATABASE'
        ? (db.prepare("SELECT time, open, high, low, close, volume FROM internal_charts WHERE symbol = ? AND timeframe = '1h' ORDER BY time DESC LIMIT 1").get(mapped.chartSymbol) as Record<string, number> | undefined)
        : (db.prepare("SELECT time, open, high, low, close, volume FROM broker_charts WHERE account_id = ? AND timeframe = '1h' ORDER BY time DESC LIMIT 1").get(accountId) as Record<string, number> | undefined) ||
          (db.prepare('SELECT time, open, high, low, close, volume FROM broker_charts WHERE account_id = ? ORDER BY time DESC LIMIT 1').get(accountId) as Record<string, number> | undefined);

    return {
      success: true,
      accountId,
      platform: mapped.platform,
      chartSource: mapped.chartSource,
      status: mapped.status,
      operationMode: mapped.operationMode,
      bid: mapped.bid || Number(lastBar?.close || 0),
      ask: mapped.ask || Number(lastBar?.close || 0),
      balance: mapped.balance,
      equity: mapped.equity,
      leverage: mapped.leverage,
      recommendedLot: mapped.recommendedLot,
      marginUsedUsd: Number(((mapped.equity || mapped.balance || 0) * (PATEN_RULES.marginRiskPercent / 100)).toFixed(2)),
      lastHeartbeatAt: mapped.lastHeartbeatAt,
      lastHeartbeatAgeSec: mapped.lastHeartbeatAgeSec,
      openPositionsCount: mapped.openPositionsCount,
      externalPositionsCount: mapped.externalPositionsCount,
      lastBar: lastBar || null,
    };
  });

  // Per-Account Chart Data (Timeframe baku H1) — Otomatis pilih BROKER atau DATABASE Chart (internal_charts)
  app.get('/api/v1/accounts/:accountId/chart', async (req, reply) => {
    const { accountId } = req.params as { accountId: string };
    const q = (req.query as Record<string, string>) || {};
    const limit = Math.min(200000, Math.max(100, Number(q.limit || 5000)));
    const acc = db.prepare('SELECT * FROM mt_accounts WHERE id = ?').get(accountId) as Record<string, any> | undefined;
    if (!acc) return reply.code(404).send({ success: false, error: 'Account not found' });

    const isInternal = acc.platform === 'INTERNAL' || acc.id === 'acc_internal_sim';
    const symbol = String(q.symbol || acc.chart_symbol || 'XAUUSD').toUpperCase();
    const reqSource = String(q.source || 'auto').toLowerCase();
    const prefSource = String(acc.chart_source || (isInternal ? 'DATABASE' : 'BROKER')).toUpperCase();

    const brokerCount = isInternal
      ? 0
      : (db.prepare("SELECT COUNT(*) as c FROM broker_charts WHERE account_id = ? AND timeframe = '1h'").get(accountId) as { c: number }).c;
    const internalCount = (
      db.prepare("SELECT COUNT(*) as c FROM internal_charts WHERE symbol = ? AND timeframe = '1h'").get(symbol) as { c: number }
    ).c;

    let useDatabase = false;
    if (isInternal || reqSource === 'database') useDatabase = true;
    else if (reqSource === 'broker') useDatabase = false;
    else if (prefSource === 'DATABASE') useDatabase = true;
    else if (brokerCount === 0 && internalCount > 0) useDatabase = true;

    let rows: Candle[] = [];
    if (useDatabase) {
      rows = db
        .prepare(
          `SELECT time, open, high, low, close, volume
           FROM internal_charts
           WHERE symbol = ? AND timeframe = '1h'
           ORDER BY time DESC
           LIMIT ?`
        )
        .all(symbol, limit) as unknown as Candle[];
    } else {
      rows = db
        .prepare(
          `SELECT time, open, high, low, close, volume
           FROM broker_charts
           WHERE account_id = ? AND timeframe = '1h'
           ORDER BY time DESC
           LIMIT ?`
        )
        .all(accountId, limit) as unknown as Candle[];
      if (rows.length === 0) {
        rows = db
          .prepare(
            `SELECT time, open, high, low, close, volume
             FROM broker_charts
             WHERE account_id = ?
             ORDER BY time DESC
             LIMIT ?`
          )
          .all(accountId, limit) as unknown as Candle[];
      }
    }
    rows.reverse();

    const snrLevels = detectSnrLevels(rows);
    const availablePairs = db
      .prepare('SELECT symbol, timeframe, source_label, bars_count, first_time, last_time FROM internal_chart_meta ORDER BY bars_count DESC, symbol ASC')
      .all();

    return {
      success: true,
      accountId,
      symbol,
      timeframe: '1h',
      broker: useDatabase ? 'Database Chart Internal' : acc.broker,
      chartSource: useDatabase ? 'DATABASE' : 'BROKER',
      brokerCandleCount: brokerCount,
      internalCandleCount: internalCount,
      totalAvailableBars: useDatabase ? internalCount : brokerCount,
      candleCount: rows.length,
      candles: rows,
      snrLevels,
      availablePairs,
    };
  });

  // ==================== DATABASE CHART (INTERNAL HISTORICAL PAIR DB — ANTI HAPUS SAAT AKUN DIHAPUS) ====================
  function recomputeInternalChartMeta(symbol: string, timeframe: string, sourceLabel: string) {
    const stat = db
      .prepare('SELECT COUNT(*) as c, COALESCE(MIN(time), 0) as mn, COALESCE(MAX(time), 0) as mx FROM internal_charts WHERE symbol = ? AND timeframe = ?')
      .get(symbol, timeframe) as { c: number; mn: number; mx: number };
    const now = Math.floor(Date.now() / 1000);
    if (stat.c === 0) {
      db.prepare('DELETE FROM internal_chart_meta WHERE symbol = ? AND timeframe = ?').run(symbol, timeframe);
    } else {
      db.prepare(
        `INSERT INTO internal_chart_meta (symbol, timeframe, source_label, bars_count, first_time, last_time, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(symbol, timeframe) DO UPDATE SET
           source_label = excluded.source_label,
           bars_count = excluded.bars_count,
           first_time = excluded.first_time,
           last_time = excluded.last_time,
           updated_at = excluded.updated_at`
      ).run(symbol, timeframe, sourceLabel, stat.c, stat.mn, stat.mx, now);
    }
    return stat;
  }

  function parseTimestampLoose(val: unknown): number {
    if (typeof val === 'number' && Number.isFinite(val)) {
      return val > 1e11 ? Math.floor(val / 1000) : Math.floor(val);
    }
    const s = String(val || '').trim();
    if (!s) return 0;
    if (/^\d{9,13}$/.test(s)) {
      const n = Number(s);
      return n > 1e11 ? Math.floor(n / 1000) : Math.floor(n);
    }
    // Format MT4/MT5 / HuggingFace: "2004.06.11 07:00" atau "2025-09-30 19:00:00"
    const normalized = s.replace(/\./g, '-').replace(' ', 'T');
    const iso = normalized.endsWith('Z') || /[+-]\d{2}:?\d{2}$/.test(normalized) ? normalized : `${normalized}Z`;
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0;
  }

  function parseUploadedCandles(body: Record<string, any>): Candle[] {
    const out: Candle[] = [];
    const pushClean = (t: number, o: number, h: number, l: number, c: number, v = 0) => {
      if (!t || t < 631152000 || !Number.isFinite(o) || !Number.isFinite(c) || o <= 0 || c <= 0) return;
      const hi = Math.max(Number.isFinite(h) ? h : o, o, c);
      const lo = Math.min(Number.isFinite(l) ? l : o, o, c);
      if (lo <= 0) return;
      out.push({
        time: t,
        open: Number(o.toFixed(4)),
        high: Number(hi.toFixed(4)),
        low: Number(lo.toFixed(4)),
        close: Number(c.toFixed(4)),
        volume: Number.isFinite(v) ? v : 0,
      });
    };

    if (Array.isArray(body.candles)) {
      for (const r of body.candles) {
        pushClean(
          parseTimestampLoose(r.time ?? r.timestamp ?? r.Date ?? r.date ?? r.datetime),
          Number(r.open ?? r.Open ?? 0),
          Number(r.high ?? r.High ?? 0),
          Number(r.low ?? r.Low ?? 0),
          Number(r.close ?? r.Close ?? 0),
          Number(r.volume ?? r.Volume ?? r.tick_volume ?? 0)
        );
      }
      return out;
    }

    const raw = String(body.rawText || '').trim();
    if (!raw) return out;

    // 1. JSON array
    if (raw.startsWith('[')) {
      try {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) return parseUploadedCandles({ candles: arr });
      } catch {}
    }

    // 2. JSONL (satu JSON object per baris)
    if (raw.startsWith('{')) {
      for (const line of raw.split(/\r?\n/)) {
        const s = line.trim();
        if (!s || !s.startsWith('{')) continue;
        try {
          const r = JSON.parse(s);
          pushClean(
            parseTimestampLoose(r.time ?? r.timestamp ?? r.Date ?? r.date ?? r.datetime),
            Number(r.open ?? r.Open ?? 0),
            Number(r.high ?? r.High ?? 0),
            Number(r.low ?? r.Low ?? 0),
            Number(r.close ?? r.Close ?? 0),
            Number(r.volume ?? r.Volume ?? 0)
          );
        } catch {}
      }
      return out;
    }

    // 3. CSV / TSV (MT4/MT5, Dukascopy, Yahoo, TradingView)
    const lines = raw.split(/\r?\n/);
    for (const line of lines) {
      const s = line.trim();
      if (!s || /^(date|time|timestamp|<date>)/i.test(s)) continue;
      const sep = s.includes('\t') ? '\t' : s.includes(';') ? ';' : ',';
      const cols = s.split(sep).map((x) => x.trim().replace(/^"|"$/g, ''));
      if (cols.length >= 6 && /^\d{4}[.-]\d{2}[.-]\d{2}$/.test(cols[0]) && /^\d{2}:\d{2}/.test(cols[1])) {
        // MT4/MT5 split date + time columns: YYYY.MM.DD,HH:MM,O,H,L,C,V
        pushClean(
          parseTimestampLoose(`${cols[0]} ${cols[1]}`),
          Number(cols[2]),
          Number(cols[3]),
          Number(cols[4]),
          Number(cols[5]),
          Number(cols[6] || 0)
        );
      } else if (cols.length >= 5) {
        pushClean(
          parseTimestampLoose(cols[0]),
          Number(cols[1]),
          Number(cols[2]),
          Number(cols[3]),
          Number(cols[4]),
          Number(cols[5] || 0)
        );
      }
    }
    return out;
  }

  app.get('/api/v1/chart-db', async () => {
    const pairs = db
      .prepare('SELECT symbol, timeframe, source_label, bars_count, first_time, last_time, updated_at FROM internal_chart_meta ORDER BY bars_count DESC, symbol ASC')
      .all();
    return { success: true, pairs };
  });

  app.post('/api/v1/chart-db/import', async (req, reply) => {
    const body = (req.body as Record<string, any>) || {};
    const symbol = String(body.symbol || 'XAUUSD').toUpperCase().replace(/[^A-Z0-9._-]/g, '') || 'XAUUSD';
    const timeframe = String(body.timeframe || '1h');
    const sourceLabel = String(body.sourceLabel || 'Upload Database Chart').trim();
    const parsed = parseUploadedCandles(body);

    if (parsed.length === 0) {
      return reply.code(400).send({
        success: false,
        error: 'Format data candle tidak dikenali atau kosong. Gunakan CSV/JSON/JSONL dengan kolom Date/Time, Open, High, Low, Close.',
      });
    }

    const stmt = db.prepare(
      `INSERT OR REPLACE INTO internal_charts (symbol, timeframe, time, open, high, low, close, volume, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    db.exec('BEGIN');
    try {
      for (const c of parsed) {
        stmt.run(symbol, timeframe, c.time, c.open, c.high, c.low, c.close, Number(c.volume || 0), sourceLabel);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    const stat = recomputeInternalChartMeta(symbol, timeframe, sourceLabel);
    return reply.code(201).send({
      success: true,
      symbol,
      timeframe,
      imported: parsed.length,
      totalBars: stat.c,
      firstTime: stat.mn,
      lastTime: stat.mx,
    });
  });

  app.post('/api/v1/chart-db/sync-internet', async (req, reply) => {
    const body = (req.body as Record<string, any>) || {};
    const symbol = String(body.symbol || 'XAUUSD').toUpperCase().replace(/[^A-Z0-9._-]/g, '') || 'XAUUSD';
    const provider = String(body.provider || 'dukascopy').toLowerCase(); // dukascopy | yahoo | auto
    const fromStr = String(body.fromDate || '').trim();
    const toStr = String(body.toDate || '').trim();

    const saveRows = (rows: Candle[], sourceLabel: string) => {
      const stmt = db.prepare(
        `INSERT OR REPLACE INTO internal_charts (symbol, timeframe, time, open, high, low, close, volume, source)
         VALUES (?, '1h', ?, ?, ?, ?, ?, ?, ?)`
      );
      let synced = 0;
      db.exec('BEGIN');
      try {
        for (const c of rows) {
          if (!c.time || !Number.isFinite(c.open) || !Number.isFinite(c.close) || c.open <= 0 || c.close <= 0) continue;
          const hi = Math.max(Number.isFinite(c.high) ? c.high : c.open, c.open, c.close);
          const lo = Math.min(Number.isFinite(c.low) ? c.low : c.open, c.open, c.close);
          if (lo <= 0) continue;
          stmt.run(symbol, c.time, Number(c.open.toFixed(4)), Number(hi.toFixed(4)), Number(lo.toFixed(4)), Number(c.close.toFixed(4)), Number(c.volume || 0), sourceLabel);
          synced++;
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      const prevMeta = db
        .prepare("SELECT source_label FROM internal_chart_meta WHERE symbol = ? AND timeframe = '1h'")
        .get(symbol) as { source_label: string } | undefined;
      const finalLabel = prevMeta?.source_label && !prevMeta.source_label.includes(sourceLabel)
        ? `${prevMeta.source_label} + ${sourceLabel}`
        : sourceLabel;
      const stat = recomputeInternalChartMeta(symbol, '1h', finalLabel);
      return { synced, stat };
    };

    const DUKA_MAP: Record<string, string> = {
      XAUUSD: 'xauusd',
      XAGUSD: 'xagusd',
      EURUSD: 'eurusd',
      GBPUSD: 'gbpusd',
      USDJPY: 'usdjpy',
      AUDUSD: 'audusd',
      USDCAD: 'usdcad',
      USDCHF: 'usdchf',
      BTCUSD: 'btcusd',
      ETHUSD: 'ethusd',
    };

    let dukaErrMsg = '';
    if (provider === 'dukascopy' || provider === 'auto') {
      const instrument = DUKA_MAP[symbol] || symbol.toLowerCase();
      try {
        const dukaMod = (await import('dukascopy-node')) as any;
        const getHistoricalRates = dukaMod.getHistoricalRates || dukaMod.default?.getHistoricalRates;
        const toDate = toStr ? new Date(toStr) : new Date();
        const fromDate = fromStr ? new Date(fromStr) : new Date(toDate.getTime() - 365 * 24 * 3600 * 1000);
        const data = await getHistoricalRates({
          instrument,
          dates: { from: fromDate, to: toDate },
          timeframe: 'h1',
          format: 'json',
          volumes: true,
          batchSize: 10,
          pauseBetweenBatchesMs: 500,
          retryCount: 2,
        });
        const candles: Candle[] = (Array.isArray(data) ? data : []).map((r: any) => ({
          time: parseTimestampLoose(r.timestamp ?? r.time),
          open: Number(r.open),
          high: Number(r.high),
          low: Number(r.low),
          close: Number(r.close),
          volume: Number(r.volume || 0),
        }));
        if (candles.length > 0) {
          const { synced, stat } = saveRows(candles, `Dukascopy H1 (${instrument})`);
          return {
            success: true,
            provider: 'dukascopy',
            symbol,
            instrument,
            synced,
            totalBars: stat.c,
            firstTime: stat.mn,
            lastTime: stat.mx,
          };
        }
        dukaErrMsg = `Dukascopy mengembalikan 0 candle untuk ${instrument}.`;
      } catch (err) {
        const rawMsg = err instanceof Error ? err.message : String(err);
        dukaErrMsg = rawMsg.toLowerCase().includes('fetch failed') || rawMsg.includes('ECONNREFUSED')
          ? 'Server datafeed.dukascopy.com terblokir DNS ISP lokal. Gunakan di VPS / jaringan terbuka, pilih provider Yahoo Finance, atau unggah file CSV/JSON hasil dukascopy-node.'
          : `Dukascopy Error: ${rawMsg}`;
      }
      if (provider === 'dukascopy') {
        return reply.code(502).send({ success: false, error: dukaErrMsg });
      }
    }

    const YAHOO_MAP: Record<string, string> = {
      XAUUSD: 'GC=F',
      XAGUSD: 'SI=F',
      EURUSD: 'EURUSD=X',
      GBPUSD: 'GBPUSD=X',
      USDJPY: 'JPY=X',
      AUDUSD: 'AUDUSD=X',
      USDCAD: 'CAD=X',
      BTCUSD: 'BTC-USD',
      ETHUSD: 'ETH-USD',
    };
    const yTicker = YAHOO_MAP[symbol] || `${symbol}=X`;
    try {
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yTicker)}?interval=1h&range=730d`;
      const resp = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 TradingForge/4.0' } });
      if (!resp.ok) {
        return reply.code(502).send({ success: false, error: `Gagal mengunduh dari internet (${yTicker}: HTTP ${resp.status})` });
      }
      const data = (await resp.json()) as Record<string, any>;
      const res = data?.chart?.result?.[0];
      const tsArr: number[] = res?.timestamp || [];
      const q = res?.indicators?.quote?.[0] || {};
      const rows: Candle[] = [];
      for (let i = 0; i < tsArr.length; i++) {
        rows.push({
          time: Number(tsArr[i]),
          open: Number(q.open?.[i]),
          high: Number(q.high?.[i]),
          low: Number(q.low?.[i]),
          close: Number(q.close?.[i]),
          volume: Number(q.volume?.[i] || 0),
        });
      }
      const { synced, stat } = saveRows(rows, `Yahoo Finance H1 (${yTicker})`);
      return {
        success: true,
        provider: 'yahoo',
        fallbackFromDukascopy: Boolean(dukaErrMsg),
        dukascopyNote: dukaErrMsg || undefined,
        symbol,
        ticker: yTicker,
        synced,
        totalBars: stat.c,
        firstTime: stat.mn,
        lastTime: stat.mx,
      };
    } catch (err) {
      return reply.code(502).send({ success: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete('/api/v1/chart-db/:symbol', async (req) => {
    const { symbol } = req.params as { symbol: string };
    const sym = String(symbol || '').toUpperCase();
    const removed = (db.prepare('SELECT COUNT(*) as c FROM internal_charts WHERE symbol = ?').get(sym) as { c: number }).c;
    db.prepare('DELETE FROM internal_charts WHERE symbol = ?').run(sym);
    db.prepare('DELETE FROM internal_chart_meta WHERE symbol = ?').run(sym);
    return { success: true, symbol: sym, removed };
  });

  // Per-Account Trades (Journal) + Manual Add + Delete
  app.get('/api/v1/accounts/:accountId/trades', async (req) => {
    const { accountId } = req.params as { accountId: string };
    const trades = loadAccountTrades(db, accountId);
    return { success: true, accountId, count: trades.length, trades };
  });

  app.post('/api/v1/accounts/:accountId/trades', async (req, reply) => {
    const { accountId } = req.params as { accountId: string };
    const b = (req.body as Record<string, any>) || {};
    const now = Math.floor(Date.now() / 1000);
    const id = `man_${now}_${Math.random().toString(16).slice(2, 6)}`;
    const maxNo = (db.prepare('SELECT COALESCE(MAX(trade_no), 0) as m FROM trades WHERE account_id = ?').get(accountId) as { m: number }).m;
    const entryDate = String(b.entryDate || new Date().toISOString().slice(0, 16).replace('T', ' '));
    const pips = Number(b.pips || 0);
    const lot = Number(b.lot || PATEN_RULES.defaultLotSize);
    const pnl = Number(b.pnl ?? pips * 10 * lot);
    const res = String(b.result || 'TP').toUpperCase();

    db.prepare(
      `INSERT INTO trades
       (id, account_id, trade_no, symbol, type, execution_type, entry_price, stop_loss, take_profit,
        entry_time, entry_date, status, result, pips, pnl, lot, timeframe, snr_distance, snr_lookback_bars,
        snr_level_name, setup_name, duration_formatted, notes, year, data_json, is_deleted, created_at)
       VALUES (?, ?, ?, 'XAUUSD', ?, 'LIMIT', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '1h', 0, 1500, ?, ?, 'Manual', ?, ?, '{}', 0, ?)`
    ).run(
      id,
      accountId,
      maxNo + 1,
      String(b.type || 'BUY').toUpperCase(),
      Number(b.entryPrice || 0),
      Number(b.stopLoss || 0),
      Number(b.takeProfit || 0),
      now,
      entryDate,
      res === 'TP' ? 'CLOSED_TP' : res === 'SL' ? 'CLOSED_SL' : res,
      res,
      pips,
      pnl,
      lot,
      String(b.snrLevelName || 'Support/Resistance S1/R1'),
      String(b.setupName || 'Input Manual ForgeSNR'),
      String(b.notes || ''),
      extractCleanYear(entryDate, now),
      now
    );

    return reply.code(201).send({ success: true, id });
  });

  app.delete('/api/v1/accounts/:accountId/trades', async (req) => {
    const { accountId } = req.params as { accountId: string };
    const before = (db.prepare('SELECT COUNT(*) as c FROM trades WHERE account_id = ? AND is_deleted = 0').get(accountId) as { c: number }).c;
    db.prepare('UPDATE trades SET is_deleted = 1 WHERE account_id = ? AND is_deleted = 0').run(accountId);
    return { success: true, cleared: before };
  });

  app.delete('/api/v1/accounts/:accountId/trades/:tradeId', async (req) => {
    const { accountId, tradeId } = req.params as { accountId: string; tradeId: string };
    db.prepare('UPDATE trades SET is_deleted = 1 WHERE account_id = ? AND id = ?').run(accountId, tradeId);
    return { success: true };
  });

  // Per-Account Stats (Full KPIs + Calendar Pips Matrix + Yearly + Monthly + SNR + Streaks)
  // Otomatis mengikuti Equity akun MT4/MT5 + rumus Lot Margin Used 2% (bukan input manual)
  app.get('/api/v1/accounts/:accountId/stats', async (req) => {
    const { accountId } = req.params as { accountId: string };
    const q = (req.query as Record<string, string>) || {};
    const acc = db.prepare('SELECT equity, balance, leverage FROM mt_accounts WHERE id = ?').get(accountId) as
      | { equity?: number; balance?: number; leverage?: number }
      | undefined;
    const accEquity = Number(acc?.equity || acc?.balance || PATEN_RULES.defaultInitialCapital);
    const accLeverage = Number(acc?.leverage || 100);
    const isInternal = accountId === 'acc_internal_sim';
    const internalStartEq = isInternal ? getSetting<number>(db, 'internal_bt_initial_equity', accEquity) : accEquity;
    const initialCapital = q.modal ? Number(q.modal) : (isInternal && internalStartEq >= 100 ? internalStartEq : accEquity);
    const lot = q.lot
      ? Number(q.lot)
      : calculateMarginUsedLot(initialCapital, accLeverage, PATEN_RULES.marginRiskPercent);
    const trades = loadAccountTrades(db, accountId);
    const analytics = computeFullAnalytics(trades, initialCapital, lot);
    return {
      success: true,
      accountId,
      patenRules: PATEN_RULES,
      equityBase: initialCapital,
      leverage: accLeverage,
      marginUsedLot: lot,
      marginRiskPercent: PATEN_RULES.marginRiskPercent,
      ...analytics,
    };
  });

  // Per-Account Signals Queue & Execution ACKs + Place Order (Locked LIMIT paten)
  app.get('/api/v1/accounts/:accountId/execution', async (req, reply) => {
    const { accountId } = req.params as { accountId: string };
    const acc = db.prepare('SELECT * FROM mt_accounts WHERE id = ?').get(accountId) as Record<string, any> | undefined;
    if (!acc) return reply.code(404).send({ success: false, error: 'Account not found' });

    const mapped = mapAccountRow(db, acc);
    const signals = db
      .prepare("SELECT * FROM signals WHERE account_id = ? AND status IN ('QUEUED', 'SENT') ORDER BY created_at DESC LIMIT 40")
      .all(accountId);
    const acks = db
      .prepare('SELECT * FROM execution_acks WHERE account_id = ? ORDER BY executed_at DESC LIMIT 40')
      .all(accountId);

    return {
      success: true,
      account: mapped,
      positions: mapped.positions,
      orders: mapped.orders,
      signalQueue: signals,
      recentAcks: acks,
    };
  });

  app.delete('/api/v1/accounts/:accountId/signals/:signalId', async (req) => {
    const { accountId, signalId } = req.params as { accountId: string; signalId: string };
    const now = Math.floor(Date.now() / 1000);
    const sig = db
      .prepare('SELECT * FROM signals WHERE account_id = ? AND id = ?')
      .get(accountId, signalId) as Record<string, any> | undefined;
    const acc = db
      .prepare('SELECT * FROM mt_accounts WHERE id = ?')
      .get(accountId) as Record<string, any> | undefined;

    db.prepare("UPDATE signals SET status = 'CANCELLED', updated_at = ? WHERE account_id = ? AND id = ?").run(
      now,
      accountId,
      signalId
    );

    if (sig && acc && String(sig.action || '') === 'ORDER_CREATE' && String(sig.status || '') !== 'CANCELLED') {
      const expHrs = sig.created_at && sig.expires_at > sig.created_at
        ? Math.max(1, Math.round((Number(sig.expires_at) - Number(sig.created_at)) / 3600))
        : PATEN_RULES.staleLimitHours;
      const msg = formatOrderNotification({
        eventType: 'ORDER_CANCEL',
        symbol: String(sig.symbol || acc.chart_symbol || 'XAUUSD'),
        orderType: String(sig.order_type || 'BUY_LIMIT'),
        entryPrice: Number(sig.entry_price || 0),
        stopLoss: Number(sig.stop_loss || 0),
        takeProfit: Number(sig.take_profit || 0),
        lot: Number(sig.lot || 0.01),
        equity: Number(acc.equity || acc.balance || 0),
        broker: String(acc.broker || 'MetaQuotes Ltd.'),
        server: String(acc.server || '-'),
        platform: String(acc.platform || 'MT5'),
        login: Number(acc.login || 0),
        ticket: Number(sig.ticket || 0),
        timestampSec: now,
        expiredHours: expHrs,
        expiresAtSec: Number(sig.expires_at || now + expHrs * 3600),
      });
      void dispatchAccountNotification(db, accountId, 'ORDER_CANCEL', msg);
    }

    return { success: true };
  });

  app.post('/api/v1/accounts/:accountId/signals', async (req, reply) => {
    const { accountId } = req.params as { accountId: string };
    const body = (req.body as Record<string, any>) || {};
    const acc = db.prepare('SELECT * FROM mt_accounts WHERE id = ?').get(accountId) as Record<string, any> | undefined;
    if (!acc) return reply.code(404).send({ success: false, error: 'Account not found' });

    const kill = getSetting<{ paused: boolean }>(db, 'global_kill_switch', { paused: false });
    const action = String(body.action || 'ORDER_CREATE').toUpperCase();

    // Aturan Paten: Dilarang keras mengintervensi TP/SL posisi yang sudah running (Fixed TP/SL!)
    if (action === 'MODIFY_SL' || action === 'MODIFY_TP' || action === 'MODIFY_SL_TP' || action === 'MOVE_BE') {
      return reply.code(409).send({
        success: false,
        error: 'Ditolak (Aturan Paten): Posisi yang sudah running tidak boleh diintervensi TP/SL-nya (wajib Fixed TP/SL tanpa BE/trailing).',
      });
    }

    if (action === 'ORDER_CREATE' && (kill.paused || acc.execution_enabled !== 1)) {
      return reply.code(409).send({
        success: false,
        error: kill.paused ? 'Global Kill-Switch sedang aktif (semua eksekusi dijeda)' : 'Eksekusi akun ini sedang dinonaktifkan (OFF)',
      });
    }

    const now = Math.floor(Date.now() / 1000);
    const sigId = `sig_${now}_${Math.random().toString(16).slice(2, 6)}`;
    // Paten rule: ORDER_CREATE defaults strictly to BUY_LIMIT / SELL_LIMIT
    const rawType = String(body.orderType || 'BUY_LIMIT').toUpperCase();
    const orderType = action === 'ORDER_CREATE' && rawType !== 'BUY_LIMIT' && rawType !== 'SELL_LIMIT'
      ? (rawType.includes('SELL') ? 'SELL_LIMIT' : 'BUY_LIMIT')
      : rawType;

    // Aturan Paten Dinamis (SNR + Daily Range ADR-14):
    // 1. Batas plafon SL & TP maksimal 500 pips ($50.00 / 50 poin XAUUSD) dan wajib RR >= 1:1
    // 2. Jeda pemasangan pending order baru saat News Overlap 12:00-15:59 UTC (19:00-22:59 WIB)
    // 3. Maksimal 2 posisi/sinyal aktif dengan ARAH BERBEDA (maks 1 BUY + 1 SELL)
    if (action === 'ORDER_CREATE') {
      const entryP = Number(body.entryPrice || 0);
      const slP = Number(body.stopLoss || 0);
      const tpP = Number(body.takeProfit || 0);
      const slPips = entryP > 0 && slP > 0 ? Math.round(Math.abs(entryP - slP) * 10) : 0;
      const tpPips = entryP > 0 && tpP > 0 ? Math.round(Math.abs(tpP - entryP) * 10) : 0;
      if (slPips > PATEN_RULES.maxTpSlPips) {
        return reply.code(409).send({
          success: false,
          error: `Ditolak (Aturan Paten): Jarak SL ${slPips}p melebihi plafon maksimal ${PATEN_RULES.maxTpSlPips}p ($${PATEN_RULES.maxTpSlDist.toFixed(2)}).`,
        });
      }
      if (tpPips > PATEN_RULES.maxTpSlPips) {
        return reply.code(409).send({
          success: false,
          error: `Ditolak (Aturan Paten): Jarak TP ${tpPips}p melebihi plafon maksimal ${PATEN_RULES.maxTpSlPips}p ($${PATEN_RULES.maxTpSlDist.toFixed(2)}).`,
        });
      }
      if (slPips > 0 && tpPips > 0 && tpPips < slPips) {
        return reply.code(409).send({
          success: false,
          error: `Ditolak (Aturan Paten): Rasio R:R wajib minimal 1:1 (TP ${tpPips}p < SL ${slPips}p).`,
        });
      }

      const evalTs = body.signalTime ? Number(body.signalTime) : now;
      const utcHour = new Date(evalTs * 1000).getUTCHours();
      if (PATEN_RULES.skipPlacementHoursUtc.includes(utcHour)) {
        return reply.code(409).send({
          success: false,
          error: `Ditolak (Aturan Paten Opsi 1): Jam rawan News Overlap ${String(utcHour).padStart(2, '0')}:00 UTC (19:00–22:59 WIB) — pemasangan pending order baru dijeda otomatis. Posisi aktif tetap berjalan normal tanpa intervensi TP/SL.`,
        });
      }

      const slot = checkDirectionalSignalSlot(db, acc, orderType, Number(body.entryPrice || 0));
      if (!slot.allowed) {
        return reply.code(409).send({
          success: false,
          error: slot.reason,
        });
      }
    }

    const expiresAt = action === 'ORDER_CREATE' ? now + PATEN_RULES.staleLimitHours * 3600 : now + 300;
    const reqEntry = Number(body.entryPrice || 0);
    const reqSl = Number(body.stopLoss || 0);
    const slPipsManual = reqEntry > 0 && reqSl > 0 ? Math.round(Math.abs(reqEntry - reqSl) * 10) : 0;
    const riskPctManual = Number(body.riskPercent || PATEN_RULES.standardRiskPercent);
    const autoLotManual = slPipsManual > 0
      ? calculateFixedRiskLot(Number(acc.equity || acc.balance || 10000), slPipsManual, riskPctManual, Number(acc.leverage || 100), PATEN_RULES.maxRiskMarginPercent)
      : calculateMarginUsedLot(Number(acc.equity || acc.balance || 10000), Number(acc.leverage || 100));
    const lot = Number(body.lot || autoLotManual);

    db.prepare(
      `INSERT INTO signals
       (id, account_id, trade_id, action, order_type, symbol, entry_price, stop_loss, take_profit,
        lot, ticket, status, is_recovery_helper, expires_at, note, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'QUEUED', ?, ?, ?, ?, ?)`
    ).run(
      sigId,
      accountId,
      String(body.tradeId || sigId),
      action,
      orderType,
      String(body.symbol || acc.chart_symbol || 'XAUUSD'),
      Number(body.entryPrice || 0),
      Number(body.stopLoss || 0),
      Number(body.takeProfit || 0),
      lot,
      Number(body.ticket || 0),
      acc.operation_mode === 'SMART_RECOVERY' ? 1 : 0,
      expiresAt,
      String(body.note || 'ForgeSNR Matrix LIMIT Order'),
      now,
      now
    );

    if (action === 'ORDER_CREATE') {
      // Untuk Internal Chart: langsung sinkronkan ke orders_json agar langsung tampil di Chart & diproses tick realtime
      if (accountId === 'acc_internal_sim') {
        const freshPending = db
          .prepare(
            `SELECT * FROM signals
             WHERE account_id = 'acc_internal_sim' AND action = 'ORDER_CREATE'
               AND status IN ('QUEUED', 'DISPATCHED', 'SENT')
             ORDER BY created_at ASC`
          )
          .all() as Array<Record<string, any>>;
        const syncedOrders = freshPending.map((sig) => ({
          ticket: Number(sig.ticket || 0),
          id: sig.id,
          symbol: String(sig.symbol || acc.chart_symbol || 'XAUUSD'),
          type: String(sig.order_type || 'BUY_LIMIT'),
          volume: Number(sig.lot || 0.01),
          openPrice: Number(sig.entry_price || 0),
          sl: Number(sig.stop_loss || 0),
          tp: Number(sig.take_profit || 0),
          magic: PATEN_RULES.defaultMagicNumber,
          expiresAt: Number(sig.expires_at || 0),
          comment: String(sig.note || 'TradingForge F6-B Internal'),
        }));
        db.prepare("UPDATE mt_accounts SET orders_json = ? WHERE id = 'acc_internal_sim'").run(JSON.stringify(syncedOrders));
      }

      const msg = formatOrderNotification({
        eventType: 'PENDING_ORDER',
        symbol: String(body.symbol || acc.chart_symbol || 'XAUUSD'),
        orderType,
        entryPrice: Number(body.entryPrice || 0),
        stopLoss: Number(body.stopLoss || 0),
        takeProfit: Number(body.takeProfit || 0),
        lot,
        equity: Number(acc.equity || acc.balance || 0),
        broker: String(acc.broker || 'Realtime Spot Feed'),
        server: String(acc.server || '-'),
        platform: String(acc.platform || 'MT5'),
        login: Number(acc.login || 0),
        ticket: Number(body.ticket || 0),
        timestampSec: now,
        expiredHours: PATEN_RULES.staleLimitHours,
        expiresAtSec: expiresAt,
      });
      void dispatchAccountNotification(db, accountId, 'PENDING_ORDER', msg);
    } else if (action === 'ORDER_CANCEL' || action === 'ORDER_CANCEL_ALL') {
      if (accountId === 'acc_internal_sim') {
        db.prepare(
          `UPDATE signals SET status = 'CANCELLED', updated_at = ?
           WHERE account_id = 'acc_internal_sim' AND action = 'ORDER_CREATE'
             AND status IN ('QUEUED', 'DISPATCHED', 'SENT')`
        ).run(now);
        db.prepare("UPDATE mt_accounts SET orders_json = '[]' WHERE id = 'acc_internal_sim'").run();
      }
      const msg = formatOrderNotification({
        eventType: 'ORDER_CANCEL',
        symbol: String(body.symbol || acc.chart_symbol || 'XAUUSD'),
        orderType,
        entryPrice: Number(body.entryPrice || 0),
        stopLoss: Number(body.stopLoss || 0),
        takeProfit: Number(body.takeProfit || 0),
        lot,
        equity: Number(acc.equity || acc.balance || 0),
        broker: String(acc.broker || 'MetaQuotes Ltd.'),
        server: String(acc.server || '-'),
        platform: String(acc.platform || 'MT5'),
        login: Number(acc.login || 0),
        ticket: Number(body.ticket || 0),
        timestampSec: now,
        expiredHours: PATEN_RULES.staleLimitHours,
        expiresAtSec: now + PATEN_RULES.staleLimitHours * 3600,
      });
      void dispatchAccountNotification(db, accountId, 'ORDER_CANCEL', msg);
    }

    return reply.code(201).send({ success: true, signalId: sigId, status: 'QUEUED' });
  });

  // Rotate API Key & Test Ping EA
  app.post('/api/v1/accounts/:accountId/api-keys/rotate', async (req, reply) => {
    const { accountId } = req.params as { accountId: string };
    const acc = db.prepare('SELECT * FROM mt_accounts WHERE id = ?').get(accountId) as Record<string, any> | undefined;
    if (!acc) return reply.code(404).send({ success: false, error: 'Account not found' });

    const now = Math.floor(Date.now() / 1000);
    const rawKey = `tf_${String(acc.platform).toLowerCase()}_${crypto.randomBytes(10).toString('hex')}`;
    db.prepare('UPDATE api_keys SET is_active = 0 WHERE account_id = ?').run(accountId);
    db.prepare(
      `INSERT INTO api_keys (id, account_id, key_hash, key_prefix, raw_key, is_legacy, is_active, created_at)
       VALUES (?, ?, ?, ?, ?, 0, 1, ?)`
    ).run(`key_${now}_${Math.random().toString(16).slice(2, 5)}`, accountId, hashApiKey(rawKey), `${rawKey.slice(0, 10)}...${rawKey.slice(-4)}`, rawKey, now);

    return { success: true, apiKey: rawKey };
  });

  app.post('/api/v1/accounts/:accountId/ea/test-ping', async (req) => {
    const { accountId } = req.params as { accountId: string };
    const now = Math.floor(Date.now() / 1000);
    const sigId = `ping_${now}`;
    db.prepare(
      `INSERT INTO signals (id, account_id, trade_id, action, order_type, symbol, status, expires_at, note, created_at, updated_at)
       VALUES (?, ?, 'TEST_PING', 'TEST_PING', 'TEST_PING', 'XAUUSD', 'QUEUED', ?, 'Handshake Test Ping', ?, ?)`
    ).run(sigId, accountId, now + 120, now, now);
    return { success: true, signalId: sigId };
  });

  // Save Visual Backtest Run Snapshot
  app.post('/api/v1/accounts/:accountId/backtest/save', async (req, reply) => {
    const { accountId } = req.params as { accountId: string };
    const b = (req.body as Record<string, any>) || {};
    const now = Math.floor(Date.now() / 1000);
    const id = `bt_${now}_${Math.random().toString(16).slice(2, 5)}`;
    db.prepare(
      `INSERT INTO backtest_runs (id, account_id, symbol, timeframe, mode, bars_count, initial_capital, lot_size, params_json, metrics_json, equity_curve_json, duration_ms, created_at)
       VALUES (?, ?, 'XAUUSD', '1h', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      accountId,
      String(b.mode || 'VISUAL_CHART'),
      Number(b.barsCount || 0),
      Number(b.initialCapital || 5000),
      Number(b.lotSize || 1.9),
      JSON.stringify(PATEN_RULES),
      JSON.stringify(b.metrics || {}),
      JSON.stringify(b.equityCurve || []),
      Number(b.durationMs || 0),
      now
    );
    return reply.code(201).send({ success: true, runId: id });
  });

  // Commit Visual Backtest -> Simpan hasil closed ke Jurnal Transaksi & Lanjutkan Pending/Running ke Live Signals
  app.post('/api/v1/accounts/:accountId/backtest/commit', async (req, reply) => {
    const { accountId } = req.params as { accountId: string };
    const acc = db.prepare('SELECT * FROM mt_accounts WHERE id = ?').get(accountId) as Record<string, any> | undefined;
    if (!acc) return reply.code(404).send({ success: false, error: 'Account not found' });

    const b = (req.body as Record<string, any>) || {};
    const orders = Array.isArray(b.orders) ? b.orders : [];
    const lotSize = Number(b.lotSize || PATEN_RULES.defaultLotSize);
    const now = Math.floor(Date.now() / 1000);
    const runId = `bt_${now}_${Math.random().toString(16).slice(2, 5)}`;

    if (accountId === 'acc_internal_sim' && Number(b.initialCapital) >= 100) {
      const initEq = Number(b.initialCapital);
      setSetting(db, 'internal_bt_initial_equity', initEq);
      db.prepare("UPDATE mt_accounts SET balance = ?, equity = ? WHERE id = 'acc_internal_sim'").run(initEq, initEq);
    }

    const maxRow = db.prepare('SELECT COALESCE(MAX(trade_no), 0) as m FROM trades WHERE account_id = ?').get(accountId) as { m: number };
    let nextNo = Number(maxRow?.m || 0) + 1;

    const insertTrade = db.prepare(
      `INSERT INTO trades
       (id, account_id, trade_no, symbol, type, execution_type, entry_price, stop_loss, take_profit,
        entry_time, entry_date, exit_price, exit_time, exit_date, status, result, pips, pnl, lot,
        timeframe, snr_distance, snr_lookback_bars, snr_level_name, setup_name, duration_formatted, notes, year, data_json, is_deleted, created_at)
       VALUES (?, ?, ?, ?, ?, 'LIMIT', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '1h', 0, 1500, ?, ?, ?, ?, ?, ?, 0, ?)`
    );

    const insertSignal = db.prepare(
      `INSERT INTO signals
       (id, account_id, trade_id, action, order_type, symbol, entry_price, stop_loss, take_profit,
        lot, ticket, status, is_recovery_helper, expires_at, note, created_at, updated_at)
       VALUES (?, ?, ?, 'ORDER_CREATE', ?, ?, ?, ?, ?, ?, 0, 'QUEUED', ?, ?, ?, ?, ?)`
    );

    const kill = getSetting<{ paused: boolean }>(db, 'global_kill_switch', { paused: false });
    const canQueueLive = !kill.paused && acc.execution_enabled === 1;

    // Muat sidik jari transaksi yang SUDAH ADA di Jurnal Transaksi (anti duplikat & anti tabrakan!)
    const existingTradeRows = db
      .prepare('SELECT type, entry_time, entry_date, entry_price, stop_loss, take_profit FROM trades WHERE account_id = ? AND is_deleted = 0')
      .all(accountId) as Array<{
      type: string;
      entry_time: number;
      entry_date: string;
      entry_price: number;
      stop_loss: number;
      take_profit: number;
    }>;
    const existingTradeKeys = new Set<string>(
      existingTradeRows.map((r) =>
        makeTradeFingerprint({
          type: r.type,
          entryTime: r.entry_time,
          entryDate: r.entry_date,
          entryPrice: r.entry_price,
          stopLoss: r.stop_loss,
          takeProfit: r.take_profit,
        })
      )
    );

    // Cek sinyal aktif yang sudah identik di antrean (harga Entry/SL/TP + arah sama)
    const activeQueuedRows = db
      .prepare(
        `SELECT order_type, entry_price, stop_loss, take_profit FROM signals
         WHERE account_id = ? AND action = 'ORDER_CREATE' AND status IN ('QUEUED', 'SENT')
           AND (expires_at = 0 OR expires_at > ?)`
      )
      .all(accountId, now) as Array<{ order_type: string; entry_price: number; stop_loss: number; take_profit: number }>;
    const existingActiveSigKeys = new Set<string>(
      activeQueuedRows.map(
        (s) =>
          `${String(s.order_type).includes('SELL') ? 'SELL' : 'BUY'}|${Number(s.entry_price || 0).toFixed(2)}|${Number(s.stop_loss || 0).toFixed(2)}|${Number(s.take_profit || 0).toFixed(2)}`
      )
    );

    let savedTrades = 0;
    let skippedExistingTrades = 0;
    let continuedSignals = 0;
    let skippedDuplicateSignals = 0;
    const queuedForNotif: Array<{
      orderType: string;
      entryPrice: number;
      stopLoss: number;
      takeProfit: number;
      lot: number;
      expiresAt: number;
    }> = [];

    db.exec('BEGIN');
    try {
      for (const o of orders) {
        const status = String(o.status || '');
        const type = String(o.type || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
        const entryT = Number(o.entryTime || now);
        const exitT = o.exitTime ? Number(o.exitTime) : null;
        const entryDate = new Date(entryT * 1000).toISOString().replace('T', ' ').slice(0, 16);
        const exitDate = exitT ? new Date(exitT * 1000).toISOString().replace('T', ' ').slice(0, 16) : null;

        if (status === 'CLOSED_TP' || status === 'CLOSED_SL' || status === 'CLOSED_EXPIRED') {
          const fp = makeTradeFingerprint({
            type,
            entryTime: entryT,
            entryDate,
            entryPrice: Number(o.entryPrice || 0),
            stopLoss: Number(o.stopLoss || 0),
            takeProfit: Number(o.takeProfit || 0),
          });
          if (existingTradeKeys.has(fp)) {
            skippedExistingTrades++;
            continue;
          }
          existingTradeKeys.add(fp);

          const result = status === 'CLOSED_TP' ? 'TP' : status === 'CLOSED_SL' ? 'SL' : 'EXPIRED';
          const pips = Number(o.pips || 0);
          const orderLot = Number(o.lot || lotSize);
          const pnl = Number(o.pnl ?? pips * 10 * orderLot);
          const durMin = exitT && exitT > entryT ? Math.floor((exitT - entryT) / 60) : 0;
          const durStr = `${Math.floor(durMin / 1440)}h ${Math.floor((durMin % 1440) / 60)}j ${durMin % 60}m`;
          const tid = `bttr_${now}_${nextNo}_${Math.random().toString(16).slice(2, 5)}`;

          insertTrade.run(
            tid,
            accountId,
            nextNo++,
            String(acc.chart_symbol || 'XAUUSD'),
            type,
            Number(o.entryPrice || 0),
            Number(o.stopLoss || 0),
            Number(o.takeProfit || 0),
            entryT,
            entryDate,
            o.exitPrice !== undefined ? Number(o.exitPrice) : null,
            exitT,
            exitDate,
            status,
            result,
            pips,
            pnl,
            orderLot,
            String(o.snrLevelName || 'ForgeSNR H1'),
            `Visual Backtest CORE (${type} LIMIT)`,
            durStr,
            `Disimpan dari Visual Backtest H1 (Run ${runId})`,
            extractCleanYear(entryDate, entryT),
            JSON.stringify({ openedAtTime: o.openedAtTime || null, runId }),
            now
          );
          savedTrades++;
        } else if ((status === 'PENDING' || status === 'OPEN') && canQueueLive) {
          // Lanjutkan posisi yang masih PENDING / RUNNING dari akhir backtest ke antrean eksekusi live!
          // Aturan Paten: Maksimal 1 BUY & 1 SELL (arah wajib berbeda, dilarang duplikat!)
          const orderType = type === 'SELL' ? 'SELL_LIMIT' : 'BUY_LIMIT';
          const activeKey = `${type}|${Number(o.entryPrice || 0).toFixed(2)}|${Number(o.stopLoss || 0).toFixed(2)}|${Number(o.takeProfit || 0).toFixed(2)}`;
          if (existingActiveSigKeys.has(activeKey)) {
            skippedDuplicateSignals++;
            continue;
          }

          // Jika ada sinyal lanjutan backtest lama (btcont_*) berstatus QUEUED di arah sama, batalkan dulu agar diganti yang terbaru
          db.prepare(
            `UPDATE signals SET status = 'CANCELLED', updated_at = ?
             WHERE account_id = ? AND id LIKE 'btcont_%' AND status = 'QUEUED' AND order_type = ?`
          ).run(now, accountId, orderType);

          const slot = checkDirectionalSignalSlot(db, acc, orderType, Number(o.entryPrice || 0));
          if (!slot.allowed) {
            skippedDuplicateSignals++;
            continue;
          }

          const sigId = `btcont_${now}_${Math.random().toString(16).slice(2, 6)}`;
          const slPipsBt = Math.round(Math.abs(Number(o.entryPrice || 0) - Number(o.stopLoss || 0)) * 10);
          const riskPctBt = Number(o.riskPercent || PATEN_RULES.standardRiskPercent);
          const liveLot = slPipsBt > 0
            ? calculateFixedRiskLot(Number(acc.equity || acc.balance || 10000), slPipsBt, riskPctBt, Number(acc.leverage || 100), PATEN_RULES.maxRiskMarginPercent)
            : calculateMarginUsedLot(Number(acc.equity || acc.balance || 10000), Number(acc.leverage || 100));
          const sigExpiresAt = now + PATEN_RULES.staleLimitHours * 3600;
          insertSignal.run(
            sigId,
            accountId,
            sigId,
            orderType,
            String(acc.chart_symbol || 'XAUUSD'),
            Number(o.entryPrice || 0),
            Number(o.stopLoss || 0),
            Number(o.takeProfit || 0),
            liveLot,
            acc.operation_mode === 'SMART_RECOVERY' ? 1 : 0,
            sigExpiresAt,
            `Lanjutan Otomatis dari Backtest (${status}) • ${o.snrLevelName || 'ForgeSNR'}`,
            now,
            now
          );
          existingActiveSigKeys.add(activeKey);
          queuedForNotif.push({
            orderType,
            entryPrice: Number(o.entryPrice || 0),
            stopLoss: Number(o.stopLoss || 0),
            takeProfit: Number(o.takeProfit || 0),
            lot: liveLot,
            expiresAt: sigExpiresAt,
          });
          continuedSignals++;
        }
      }

      if (savedTrades > 0 || continuedSignals > 0) {
        db.prepare(
          `INSERT INTO backtest_runs (id, account_id, symbol, timeframe, mode, bars_count, initial_capital, lot_size, params_json, metrics_json, equity_curve_json, duration_ms, created_at)
           VALUES (?, ?, 'XAUUSD', '1h', 'VISUAL_CHART_COMMIT', ?, ?, ?, ?, ?, '[]', 0, ?)`
        ).run(
          runId,
          accountId,
          Number(b.barsCount || 0),
          Number(b.initialCapital || PATEN_RULES.defaultInitialCapital),
          lotSize,
          JSON.stringify(PATEN_RULES),
          JSON.stringify({ savedTrades, skippedExistingTrades, continuedSignals, skippedDuplicateSignals, ...(b.metrics || {}) }),
          now
        );
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    // Kirim HANYA notifikasi PENDING_ORDER untuk sinyal pending baru yang dilanjutkan ke live!
    for (const qn of queuedForNotif) {
      const msg = formatOrderNotification({
        eventType: 'PENDING_ORDER',
        symbol: String(acc.chart_symbol || 'XAUUSD'),
        orderType: qn.orderType,
        entryPrice: qn.entryPrice,
        stopLoss: qn.stopLoss,
        takeProfit: qn.takeProfit,
        lot: qn.lot,
        equity: Number(acc.equity || acc.balance || 0),
        broker: String(acc.broker || 'MetaQuotes Ltd.'),
        server: String(acc.server || '-'),
        platform: String(acc.platform || 'MT5'),
        login: Number(acc.login || 0),
        timestampSec: now,
        expiredHours: PATEN_RULES.staleLimitHours,
        expiresAtSec: qn.expiresAt,
      });
      void dispatchAccountNotification(db, accountId, 'PENDING_ORDER', msg);
    }

    return reply.code(201).send({
      success: true,
      runId,
      alreadySynced: savedTrades === 0 && continuedSignals === 0,
      savedTrades,
      skippedExistingTrades,
      continuedSignals,
      skippedDuplicateSignals,
      liveExecutionActive: canQueueLive,
    });
  });

  // Notification Channels (Global CRUD) & Per-Account Routing Matrix (6 Events)
  app.get('/api/v1/notifications/channels', async () => {
    const channels = db.prepare('SELECT id, provider, label, target, is_enabled, created_at FROM notification_channels ORDER BY created_at ASC').all();
    return { success: true, channels };
  });

  app.post('/api/v1/notifications/channels', async (req, reply) => {
    const b = (req.body as Record<string, any>) || {};
    const provider = String(b.provider || 'TELEGRAM').toUpperCase() === 'WHATSAPP' ? 'WHATSAPP' : 'TELEGRAM';
    const now = Math.floor(Date.now() / 1000);
    const id = `ch_${provider.toLowerCase()}_${now}_${Math.random().toString(16).slice(2, 5)}`;
    db.prepare(
      `INSERT INTO notification_channels (id, provider, label, target, credentials_json, is_enabled, created_at)
       VALUES (?, ?, ?, ?, ?, 1, ?)`
    ).run(
      id,
      provider,
      String(b.label || `${provider} ${b.target}`),
      String(b.target || ''),
      JSON.stringify(b.credentials || {}),
      now
    );

    // Jika dikirimkan accountId, otomatis aktifkan 6 event order untuk akun MetaTrader tersebut
    if (b.accountId) {
      const ruleStmt = db.prepare(
        `INSERT INTO account_notification_rules (account_id, channel_id, event_type, is_enabled)
         VALUES (?, ?, ?, 1)
         ON CONFLICT(account_id, channel_id, event_type) DO UPDATE SET is_enabled = 1`
      );
      for (const ev of ALL_NOTIFICATION_EVENTS) {
        ruleStmt.run(String(b.accountId), id, ev);
      }
    }

    return reply.code(201).send({ success: true, id });
  });

  app.put('/api/v1/notifications/channels/:channelId', async (req, reply) => {
    const { channelId } = req.params as { channelId: string };
    const b = (req.body as Record<string, any>) || {};
    const existing = db
      .prepare('SELECT * FROM notification_channels WHERE id = ?')
      .get(channelId) as Record<string, any> | undefined;
    if (!existing) return reply.code(404).send({ success: false, error: 'Channel tidak ditemukan' });

    const provider = b.provider
      ? String(b.provider).toUpperCase() === 'WHATSAPP'
        ? 'WHATSAPP'
        : 'TELEGRAM'
      : String(existing.provider);
    const label = b.label !== undefined ? String(b.label).trim() : String(existing.label);
    const target = b.target !== undefined ? String(b.target).trim() : String(existing.target);
    const isEnabled = b.is_enabled !== undefined ? (b.is_enabled ? 1 : 0) : Number(existing.is_enabled ?? 1);

    let oldCreds: Record<string, string> = {};
    try { oldCreds = JSON.parse(String(existing.credentials_json || '{}')); } catch { oldCreds = {}; }
    const incomingCreds = (b.credentials && typeof b.credentials === 'object' ? b.credentials : {}) as Record<string, string>;

    let nextCreds: Record<string, string>;
    if (provider === 'TELEGRAM') {
      const nextBot = String(incomingCreds.botToken || '').trim() || String(oldCreds.botToken || '');
      nextCreds = { botToken: nextBot, chatId: target };
    } else {
      const nextTok = String(incomingCreds.token || '').trim() || String(oldCreds.token || '');
      const nextCc = String(incomingCreds.countryCode || b.countryCode || oldCreds.countryCode || '62').replace(/\D/g, '') || '62';
      nextCreds = { token: nextTok, target, countryCode: nextCc };
    }

    db.prepare(
      `UPDATE notification_channels
       SET provider = ?, label = ?, target = ?, credentials_json = ?, is_enabled = ?
       WHERE id = ?`
    ).run(provider, label || `${provider} ${target}`, target, JSON.stringify(nextCreds), isEnabled, channelId);

    return { success: true, id: channelId };
  });

  app.delete('/api/v1/notifications/channels/:channelId', async (req) => {
    const { channelId } = req.params as { channelId: string };
    db.prepare('DELETE FROM notification_channels WHERE id = ?').run(channelId);
    return { success: true };
  });

  app.get('/api/v1/accounts/:accountId/notifications', async (req) => {
    const { accountId } = req.params as { accountId: string };
    const acc = db.prepare('SELECT * FROM mt_accounts WHERE id = ?').get(accountId) as Record<string, any> | undefined;
    const rawChannels = db
      .prepare('SELECT id, provider, label, target, credentials_json, is_enabled FROM notification_channels ORDER BY created_at ASC')
      .all() as Array<Record<string, any>>;
    const channels = rawChannels.map((ch) => {
      let creds: Record<string, string> = {};
      try { creds = JSON.parse(String(ch.credentials_json || '{}')); } catch { creds = {}; }
      const rawTok = String(ch.provider === 'TELEGRAM' ? creds.botToken || '' : creds.token || '');
      const tokenPreview = rawTok.length > 8 ? `${rawTok.slice(0, 4)}••••${rawTok.slice(-4)}` : rawTok ? '••••' : '';
      return {
        id: ch.id,
        provider: ch.provider,
        label: ch.label,
        target: ch.target,
        countryCode: String(creds.countryCode || '62'),
        token: rawTok,
        tokenPreview,
        is_enabled: ch.is_enabled,
      };
    });
    const rules = db.prepare('SELECT channel_id, event_type, is_enabled FROM account_notification_rules WHERE account_id = ?').all(accountId) as Array<{
      channel_id: string;
      event_type: string;
      is_enabled: number;
    }>;

    const matrix: Record<string, Record<string, boolean>> = {};
    for (const ch of channels) {
      matrix[ch.id] = {};
      for (const ev of ALL_NOTIFICATION_EVENTS) {
        const hit = rules.find((r) => r.channel_id === ch.id && r.event_type === ev);
        matrix[ch.id][ev] = hit ? hit.is_enabled === 1 : false;
      }
    }

    const eq = Number(acc?.equity || acc?.balance || 10000);
    const lot = calculateMarginUsedLot(eq, Number(acc?.leverage || 100));
    const refEntry = Number(acc?.bid || 3620.0);
    const samplePreview = formatOrderNotification({
      eventType: 'PENDING_ORDER',
      symbol: String(acc?.chart_symbol || 'XAUUSD'),
      orderType: 'BUY_LIMIT',
      entryPrice: Number((refEntry - 12.5).toFixed(2)),
      stopLoss: Number((refEntry - 27.5).toFixed(2)),
      takeProfit: Number((refEntry + 17.5).toFixed(2)),
      lot,
      equity: eq,
      broker: String(acc?.broker || 'MetaQuotes Ltd.'),
      server: String(acc?.server || '-'),
      platform: String(acc?.platform || 'MT5'),
      login: Number(acc?.login || 0),
      expiredHours: PATEN_RULES.staleLimitHours,
    });

    return { success: true, accountId, events: ALL_NOTIFICATION_EVENTS, channels, routingMatrix: matrix, samplePreview };
  });

  app.put('/api/v1/accounts/:accountId/notifications', async (req) => {
    const { accountId } = req.params as { accountId: string };
    const body = (req.body as { channelId?: string; eventType?: NotificationEventType; enabled?: boolean; providerToggle?: { provider: string; enabled: boolean } }) || {};

    if (body.providerToggle) {
      db.prepare('UPDATE notification_channels SET is_enabled = ? WHERE provider = ?').run(
        body.providerToggle.enabled ? 1 : 0,
        body.providerToggle.provider.toUpperCase()
      );
      return { success: true };
    }

    if (body.channelId && body.eventType && ALL_NOTIFICATION_EVENTS.includes(body.eventType)) {
      db.prepare(
        `INSERT INTO account_notification_rules (account_id, channel_id, event_type, is_enabled)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(account_id, channel_id, event_type) DO UPDATE SET is_enabled = excluded.is_enabled`
      ).run(accountId, body.channelId, body.eventType, body.enabled ? 1 : 0);
    }
    return { success: true };
  });

  app.post('/api/v1/accounts/:accountId/notifications/test', async (req) => {
    const { accountId } = req.params as { accountId: string };
    const acc = db.prepare('SELECT * FROM mt_accounts WHERE id = ?').get(accountId) as Record<string, any> | undefined;
    const body = (req.body as { dryRun?: boolean; eventType?: NotificationEventType; channelId?: string }) || {};
    const ev: NotificationEventType =
      body.eventType && ALL_NOTIFICATION_EVENTS.includes(body.eventType) ? body.eventType : 'PENDING_ORDER';

    const eq = Number(acc?.equity || acc?.balance || 10000);
    const lot = calculateMarginUsedLot(eq, Number(acc?.leverage || 100));
    const refEntry = Number(acc?.bid || 3620.0);
    const previewMessage = formatOrderNotification({
      eventType: ev,
      symbol: String(acc?.chart_symbol || 'XAUUSD'),
      orderType: 'BUY_LIMIT',
      entryPrice: Number((refEntry - 12.5).toFixed(2)),
      stopLoss: Number((refEntry - 27.5).toFixed(2)),
      takeProfit: Number((refEntry + 17.5).toFixed(2)),
      lot,
      equity: eq,
      broker: String(acc?.broker || 'MetaQuotes Ltd.'),
      server: String(acc?.server || '-'),
      platform: String(acc?.platform || 'MT5'),
      login: Number(acc?.login || 0),
      expiredHours: PATEN_RULES.staleLimitHours,
    });

    const results = await dispatchAccountNotification(
      db,
      accountId,
      ev,
      previewMessage,
      body.dryRun !== false,
      body.channelId
    );
    return { success: true, eventType: ev, dispatched: results.length, previewMessage, results };
  });

  // Database Stats
  app.get('/api/v1/database/stats', async () => {
    const accounts = db.prepare('SELECT id, label, platform, login, chart_symbol, timeframe FROM mt_accounts').all() as Array<Record<string, any>>;
    const perAccount = accounts.map((a) => ({
      ...a,
      candles: (db.prepare('SELECT COUNT(*) as c FROM broker_charts WHERE account_id = ?').get(a.id) as { c: number }).c,
      trades: (db.prepare('SELECT COUNT(*) as c FROM trades WHERE account_id = ? AND is_deleted = 0').get(a.id) as { c: number }).c,
      signals: (db.prepare('SELECT COUNT(*) as c FROM signals WHERE account_id = ?').get(a.id) as { c: number }).c,
    }));
    return { success: true, engine: 'SQLite WAL (Standalone Node.js)', perAccount };
  });
}
