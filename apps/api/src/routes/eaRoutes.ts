import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

const __eaDir = path.dirname(fileURLToPath(import.meta.url));
import { getSetting, hashApiKey, type SqliteDB } from '../db/index.js';
import { PATEN_RULES, type NotificationEventType } from '../config/patenRules.js';
import { calculateMarginUsedLot, classifyBrokerPositions } from '../engine/snrEngine.js';
import { dispatchAccountNotification, formatOrderNotification } from '../engine/notifications.js';
import {
  appendBatchCandlesToInternalChart,
  appendLiveCandleToInternalChart,
  updateInternalChartWithBid,
} from '../engine/chartAutoSync.js';
import { runLiveAutoEntryForAccount } from '../engine/liveStrategyRunner.js';

interface AccountRow {
  id: string;
  label: string;
  platform: string;
  login: number;
  broker: string;
  server: string;
  currency: string;
  balance: number;
  equity: number;
  leverage: number;
  magic_number: number;
  chart_symbol: string;
  timeframe: string;
  digits: number;
  bid: number;
  ask: number;
  execution_enabled: number;
  recovery_enabled: number;
  operation_mode: string;
  status: string;
  positions_json: string;
  orders_json: string;
  last_heartbeat_at: number;
}

function resolveAccountByApiKey(db: SqliteDB, rawKey: string): AccountRow | null {
  const cleaned = String(rawKey || '').trim();
  if (!cleaned) return null;
  const h = hashApiKey(cleaned);
  const keyRow = db
    .prepare('SELECT account_id FROM api_keys WHERE (key_hash = ? OR raw_key = ?) AND is_active = 1 LIMIT 1')
    .get(h, cleaned) as { account_id: string } | undefined;
  if (!keyRow) return null;
  const now = Math.floor(Date.now() / 1000);
  db.prepare('UPDATE api_keys SET last_used_at = ? WHERE key_hash = ?').run(now, h);
  const acc = db.prepare('SELECT * FROM mt_accounts WHERE id = ?').get(keyRow.account_id) as AccountRow | undefined;
  return acc ?? null;
}

export async function handleEaHeartbeat(db: SqliteDB, body: Record<string, any>, clientIp: string) {
  const apiKey = String(body.apiKey || body.api_key || '').trim();
  const acc = resolveAccountByApiKey(db, apiKey);
  if (!acc) {
    return { statusCode: 401, payload: { success: false, error: 'Invalid or inactive API Key' } };
  }

  const now = Math.floor(Date.now() / 1000);
  const platform = String(body.platform || acc.platform || 'MT5').toUpperCase() === 'MT4' ? 'MT4' : 'MT5';
  const login = Number(body.login || acc.login || 0);
  const broker = String(body.broker || acc.broker || 'MetaQuotes Ltd.');
  const server = String(body.server || acc.server || 'MetaQuotes-Demo');
  const currency = String(body.currency || acc.currency || 'USD');
  const balance = Number(body.balance ?? acc.balance ?? 0);
  const equity = Number(body.equity ?? balance);
  const leverage = Number(body.leverage || acc.leverage || 100);
  const magic = Number(body.magicNumber || acc.magic_number || PATEN_RULES.defaultMagicNumber);
  const bid = Number(body.bid ?? acc.bid ?? 0);
  const ask = Number(body.ask ?? acc.ask ?? 0);
  const chartSymbol = String(body.chartSymbol || acc.chart_symbol || 'XAUUSD');
  const digits = Number(body.digits || acc.digits || 2);
  const rawPositions = Array.isArray(body.positions) ? body.positions : [];
  const rawOrders = Array.isArray(body.orders) ? body.orders : [];

  let prevPositions: Array<Record<string, any>> = [];
  try { prevPositions = JSON.parse(String(acc.positions_json || '[]')); } catch { prevPositions = []; }
  const prevTfByTicket = new Map<number, Record<string, any>>();
  for (const pp of prevPositions) {
    if (pp && pp.source === 'TRADINGFORGE' && Number(pp.ticket) > 0) {
      prevTfByTicket.set(Number(pp.ticket), pp);
    }
  }

  const classified = classifyBrokerPositions(rawPositions, magic);

  // SMART RECOVERY AUTO-TRANSITION (tanpa mengirim notifikasi di luar 6 event baku order!)
  let nextMode = acc.operation_mode || 'NORMAL';
  let transitionedToNormal = false;
  if (nextMode === 'SMART_RECOVERY' && classified.externalCount === 0) {
    nextMode = 'NORMAL';
    transitionedToNormal = true;
  }

  db.prepare(
    `UPDATE mt_accounts
     SET platform = ?, login = ?, broker = ?, server = ?, currency = ?, balance = ?, equity = ?,
         leverage = ?, magic_number = ?, chart_symbol = ?, timeframe = '1h', digits = ?, bid = ?, ask = ?,
         operation_mode = ?, status = 'ONLINE', positions_json = ?, orders_json = ?, last_heartbeat_at = ?
     WHERE id = ?`
  ).run(
    platform,
    login,
    broker,
    server,
    currency,
    balance,
    equity,
    leverage,
    magic,
    chartSymbol,
    digits,
    bid,
    ask,
    nextMode,
    JSON.stringify(classified.positions),
    JSON.stringify(rawOrders),
    now,
    acc.id
  );

  db.prepare(
    `INSERT INTO heartbeats (account_id, bid, ask, balance, equity, positions_count, orders_count, terminal_build, client_ip, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    acc.id,
    bid,
    ask,
    balance,
    equity,
    classified.positions.length,
    rawOrders.length,
    Number(body.terminalBuild || 0),
    clientIp,
    now
  );

  // REALTIME LIVE CANDLE UPDATE: Sinkronkan pergerakan harga bid/ask / liveBar H1 dari MT4/MT5 ke broker_charts & internal_charts!
  const liveBar = body.liveBar && typeof body.liveBar === 'object' ? body.liveBar : null;
  const tf = String(body.timeframe || '1h');
  if (liveBar && Number(liveBar.time) > 0 && Number(liveBar.close) > 0) {
    db.prepare(
      `INSERT OR REPLACE INTO broker_charts (account_id, symbol, timeframe, time, open, high, low, close, volume)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      acc.id,
      chartSymbol,
      tf,
      Number(liveBar.time),
      Number(liveBar.open),
      Number(liveBar.high),
      Number(liveBar.low),
      Number(liveBar.close),
      Number(liveBar.volume || 0)
    );
    appendLiveCandleToInternalChart(
      db,
      chartSymbol,
      tf,
      {
        time: Number(liveBar.time),
        open: Number(liveBar.open),
        high: Number(liveBar.high),
        low: Number(liveBar.low),
        close: Number(liveBar.close),
        volume: Number(liveBar.volume || 0),
      },
      `Live Auto-Update (${broker})`
    );
  } else if (bid > 0) {
    const lastBar = db
      .prepare('SELECT time, open, high, low, close, volume FROM broker_charts WHERE account_id = ? AND timeframe = ? ORDER BY time DESC LIMIT 1')
      .get(acc.id, tf) as { time: number; open: number; high: number; low: number; close: number; volume: number } | undefined;
    if (lastBar) {
      const barTime = Number(body.barTime || 0);
      if (barTime > lastBar.time) {
        db.prepare(
          `INSERT OR REPLACE INTO broker_charts (account_id, symbol, timeframe, time, open, high, low, close, volume)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`
        ).run(acc.id, chartSymbol, tf, barTime, bid, bid, bid, bid);
      } else {
        const nextHigh = Math.max(Number(lastBar.high), bid);
        const nextLow = Math.min(Number(lastBar.low), bid);
        db.prepare(
          `UPDATE broker_charts SET high = ?, low = ?, close = ? WHERE account_id = ? AND timeframe = ? AND time = ?`
        ).run(nextHigh, nextLow, bid, acc.id, tf, lastBar.time);
      }
      updateInternalChartWithBid(db, chartSymbol, tf, bid, barTime || undefined);
    }
  }

  // Deteksi otomatis perpindahan status posisi TradingForge dari Heartbeat MT4/MT5:
  // 1) Tiket baru muncul -> ORDER_ACTIVE (Running)
  // 2) Tiket TradingForge sebelumnya sudah tertutup -> ORDER_TP atau ORDER_SL
  if (acc.last_heartbeat_at > 0) {
    const curTfTickets = new Set<number>();
    for (const rawPos of classified.positions) {
      const cp = rawPos as Record<string, any>;
      if (cp.source !== 'TRADINGFORGE') continue;
      const tk = Number(cp.ticket || 0);
      if (tk <= 0) continue;
      curTfTickets.add(tk);
      if (!prevTfByTicket.has(tk)) {
        const msg = formatOrderNotification({
          eventType: 'ORDER_ACTIVE',
          symbol: String(cp.symbol || chartSymbol),
          orderType: String(cp.type || 'BUY').toUpperCase().includes('SELL') ? 'SELL_LIMIT' : 'BUY_LIMIT',
          entryPrice: Number(cp.openPrice ?? cp.price_open ?? 0),
          stopLoss: Number(cp.sl ?? cp.stopLoss ?? 0),
          takeProfit: Number(cp.tp ?? cp.takeProfit ?? 0),
          lot: Number(cp.volume ?? cp.lot ?? calculateMarginUsedLot(equity, leverage)),
          equity,
          broker,
          server,
          platform,
          login,
          ticket: tk,
          timestampSec: now,
          expiredHours: PATEN_RULES.staleLimitHours,
        });
        void dispatchAccountNotification(db, acc.id, 'ORDER_ACTIVE', msg);
      }
    }

    for (const [tk, pp] of prevTfByTicket.entries()) {
      if (curTfTickets.has(tk)) continue;
      const isSell = String(pp.type || '').toUpperCase().includes('SELL');
      const entry = Number(pp.openPrice ?? pp.price_open ?? 0);
      const sl = Number(pp.sl ?? pp.stopLoss ?? 0);
      const tp = Number(pp.tp ?? pp.takeProfit ?? 0);
      const refPrice = isSell ? (ask || bid) : (bid || ask);
      let isTp = Number(pp.profit ?? 0) >= 0;
      if (refPrice > 0 && sl > 0 && tp > 0) {
        isTp = Math.abs(refPrice - tp) <= Math.abs(refPrice - sl);
      }
      const ev: NotificationEventType = isTp ? 'ORDER_TP' : 'ORDER_SL';
      const msg = formatOrderNotification({
        eventType: ev,
        symbol: String(pp.symbol || chartSymbol),
        orderType: isSell ? 'SELL_LIMIT' : 'BUY_LIMIT',
        entryPrice: entry,
        stopLoss: sl,
        takeProfit: tp,
        lot: Number(pp.volume ?? pp.lot ?? calculateMarginUsedLot(equity, leverage)),
        equity,
        broker,
        server,
        platform,
        login,
        ticket: tk,
        timestampSec: now,
        expiredHours: PATEN_RULES.staleLimitHours,
      });
      void dispatchAccountNotification(db, acc.id, ev, msg);
    }
  }

  const candleCount = (
    db.prepare('SELECT COUNT(*) as c FROM broker_charts WHERE account_id = ?').get(acc.id) as { c: number }
  ).c;

  // LIVE AUTO-ENTRY OPSI E3: Evaluasi otomatis candle H1 yang baru tutup (Zero Look-Ahead, 100% sama dengan Visual Backtest!)
  if (candleCount >= 202 && acc.execution_enabled === 1) {
    void runLiveAutoEntryForAccount(db, acc.id).catch(() => {});
  }

  return {
    statusCode: 200,
    payload: {
      success: true,
      accountId: acc.id,
      platform,
      login,
      operationMode: nextMode,
      transitionedToNormal,
      externalPositionsCount: classified.externalCount,
      candleCount,
      requireFullSync: candleCount < 500,
      recommendedLot: calculateMarginUsedLot(equity, leverage),
    },
  };
}

export function handleEaSyncCandles(db: SqliteDB, body: Record<string, any>) {
  const apiKey = String(body.apiKey || body.api_key || '').trim();
  const acc = resolveAccountByApiKey(db, apiKey);
  if (!acc) {
    return { statusCode: 401, payload: { success: false, error: 'Invalid or inactive API Key' } };
  }

  const candles = Array.isArray(body.candles) ? body.candles : [];
  const symbol = String(body.symbol || acc.chart_symbol || 'XAUUSD');
  const timeframe = String(body.timeframe || '1h'); // Timeframe baku H1 (sinkron TradingForge Online)

  const stmt = db.prepare(
    `INSERT OR REPLACE INTO broker_charts (account_id, symbol, timeframe, time, open, high, low, close, volume)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  db.exec('BEGIN');
  let synced = 0;
  for (const c of candles) {
    const t = Number(c.time);
    if (!Number.isFinite(t) || t <= 0) continue;
    stmt.run(
      acc.id,
      symbol,
      timeframe,
      t,
      Number(c.open || 0),
      Number(c.high || 0),
      Number(c.low || 0),
      Number(c.close || 0),
      Number(c.volume || 0)
    );
    synced++;
  }
  db.exec('COMMIT');

  // Auto-append candle H1 terbaru dari broker ke Database Chart Internal (hanya bar >= bar terakhir internal)
  appendBatchCandlesToInternalChart(
    db,
    symbol,
    timeframe,
    candles.map((c: any) => ({
      time: Number(c.time),
      open: Number(c.open || 0),
      high: Number(c.high || 0),
      low: Number(c.low || 0),
      close: Number(c.close || 0),
      volume: Number(c.volume || 0),
    })),
    `Live Auto-Sync (${acc.broker || 'Broker'})`
  );

  const now = Math.floor(Date.now() / 1000);
  const lastC = candles.length > 0 ? candles[candles.length - 1] : null;
  const bid = Number(body.bid ?? lastC?.close ?? acc.bid ?? 0);
  const ask = Number(body.ask ?? (bid > 0 ? bid + 0.3 : acc.ask ?? 0));
  db.prepare(
    `UPDATE mt_accounts SET chart_symbol = ?, bid = ?, ask = ?, status = 'ONLINE', last_heartbeat_at = ? WHERE id = ?`
  ).run(symbol, bid, ask, now, acc.id);

  const totalBars = (
    db.prepare('SELECT COUNT(*) as c FROM broker_charts WHERE account_id = ?').get(acc.id) as { c: number }
  ).c;

  if (totalBars >= 202 && acc.execution_enabled === 1) {
    void runLiveAutoEntryForAccount(db, acc.id).catch(() => {});
  }

  return {
    statusCode: 200,
    payload: { success: true, accountId: acc.id, symbol, timeframe, synced, candleCount: totalBars },
  };
}

export function handleEaPollSignals(
  db: SqliteDB,
  query: { api_key?: string; apiKey?: string; symbol?: string; bid?: string; ask?: string }
) {
  const apiKey = String(query.api_key || query.apiKey || '').trim();
  const acc = resolveAccountByApiKey(db, apiKey);
  if (!acc) {
    return { statusCode: 401, payload: { success: false, signals: [], error: 'Invalid API Key' } };
  }

  const now = Math.floor(Date.now() / 1000);
  if (query.bid || query.ask) {
    db.prepare('UPDATE mt_accounts SET bid = ?, ask = ?, last_heartbeat_at = ?, status = ? WHERE id = ?').run(
      Number(query.bid || acc.bid),
      Number(query.ask || acc.ask),
      now,
      'ONLINE',
      acc.id
    );
  }

  // Gatekeeper: Global Kill-Switch OR Per-Account execution_enabled === 0
  // TEST_PING tetap diizinkan agar tes koneksi selalu sukses; ORDER_CREATE ditahan!
  const killState = getSetting<{ paused: boolean }>(db, 'global_kill_switch', { paused: false });
  const executionAllowed = !killState.paused && acc.execution_enabled === 1;

  const queued = db
    .prepare(
      `SELECT * FROM signals
       WHERE account_id = ? AND status = 'QUEUED' AND (expires_at = 0 OR expires_at > ?)
       ORDER BY created_at ASC LIMIT 10`
    )
    .all(acc.id, now) as Array<Record<string, any>>;

  const deliverable = queued.filter((s) => {
    if (s.action === 'TEST_PING' || s.action === 'ORDER_CANCEL' || s.action === 'ORDER_CANCEL_ALL' || s.action === 'ORDER_CLOSE_BY_TICKET') {
      return true;
    }
    return executionAllowed;
  });

  // CRITICAL: FLAT JSON ONLY inside signals[] for MQL4/MQL5 ExtractJsonValue compatibility!
  const flatSignals = deliverable.map((s) => {
    const remainingSec = s.expires_at > now ? s.expires_at - now : 0;
    db.prepare('UPDATE signals SET status = ?, updated_at = ? WHERE id = ?').run('DISPATCHED', now, s.id);
    return {
      signalId: String(s.id),
      id: String(s.id),
      tradeId: String(s.trade_id || s.id),
      symbol: String(s.symbol || acc.chart_symbol || 'XAUUSD'),
      orderType: String(s.order_type || 'BUY_LIMIT'),
      action: String(s.action || 'ORDER_CREATE'),
      ticket: Number(s.ticket || 0),
      entryPrice: Number(s.entry_price || 0),
      stopLoss: Number(s.stop_loss || 0),
      takeProfit: Number(s.take_profit || 0),
      lot: Number(s.lot || calculateMarginUsedLot(acc.equity, acc.leverage)),
      remainingSec,
    };
  });

  return { statusCode: 200, payload: { signals: flatSignals } };
}

export async function handleEaReportExecution(db: SqliteDB, body: Record<string, any>) {
  const apiKey = String(body.apiKey || body.api_key || '').trim();
  const acc = resolveAccountByApiKey(db, apiKey);
  if (!acc) {
    return { statusCode: 401, payload: { success: false, error: 'Invalid or inactive API Key' } };
  }

  const now = Math.floor(Date.now() / 1000);
  const ackId = `ack_${now}_${Math.random().toString(16).slice(2, 8)}`;
  const signalId = String(body.signalId || '');
  const tradeId = String(body.tradeId || signalId);
  const ticket = Number(body.ticket || 0);
  const status = String(body.status || 'EXECUTED').toUpperCase();
  const orderType = String(body.orderType || '');
  const comment = String(body.comment || '');

  db.prepare(
    `INSERT INTO execution_acks
     (id, signal_id, account_id, trade_id, ticket, symbol, order_type, requested_price, executed_price,
      stop_loss, take_profit, lot, status, comment, executed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    ackId,
    signalId,
    acc.id,
    tradeId,
    ticket,
    String(body.symbol || acc.chart_symbol || 'XAUUSD'),
    orderType,
    Number(body.requestedPrice || 0),
    Number(body.executedPrice || 0),
    Number(body.stopLoss || 0),
    Number(body.takeProfit || 0),
    Number(body.lot || 0),
    status,
    comment,
    Number(body.timestamp || now)
  );

  if (signalId) {
    db.prepare('UPDATE signals SET status = ?, ticket = ?, updated_at = ? WHERE id = ?').run(status, ticket, now, signalId);
  }

  // Kirim HANYA 6 event baku order ke WA/Telegram (dilarang mengirim ERROR / TEST_PING / lainnya!)
  if (orderType !== 'TEST_PING' && !status.includes('FAIL') && !status.includes('REJECT')) {
    let ev: NotificationEventType | null = null;
    if (status.includes('TP')) ev = 'ORDER_TP';
    else if (status.includes('SL')) ev = 'ORDER_SL';
    else if (status.includes('EXPIRED')) ev = 'ORDER_EXPIRED';
    else if (status.includes('CANCEL')) ev = 'ORDER_CANCEL';
    else if (status.includes('FILLED') || status.includes('ACTIVE') || status.includes('RUNNING') || status.includes('OPEN')) {
      ev = 'ORDER_ACTIVE';
    }

    if (ev) {
      const sigRow = signalId
        ? (db.prepare('SELECT created_at, expires_at, entry_price, stop_loss, take_profit, lot, order_type FROM signals WHERE id = ?').get(signalId) as Record<string, any> | undefined)
        : undefined;
      const expHrs = sigRow?.created_at && sigRow?.expires_at > sigRow.created_at
        ? Math.max(1, Math.round((Number(sigRow.expires_at) - Number(sigRow.created_at)) / 3600))
        : PATEN_RULES.staleLimitHours;

      const msg = formatOrderNotification({
        eventType: ev,
        symbol: String(body.symbol || acc.chart_symbol || 'XAUUSD'),
        orderType: orderType || String(sigRow?.order_type || 'BUY_LIMIT'),
        entryPrice: Number(body.executedPrice || body.requestedPrice || sigRow?.entry_price || 0),
        stopLoss: Number(body.stopLoss || sigRow?.stop_loss || 0),
        takeProfit: Number(body.takeProfit || sigRow?.take_profit || 0),
        lot: Number(body.lot || sigRow?.lot || calculateMarginUsedLot(acc.equity || acc.balance, acc.leverage)),
        equity: Number(body.equity ?? acc.equity ?? acc.balance ?? 0),
        broker: String(acc.broker || 'MetaQuotes Ltd.'),
        server: String(acc.server || '-'),
        platform: String(acc.platform || 'MT5'),
        login: Number(acc.login || 0),
        ticket,
        timestampSec: Number(body.timestamp || now),
        expiredHours: expHrs,
        expiresAtSec: Number(sigRow?.expires_at || now + expHrs * 3600),
      });
      void dispatchAccountNotification(db, acc.id, ev, msg);
    }
  }

  return { statusCode: 200, payload: { success: true, ackId, status } };
}

function sendEaDownload(reply: FastifyReply, platform: 'mt5' | 'mt4') {
  const legacyDir = process.env.LEGACY_TRADING_DIR || 'D:\\laragon\\www\\trading';
  const fileName = platform === 'mt5' ? 'TradingForge_Receiver.mq5' : 'TradingForge_Receiver_MT4.mq4';
  const candidates = [
    path.resolve(__eaDir, '../../../../ea', fileName),
    path.resolve(__eaDir, '../../../ea', fileName),
    path.resolve(process.cwd(), 'ea', fileName),
    path.resolve(process.cwd(), '../../ea', fileName),
    path.join(legacyDir, 'public', 'ea', fileName),
    path.join(legacyDir, 'scripts', fileName),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      reply
        .header('Content-Type', 'text/plain; charset=utf-8')
        .header('Content-Disposition', `attachment; filename="${fileName}"`)
        .send(fs.readFileSync(p, 'utf8'));
      return;
    }
  }
  reply.code(404).send({ success: false, error: `${fileName} not found` });
}

export function registerEaRoutes(app: FastifyInstance, db: SqliteDB): void {
  // === 1. Modern REST v1 EA Endpoints ===
  app.post('/api/v1/ea/heartbeat', async (req, reply) => {
    const res = await handleEaHeartbeat(db, (req.body as Record<string, any>) || {}, req.ip);
    return reply.code(res.statusCode).send(res.payload);
  });

  app.post('/api/v1/ea/candles', async (req, reply) => {
    const res = handleEaSyncCandles(db, (req.body as Record<string, any>) || {});
    return reply.code(res.statusCode).send(res.payload);
  });

  app.get('/api/v1/ea/signals/poll', async (req, reply) => {
    const res = handleEaPollSignals(db, (req.query as Record<string, string>) || {});
    return reply.code(res.statusCode).send(res.payload);
  });

  app.post('/api/v1/ea/executions/report', async (req, reply) => {
    const res = await handleEaReportExecution(db, (req.body as Record<string, any>) || {});
    return reply.code(res.statusCode).send(res.payload);
  });

  app.get('/api/v1/ea/download/mt5', async (_req, reply) => sendEaDownload(reply, 'mt5'));
  app.get('/api/v1/ea/download/mt4', async (_req, reply) => sendEaDownload(reply, 'mt4'));

  // === 2. Legacy PHP Adapter `/api.php?action=...` (100% Zero-Reinstall EA MT4 & MT5 Compatibility!) ===
  const legacyHandler = async (req: FastifyRequest, reply: FastifyReply) => {
    const q = (req.query as Record<string, string>) || {};
    const action = q.action || '';
    const body = (req.body as Record<string, any>) || {};

    if (action === 'mt5_heartbeat') {
      const res = await handleEaHeartbeat(db, body, req.ip);
      return reply.code(res.statusCode).send(res.payload);
    }
    if (action === 'mt5_sync_candles') {
      const res = handleEaSyncCandles(db, body);
      return reply.code(res.statusCode).send(res.payload);
    }
    if (action === 'mt5_poll_signals') {
      const res = handleEaPollSignals(db, q);
      return reply.code(res.statusCode).send(res.payload);
    }
    if (action === 'mt5_report_execution') {
      const res = await handleEaReportExecution(db, body);
      return reply.code(res.statusCode).send(res.payload);
    }
    if (action === 'download_mt5_ea') return sendEaDownload(reply, 'mt5');
    if (action === 'download_mt4_ea') return sendEaDownload(reply, 'mt4');

    if (action === 'mt5_status') {
      const accs = db.prepare('SELECT * FROM mt_accounts ORDER BY last_heartbeat_at DESC').all() as unknown as AccountRow[];
      const now = Math.floor(Date.now() / 1000);
      const primary = accs[0];
      const isConnected = primary ? now - primary.last_heartbeat_at <= 120 : false;
      const candleCount = primary
        ? (db.prepare('SELECT COUNT(*) as c FROM broker_charts WHERE account_id = ?').get(primary.id) as { c: number }).c
        : 0;
      const killState = getSetting<{ paused: boolean }>(db, 'global_kill_switch', { paused: false });
      return reply.send({
        success: true,
        isConnected,
        bridgeEnabled: !killState.paused && (primary ? primary.execution_enabled === 1 : false),
        recoveryBridgeEnabled: primary ? primary.recovery_enabled === 1 : false,
        broker: primary?.broker || '',
        server: primary?.server || '',
        login: primary?.login || 0,
        chartSymbol: primary?.chart_symbol || 'XAUUSD',
        timeframe: '1h',
        balance: primary?.balance || 0,
        equity: primary?.equity || 0,
        candleCount,
        accounts: accs.map((a) => ({
          id: a.id,
          platform: a.platform,
          login: a.login,
          broker: a.broker,
          server: a.server,
          balance: a.balance,
          equity: a.equity,
          operationMode: a.operation_mode,
          status: a.status,
          lastHeartbeat: a.last_heartbeat_at,
        })),
      });
    }

    return reply.code(404).send({ success: false, error: `Unknown legacy action: ${action}` });
  };

  app.get('/api.php', legacyHandler);
  app.post('/api.php', legacyHandler);
}
