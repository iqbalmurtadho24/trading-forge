import type { SqliteDB } from '../db/index.js';
import { getSetting } from '../db/index.js';
import { PATEN_RULES } from '../config/patenRules.js';
import { normalizeChartSymbol, updateInternalChartWithBid } from './chartAutoSync.js';
import { dispatchAccountNotification, formatOrderNotification } from './notifications.js';
import { runLiveAutoEntryForAccount } from './liveStrategyRunner.js';

export interface LiveSpotQuote {
  symbol: string;
  bid: number;
  ask: number;
  source: string;
  timestamp: number;
}

interface InternalVirtualPosition {
  ticket: number;
  signalId: string;
  symbol: string;
  type: 'BUY' | 'SELL';
  volume: number;
  openPrice: number;
  currentPrice: number;
  sl: number;
  tp: number;
  pips: number;
  profit: number;
  magic: number;
  openedAt: number;
  comment: string;
  snrLevelName?: string;
}

const GOLD_API_MAP: Record<string, string> = {
  XAUUSD: 'XAU',
  XAGUSD: 'XAG',
};

const YAHOO_LIVE_MAP: Record<string, string> = {
  XAUUSD: 'GC=F',
  XAGUSD: 'SI=F',
  EURUSD: 'EURUSD=X',
  GBPUSD: 'GBPUSD=X',
  USDJPY: 'JPY=X',
  AUDUSD: 'AUDUSD=X',
  USDCAD: 'CAD=X',
  USDCHF: 'CHF=X',
  BTCUSD: 'BTC-USD',
  ETHUSD: 'ETH-USD',
};

function defaultSpreadForSymbol(symbol: string): number {
  if (symbol === 'XAUUSD') return 0.25;
  if (symbol === 'XAGUSD') return 0.03;
  if (symbol === 'BTCUSD') return 15.0;
  if (symbol === 'ETHUSD') return 1.5;
  if (symbol.endsWith('JPY')) return 0.02;
  return 0.0002;
}

function pipMultiplierForSymbol(symbol: string): { pipsPerUnit: number; usdPerPipPerLot: number } {
  if (symbol === 'XAUUSD') return { pipsPerUnit: 10, usdPerPipPerLot: 10 };
  if (symbol === 'XAGUSD') return { pipsPerUnit: 100, usdPerPipPerLot: 50 };
  if (symbol.endsWith('JPY')) return { pipsPerUnit: 100, usdPerPipPerLot: 9 };
  return { pipsPerUnit: 10000, usdPerPipPerLot: 10 };
}

/**
 * Ambil kuotasi harga LIVE realtime untuk Internal Chart:
 * 1. Jika ada akun MT4/MT5 online & segar (<= 12 detik) di simbol sama, ikutkan tick broker agar presisi.
 * 2. Jika TIDAK ada MetaTrader yang terhubung/aktif, langsung tarik harga Spot Realtime dari Internet
 *    (Primary: Gold-API Spot XAUUSD, Fallback: Yahoo Finance 1m Live) — 100% mandiri tanpa MetaTrader!
 */
export async function fetchLiveSpotQuote(db: SqliteDB, rawSymbol = 'XAUUSD'): Promise<LiveSpotQuote | null> {
  const symbol = normalizeChartSymbol(rawSymbol);
  const now = Math.floor(Date.now() / 1000);
  const spread = defaultSpreadForSymbol(symbol);

  // 1. Cek mirror tick broker MT4/MT5 yang masih online & segar (<= 12 detik)
  const freshBroker = db
    .prepare(
      `SELECT bid, ask, broker, chart_symbol, last_heartbeat_at
       FROM mt_accounts
       WHERE id != 'acc_internal_sim' AND platform != 'INTERNAL'
         AND bid > 0 AND last_heartbeat_at >= ?
       ORDER BY last_heartbeat_at DESC LIMIT 5`
    )
    .all(now - 12) as Array<Record<string, any>>;

  for (const row of freshBroker) {
    if (normalizeChartSymbol(String(row.chart_symbol || 'XAUUSD')) === symbol) {
      const bid = Number(row.bid);
      const ask = Number(row.ask) > bid ? Number(row.ask) : Number((bid + spread).toFixed(2));
      return {
        symbol,
        bid: Number(bid.toFixed(2)),
        ask: Number(ask.toFixed(2)),
        source: `Broker Mirror (${String(row.broker || 'MT5')})`,
        timestamp: now,
      };
    }
  }

  // 2. Primary Spot Realtime Internet: Gold-API (khusus XAUUSD / XAGUSD — harga spot real-time tanpa API key!)
  const metalCode = GOLD_API_MAP[symbol];
  if (metalCode) {
    try {
      const resp = await fetch(`https://api.gold-api.com/price/${metalCode}`, {
        headers: { 'User-Agent': 'Mozilla/5.0 TradingForge/4.0' },
        signal: AbortSignal.timeout(4500),
      });
      if (resp.ok) {
        const json = (await resp.json()) as Record<string, any>;
        const price = Number(json.price);
        if (Number.isFinite(price) && price > 0) {
          const bid = Number(price.toFixed(2));
          return {
            symbol,
            bid,
            ask: Number((bid + spread).toFixed(2)),
            source: 'Gold-API Spot Live',
            timestamp: now,
          };
        }
      }
    } catch {
      // Fallback ke Yahoo Finance
    }
  }

  // 3. Fallback Realtime Internet: Yahoo Finance 1m live quote
  const yTicker = YAHOO_LIVE_MAP[symbol] || `${symbol}=X`;
  try {
    const resp = await fetch(
      `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yTicker)}?interval=1m&range=1d`,
      {
        headers: { 'User-Agent': 'Mozilla/5.0 TradingForge/4.0' },
        signal: AbortSignal.timeout(4500),
      }
    );
    if (resp.ok) {
      const json = (await resp.json()) as Record<string, any>;
      const meta = json?.chart?.result?.[0]?.meta;
      const price = Number(meta?.regularMarketPrice || 0);
      if (Number.isFinite(price) && price > 0) {
        const bid = Number(price.toFixed(2));
        return {
          symbol,
          bid,
          ask: Number((bid + spread).toFixed(2)),
          source: `Yahoo Live (${yTicker})`,
          timestamp: now,
        };
      }
    }
  } catch {
    // Offline sementara — tidak perlu crash
  }

  return null;
}

function formatIsoDate(unixSec: number): string {
  return new Date(unixSec * 1000).toISOString().replace('T', ' ').slice(0, 16);
}

/**
 * Proses 1 tick realtime untuk akun `acc_internal_sim` (Database Chart Internal):
 * - Memperbarui bar H1 berjalan di `internal_charts` (chart bergerak realtime!).
 * - Menjalankan siklus penuh order virtual (PENDING -> EXPIRED / RUNNING -> TP / SL Strict Fixed) + notifikasi WA & Telegram.
 * - Mengevaluasi sinyal otomatis SOP Paten F6-B pada setiap tutup candle H1 — 100% aktif tanpa perlu akun MT4/MT5!
 */
export async function processInternalAccountTick(
  db: SqliteDB,
  quote: LiveSpotQuote,
  nowSec = Math.floor(Date.now() / 1000)
): Promise<{
  updated: boolean;
  filled: number;
  closed: number;
  expired: number;
  queued: number;
}> {
  const acc = db.prepare("SELECT * FROM mt_accounts WHERE id = 'acc_internal_sim'").get() as Record<string, any> | undefined;
  if (!acc) return { updated: false, filled: 0, closed: 0, expired: 0, queued: 0 };

  const symbol = normalizeChartSymbol(String(acc.chart_symbol || quote.symbol || 'XAUUSD'));
  const bid = Number(quote.bid);
  const ask = Number(quote.ask) >= bid ? Number(quote.ask) : Number((bid + defaultSpreadForSymbol(symbol)).toFixed(2));
  if (!Number.isFinite(bid) || bid <= 0) {
    return { updated: false, filled: 0, closed: 0, expired: 0, queued: 0 };
  }

  // 1. Update candle H1 live berjalan di internal_charts (otomatis buka bar H1 baru setiap pergantian jam UTC!)
  const barTime = Math.floor(nowSec / 3600) * 3600;
  updateInternalChartWithBid(db, symbol, '1h', bid, barTime);

  // 2. Muat posisi virtual aktif
  let positions: InternalVirtualPosition[] = [];
  try {
    const parsed = JSON.parse(String(acc.positions_json || '[]'));
    if (Array.isArray(parsed)) positions = parsed as InternalVirtualPosition[];
  } catch {
    positions = [];
  }

  let balance = Number(acc.balance || 100000);
  const { pipsPerUnit, usdPerPipPerLot } = pipMultiplierForSymbol(symbol);
  const kill = getSetting<{ paused: boolean }>(db, 'global_kill_switch', { paused: false });
  const execEnabled = Number(acc.execution_enabled) === 1 && !kill.paused;

  let filled = 0;
  let closed = 0;
  let expired = 0;

  // 3. Evaluasi sinyal PENDING pada acc_internal_sim (Expired 24J atau Terjemput LIMIT -> RUNNING)
  const pendingSignals = db
    .prepare(
      `SELECT * FROM signals
       WHERE account_id = 'acc_internal_sim' AND action = 'ORDER_CREATE'
         AND status IN ('QUEUED', 'DISPATCHED', 'SENT')
       ORDER BY created_at ASC`
    )
    .all() as Array<Record<string, any>>;

  const remainingOrdersJson: Array<Record<string, unknown>> = [];

  for (const sig of pendingSignals) {
    const expAt = Number(sig.expires_at || 0);
    const sigType = String(sig.order_type || 'BUY_LIMIT').toUpperCase();
    const dir: 'BUY' | 'SELL' = sigType.includes('SELL') ? 'SELL' : 'BUY';
    const entry = Number(sig.entry_price || 0);
    const sl = Number(sig.stop_loss || 0);
    const tp = Number(sig.take_profit || 0);
    const lot = Number(sig.lot || 0.01);

    // 3a. Cek Expired 24 Jam
    if (expAt > 0 && nowSec >= expAt) {
      db.prepare("UPDATE signals SET status = 'EXPIRED', updated_at = ? WHERE id = ?").run(nowSec, sig.id);
      expired++;

      const nextNo = ((db.prepare("SELECT COALESCE(MAX(trade_no), 0) as m FROM trades WHERE account_id = 'acc_internal_sim'").get() as { m: number }).m || 0) + 1;
      const riskPips = Math.round(Math.abs(entry - sl) * pipsPerUnit);
      const rewardPips = Math.round(Math.abs(tp - entry) * pipsPerUnit);
      const rrRatio = riskPips > 0 ? Number((rewardPips / riskPips).toFixed(2)) : 1;

      const entrySec = Number(sig.created_at || nowSec);
      const entryYear = new Date(entrySec * 1000).getUTCFullYear();
      db.prepare(
        `INSERT OR IGNORE INTO trades
         (id, account_id, trade_no, symbol, type, execution_type, entry_price, stop_loss, take_profit,
          entry_time, entry_date, exit_price, exit_time, exit_date, status, result, pips, pnl, lot,
          timeframe, snr_level_name, setup_name, notes, year, data_json, is_deleted, created_at)
         VALUES (?, 'acc_internal_sim', ?, ?, ?, 'LIMIT', ?, ?, ?, ?, ?, ?, ?, ?, 'CLOSED_EXPIRED', 'EXPIRED', 0, 0, ?, '1h', ?, 'SOP F6-B Internal Live', ?, ?, ?, 0, ?)`
      ).run(
        `int_exp_${sig.id}`,
        nextNo,
        symbol,
        dir,
        entry,
        sl,
        tp,
        entrySec,
        formatIsoDate(entrySec),
        bid,
        nowSec,
        formatIsoDate(nowSec),
        lot,
        String(sig.note || 'F6-B Internal'),
        `Expired 24J (${quote.source})`,
        entryYear,
        JSON.stringify({ signalId: sig.id, rrRatio, source: quote.source }),
        nowSec
      );

      const expHrs = sig.created_at && expAt > Number(sig.created_at)
        ? Math.max(1, Math.round((expAt - Number(sig.created_at)) / 3600))
        : PATEN_RULES.staleLimitHours;
      const msg = formatOrderNotification({
        eventType: 'ORDER_EXPIRED',
        symbol,
        orderType: sigType,
        entryPrice: entry,
        stopLoss: sl,
        takeProfit: tp,
        lot,
        equity: balance,
        broker: 'Realtime Spot Feed',
        server: quote.source,
        platform: 'INTERNAL',
        login: 0,
        timestampSec: nowSec,
        expiredHours: expHrs,
        expiresAtSec: expAt,
      });
      void dispatchAccountNotification(db, 'acc_internal_sim', 'ORDER_EXPIRED', msg);
      continue;
    }

    // 3b. Cek apakah harga LIVE menyentuh Pending LIMIT -> RUNNING (hanya jika eksekusi aktif)
    const isHit = execEnabled && entry > 0 && ((dir === 'BUY' && bid <= entry) || (dir === 'SELL' && bid >= entry));
    if (isHit) {
      const ticket = Math.floor(nowSec % 10000000) * 10 + (filled + 1);
      db.prepare("UPDATE signals SET status = 'EXECUTED', ticket = ?, updated_at = ? WHERE id = ?").run(ticket, nowSec, sig.id);
      filled++;

      positions.push({
        ticket,
        signalId: String(sig.id),
        symbol,
        type: dir,
        volume: lot,
        openPrice: entry,
        currentPrice: dir === 'BUY' ? bid : ask,
        sl,
        tp,
        pips: 0,
        profit: 0,
        magic: PATEN_RULES.defaultMagicNumber,
        openedAt: nowSec,
        comment: String(sig.note || 'TradingForge F6-B Internal'),
        snrLevelName: String(sig.note || 'F6-B Internal'),
      });

      const msg = formatOrderNotification({
        eventType: 'ORDER_ACTIVE',
        symbol,
        orderType: dir,
        entryPrice: entry,
        stopLoss: sl,
        takeProfit: tp,
        lot,
        equity: balance,
        broker: 'Realtime Spot Feed',
        server: quote.source,
        platform: 'INTERNAL',
        login: 0,
        ticket,
        timestampSec: nowSec,
      });
      void dispatchAccountNotification(db, 'acc_internal_sim', 'ORDER_ACTIVE', msg);
      continue;
    }

    // Masih PENDING -> tampilkan di orders_json agar chart menampilkan garis WAITING LIMIT
    remainingOrdersJson.push({
      ticket: Number(sig.ticket || 0),
      id: sig.id,
      symbol,
      type: sigType,
      volume: lot,
      openPrice: entry,
      sl,
      tp,
      magic: PATEN_RULES.defaultMagicNumber,
      expiresAt: expAt,
      comment: String(sig.note || 'TradingForge F6-B Internal'),
    });
  }

  // 4. Evaluasi posisi RUNNING virtual (Strict Fixed TP/SL, SL-first tie-break, ZERO running intervention!)
  const survivingPositions: InternalVirtualPosition[] = [];
  let totalFloatingPnl = 0;

  for (const pos of positions) {
    const isBuy = pos.type === 'BUY';
    const exitCheckPrice = isBuy ? bid : ask;
    const hitSl = pos.sl > 0 && (isBuy ? exitCheckPrice <= pos.sl : exitCheckPrice >= pos.sl);
    const hitTp = !hitSl && pos.tp > 0 && (isBuy ? exitCheckPrice >= pos.tp : exitCheckPrice <= pos.tp);

    if (hitSl || hitTp) {
      const exitPrice = hitSl ? pos.sl : pos.tp;
      const mult = isBuy ? 1 : -1;
      const pips = Math.round((exitPrice - pos.openPrice) * mult * pipsPerUnit);
      const pnl = Number((pips * usdPerPipPerLot * pos.volume).toFixed(2));
      balance = Number((balance + pnl).toFixed(2));
      closed++;

      const nextNo = ((db.prepare("SELECT COALESCE(MAX(trade_no), 0) as m FROM trades WHERE account_id = 'acc_internal_sim'").get() as { m: number }).m || 0) + 1;
      const riskPips = Math.round(Math.abs(pos.openPrice - pos.sl) * pipsPerUnit);
      const rewardPips = Math.round(Math.abs(pos.tp - pos.openPrice) * pipsPerUnit);
      const rrRatio = riskPips > 0 ? Number((rewardPips / riskPips).toFixed(2)) : 1;

      const openYear = new Date(pos.openedAt * 1000).getUTCFullYear();
      db.prepare(
        `INSERT OR IGNORE INTO trades
         (id, account_id, trade_no, symbol, type, execution_type, entry_price, stop_loss, take_profit,
          entry_time, entry_date, exit_price, exit_time, exit_date, status, result, pips, pnl, lot,
          timeframe, snr_level_name, setup_name, notes, year, data_json, is_deleted, created_at)
         VALUES (?, 'acc_internal_sim', ?, ?, ?, 'LIMIT', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '1h', ?, 'SOP F6-B Internal Live', ?, ?, ?, 0, ?)`
      ).run(
        `int_trd_${pos.ticket}_${nowSec}`,
        nextNo,
        symbol,
        pos.type,
        pos.openPrice,
        pos.sl,
        pos.tp,
        pos.openedAt,
        formatIsoDate(pos.openedAt),
        exitPrice,
        nowSec,
        formatIsoDate(nowSec),
        hitTp ? 'CLOSED_TP' : 'CLOSED_SL',
        hitTp ? 'TP' : 'SL',
        pips,
        pnl,
        pos.volume,
        pos.snrLevelName || 'F6-B Internal',
        `${hitTp ? 'TP' : 'SL'} Realtime (${quote.source})`,
        openYear,
        JSON.stringify({ ticket: pos.ticket, signalId: pos.signalId, rrRatio, openedAtTime: pos.openedAt, source: quote.source }),
        nowSec
      );

      const evType = hitTp ? 'ORDER_TP' : 'ORDER_SL';
      const msg = formatOrderNotification({
        eventType: evType,
        symbol,
        orderType: pos.type,
        entryPrice: pos.openPrice,
        stopLoss: pos.sl,
        takeProfit: pos.tp,
        lot: pos.volume,
        equity: balance,
        broker: 'Realtime Spot Feed',
        server: quote.source,
        platform: 'INTERNAL',
        login: 0,
        ticket: pos.ticket,
        timestampSec: nowSec,
      });
      void dispatchAccountNotification(db, 'acc_internal_sim', evType, msg);
    } else {
      const mult = isBuy ? 1 : -1;
      const curPips = Math.round((exitCheckPrice - pos.openPrice) * mult * pipsPerUnit);
      const curProfit = Number((curPips * usdPerPipPerLot * pos.volume).toFixed(2));
      totalFloatingPnl += curProfit;
      survivingPositions.push({
        ...pos,
        currentPrice: exitCheckPrice,
        pips: curPips,
        profit: curProfit,
      });
    }
  }

  const equity = Number((balance + totalFloatingPnl).toFixed(2));

  // 5. Simpan state realtime acc_internal_sim (bid, ask, equity, positions, orders, heartbeat LIVE)
  db.prepare(
    `UPDATE mt_accounts
     SET bid = ?, ask = ?, balance = ?, equity = ?, broker = ?, server = ?,
         positions_json = ?, orders_json = ?, status = 'ONLINE',
         last_heartbeat_at = ?
     WHERE id = 'acc_internal_sim'`
  ).run(
    bid,
    ask,
    balance,
    equity,
    'Realtime Spot Feed',
    quote.source,
    JSON.stringify(survivingPositions),
    JSON.stringify(remainingOrdersJson),
    nowSec
  );

  // 6. Jalankan Auto-Entry SOP Paten F6-B pada candle H1 baru tutup (100% independen tanpa MT4/MT5!)
  let queued = 0;
  if (execEnabled) {
    const res = await runLiveAutoEntryForAccount(db, 'acc_internal_sim');
    queued = res.queued;
    // Jika baru saja antre sinyal baru, langsung sinkronkan ke orders_json agar langsung terlihat di chart!
    if (queued > 0) {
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
        symbol: String(sig.symbol || symbol),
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
  }

  return { updated: true, filled, closed, expired, queued };
}

let inFlight = false;

/**
 * Polling tick realtime latar belakang (tiap ~4 detik) agar Internal Chart selalu bergerak & mengirim sinyal F6-B
 * meskipun tidak ada akun MT4/MT5 yang terkoneksi!
 */
export async function pollInternalRealtimeFeed(db: SqliteDB): Promise<boolean> {
  if (inFlight) return false;
  inFlight = true;
  try {
    const acc = db.prepare("SELECT chart_symbol FROM mt_accounts WHERE id = 'acc_internal_sim'").get() as
      | { chart_symbol?: string }
      | undefined;
    if (!acc) return false;
    const symbol = normalizeChartSymbol(String(acc.chart_symbol || 'XAUUSD'));
    const quote = await fetchLiveSpotQuote(db, symbol);
    if (!quote) return false;
    const res = await processInternalAccountTick(db, quote);
    return res.updated;
  } catch {
    return false;
  } finally {
    inFlight = false;
  }
}
