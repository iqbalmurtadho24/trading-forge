import { getSetting, setSetting, type SqliteDB } from '../db/index.js';
import { PATEN_RULES } from '../config/patenRules.js';
import {
  calculateMarginUsedLot,
  classifyBrokerPositions,
  detectSnrLevels,
  getXauusdSession,
  type Candle,
  type SNRLevel,
} from './snrEngine.js';
import { dispatchAccountNotification, formatOrderNotification } from './notifications.js';

export interface RecentSlRecord {
  type: 'BUY' | 'SELL';
  price: number;
  time: number;
}

export interface StrategySignalCandidate {
  type: 'BUY' | 'SELL';
  orderType: 'BUY_LIMIT' | 'SELL_LIMIT';
  executionType: 'LIMIT';
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  riskPips: number;
  rewardPips: number;
  rrRatio: number;
  snrLevelName: string;
  patternLabel: string;
  sessionName: string;
  ema200: number;
  atr14: number;
  closedBarTime: number;
}

/**
 * EMA 200 — Identik 100% dengan apps/web/snr-backtest-engine.js (computeEma200Series)
 */
export function computeEma200Series(candles: Candle[], period = PATEN_RULES.emaTrendPeriod): Float64Array {
  const n = candles.length;
  const out = new Float64Array(n);
  if (n === 0) return out;
  const k = 2 / (period + 1);
  out[0] = Number(candles[0].close);
  for (let i = 1; i < n; i++) {
    out[i] = Number(candles[i].close) * k + out[i - 1] * (1 - k);
  }
  return out;
}

/**
 * ATR 14 (Wilder) — Identik 100% dengan apps/web/snr-backtest-engine.js (computeAtr14Series)
 */
export function computeAtr14Series(candles: Candle[], period = PATEN_RULES.atrPeriod): Float64Array {
  const n = candles.length;
  const out = new Float64Array(n);
  if (n === 0) return out;
  out[0] = Math.max(0.1, Number(candles[0].high) - Number(candles[0].low));
  for (let i = 1; i < n; i++) {
    const h = Number(candles[i].high);
    const l = Number(candles[i].low);
    const pc = Number(candles[i - 1].close);
    const tr = Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
    out[i] = i < period ? (out[i - 1] * i + tr) / (i + 1) : (out[i - 1] * (period - 1) + tr) / period;
  }
  return out;
}

/**
 * Kalkulasi SL Adaptif 2.5x ATR(14) (min 15p, max 250p) + Fixed TP RR 1:1.0
 * Identik 100% dengan apps/web/snr-backtest-engine.js (buildAtrFixedTpSl)
 */
export function buildAtrFixedTpSl(type: 'BUY' | 'SELL', entryPrice: number, atr14Value: number) {
  const atr = Math.max(1.5, Number(atr14Value || 1.5));
  const slDist = Number(Math.min(PATEN_RULES.maxSlDist, Math.max(1.5, atr * PATEN_RULES.atrSlMultiplier)).toFixed(2));
  const tpDist = Number((slDist * PATEN_RULES.fixedRrRatio).toFixed(2));
  const riskPips = Math.round(slDist * 10);
  const rewardPips = Math.round(tpDist * 10);
  if (riskPips <= 0 || riskPips > PATEN_RULES.maxSlPips) return null;
  const stopLoss = Number((type === 'BUY' ? entryPrice - slDist : entryPrice + slDist).toFixed(2));
  const takeProfit = Number((type === 'BUY' ? entryPrice + tpDist : entryPrice - tpDist).toFixed(2));
  return {
    stopLoss,
    takeProfit,
    riskPips,
    rewardPips,
    rrRatio: PATEN_RULES.fixedRrRatio,
  };
}

function isOnSlCooldown(
  recentSl: RecentSlRecord[],
  type: 'BUY' | 'SELL',
  entryPrice: number,
  barTime: number,
  atr14Value: number
): boolean {
  const cdSec = PATEN_RULES.slCooldownHours * 3600;
  const band = Math.max(5.0, Number(atr14Value || 1.5) * 2.0);
  for (let i = recentSl.length - 1; i >= 0; i--) {
    const r = recentSl[i];
    if (r.type === type && barTime >= r.time && barTime - r.time <= cdSec && Math.abs(r.price - entryPrice) <= band) {
      return true;
    }
  }
  return false;
}

/**
 * Evaluasi sinyal Opsi E3 pada SATU candle H1 yang BARU TUTUP (100% Zero Look-Ahead!).
 * Rumus ini IDENTIK BIT-FOR-BIT dengan apps/web/snr-backtest-engine.js agar
 * hasil entry Live MT4/MT5 persis sama dengan Visual Backtest.
 */
export function evaluateOpsiE3OnClosedCandle(params: {
  candles: Candle[];
  closedIdx: number; // 0-based index of CLOSED H1 candle (in live: candles.length - 2; in backtest: endIdx - 1)
  snrLevels?: SNRLevel[];
  ema200Val?: number;
  atr14Val?: number;
  hasBuy: boolean;
  hasSell: boolean;
  recentSl: RecentSlRecord[];
}): StrategySignalCandidate[] {
  const { candles, closedIdx, hasBuy, hasSell, recentSl } = params;
  if (!candles || closedIdx < 20 || closedIdx >= candles.length) return [];
  if (hasBuy && hasSell) return [];

  const c = candles[closedIdx];
  const prev = candles[closedIdx - 1];
  const utcHour = new Date(Number(c.time) * 1000).getUTCHours();
  if (PATEN_RULES.skipPlacementHoursUtc.includes(utcHour)) return [];

  const range = Number(c.high) - Number(c.low);
  if (range <= 0.2) return [];

  const ema200Val =
    params.ema200Val !== undefined
      ? params.ema200Val
      : computeEma200Series(candles.slice(0, closedIdx + 1))[closedIdx];
  const atr14Val =
    params.atr14Val !== undefined
      ? params.atr14Val
      : computeAtr14Series(candles.slice(0, closedIdx + 1))[closedIdx];

  const snrLevels = params.snrLevels ?? detectSnrLevels(candles.slice(0, closedIdx + 1));
  if (!snrLevels.length) return [];

  const allSupports = snrLevels.filter((l) => l.type === 'SUPPORT').sort((a, b) => b.basePrice - a.basePrice);
  const allResistances = snrLevels.filter((l) => l.type === 'RESISTANCE').sort((a, b) => a.basePrice - b.basePrice);
  if (allSupports.length === 0 || allResistances.length === 0) return [];

  const belowS = allSupports.filter((s) => s.basePrice <= c.close);
  const aboveR = allResistances.filter((r) => r.basePrice >= c.close);
  const targetS = belowS[0] || allSupports[0];
  const targetR = aboveR[0] || allResistances[0];

  const sess = getXauusdSession(Number(c.time));
  const out: StrategySignalCandidate[] = [];
  let activeCount = (hasBuy ? 1 : 0) + (hasSell ? 1 : 0);

  // 1. BUY LIMIT — Hanya jika c.close > EMA200 + Konfirmasi Candlestick di Support / RBS Retest + Tidak Cooldown SL 48J
  if (!hasBuy && activeCount < 2 && Number(c.close) > ema200Val && targetS) {
    const lowerWick = Math.min(c.open, c.close) - c.low;
    const lowerWickRatio = lowerWick / range;
    const isBullish = c.close > c.open;

    const isTouchSupport = c.low <= targetS.basePrice + 2.5 && c.close >= targetS.basePrice - 2.5;
    const isRejection = lowerWickRatio >= 0.35;
    const isHammer = lowerWickRatio >= 0.30 && c.close >= c.low + range * 0.40;
    const isEngulfing =
      prev && isBullish && prev.close < prev.open && c.close >= prev.open && c.low <= targetS.basePrice + 2.0;

    let buyEntry: number | null = null;
    let snrName = targetS.name;
    let patternLabel = '';

    if (isTouchSupport && (isRejection || isHammer || isEngulfing)) {
      const dist = c.close - targetS.basePrice;
      buyEntry = dist > 0 && dist < 1.0 ? Number((c.close - 2.0).toFixed(2)) : Number(targetS.basePrice.toFixed(2));
      patternLabel = isHammer ? 'Bullish Pin Bar' : isEngulfing ? 'Bullish Engulfing' : 'Support Rejection';
    } else if (
      targetR &&
      prev &&
      prev.close > targetR.basePrice + 0.5 &&
      c.low <= targetR.basePrice + 1.5 &&
      c.close >= targetR.basePrice - 1.0
    ) {
      buyEntry = Number(targetR.basePrice.toFixed(2));
      snrName = targetR.name;
      patternLabel = 'RBS Retest';
    }

    if (buyEntry !== null && !isOnSlCooldown(recentSl, 'BUY', buyEntry, Number(c.time), atr14Val)) {
      const plan = buildAtrFixedTpSl('BUY', buyEntry, atr14Val);
      if (plan) {
        out.push({
          type: 'BUY',
          orderType: 'BUY_LIMIT',
          executionType: 'LIMIT',
          entryPrice: buyEntry,
          stopLoss: plan.stopLoss,
          takeProfit: plan.takeProfit,
          riskPips: plan.riskPips,
          rewardPips: plan.rewardPips,
          rrRatio: plan.rrRatio,
          snrLevelName: snrName,
          patternLabel,
          sessionName: sess.label,
          ema200: Number(ema200Val.toFixed(2)),
          atr14: Number(atr14Val.toFixed(2)),
          closedBarTime: Number(c.time),
        });
        activeCount++;
      }
    }
  }

  // 2. SELL LIMIT — Hanya jika c.close < EMA200 + Konfirmasi Candlestick di Resistance / SBR Retest + Tidak Cooldown SL 48J
  if (!hasSell && activeCount < 2 && Number(c.close) < ema200Val && targetR) {
    const upperWick = c.high - Math.max(c.open, c.close);
    const upperWickRatio = upperWick / range;
    const isBearish = c.close < c.open;

    const isTouchResistance = c.high >= targetR.basePrice - 2.5 && c.close <= targetR.basePrice + 2.5;
    const isRejection = upperWickRatio >= 0.35;
    const isShootingStar = upperWickRatio >= 0.30 && c.close <= c.high - range * 0.40;
    const isBearishEngulfing =
      prev && isBearish && prev.close > prev.open && c.close <= prev.open && c.high >= targetR.basePrice - 2.0;

    let sellEntry: number | null = null;
    let snrName = targetR.name;
    let patternLabel = '';

    if (isTouchResistance && (isRejection || isShootingStar || isBearishEngulfing)) {
      const dist = targetR.basePrice - c.close;
      sellEntry = dist > 0 && dist < 1.0 ? Number((c.close + 2.0).toFixed(2)) : Number(targetR.basePrice.toFixed(2));
      patternLabel = isShootingStar ? 'Shooting Star' : isBearishEngulfing ? 'Bearish Engulfing' : 'Resistance Rejection';
    } else if (
      targetS &&
      prev &&
      prev.close < targetS.basePrice - 0.5 &&
      c.high >= targetS.basePrice - 1.5 &&
      c.close <= targetS.basePrice + 1.0
    ) {
      sellEntry = Number(targetS.basePrice.toFixed(2));
      snrName = targetS.name;
      patternLabel = 'SBR Retest';
    }

    if (sellEntry !== null && !isOnSlCooldown(recentSl, 'SELL', sellEntry, Number(c.time), atr14Val)) {
      const plan = buildAtrFixedTpSl('SELL', sellEntry, atr14Val);
      if (plan) {
        out.push({
          type: 'SELL',
          orderType: 'SELL_LIMIT',
          executionType: 'LIMIT',
          entryPrice: sellEntry,
          stopLoss: plan.stopLoss,
          takeProfit: plan.takeProfit,
          riskPips: plan.riskPips,
          rewardPips: plan.rewardPips,
          rrRatio: plan.rrRatio,
          snrLevelName: snrName,
          patternLabel,
          sessionName: sess.label,
          ema200: Number(ema200Val.toFixed(2)),
          atr14: Number(atr14Val.toFixed(2)),
          closedBarTime: Number(c.time),
        });
      }
    }
  }

  return out;
}

/**
 * Live Auto-Entry Scanner untuk akun MT4/MT5 (100% independen tanpa browser & identik dengan Visual Backtest!).
 * Hanya mengevaluasi candle H1 yang BARU TUTUP (`candles[len - 2]`) sekali per bar time.
 */
export async function runLiveAutoEntryForAccount(
  db: SqliteDB,
  accountId: string
): Promise<{ evaluatedBarTime: number; queued: number }> {
  const kill = getSetting<{ paused: boolean }>(db, 'global_kill_switch', { paused: false });
  if (kill.paused) return { evaluatedBarTime: 0, queued: 0 };

  const acc = db.prepare('SELECT * FROM mt_accounts WHERE id = ?').get(accountId) as Record<string, any> | undefined;
  if (!acc) return { evaluatedBarTime: 0, queued: 0 };
  if (String(acc.platform || '') === 'INTERNAL' || String(acc.id) === 'acc_internal_sim') {
    return { evaluatedBarTime: 0, queued: 0 };
  }
  if (Number(acc.execution_enabled) !== 1) return { evaluatedBarTime: 0, queued: 0 };

  const symbol = String(acc.chart_symbol || 'XAUUSD').toUpperCase();
  const useDatabase = String(acc.chart_source || 'BROKER').toUpperCase() === 'DATABASE';

  // Muat hingga 2.000 bar H1 terakhir agar EMA200 & SNR 1500 bar 100% matang dan akurat
  let candles: Candle[] = [];
  if (useDatabase) {
    candles = db
      .prepare(
        `SELECT time, open, high, low, close, volume
         FROM internal_charts
         WHERE symbol = ? AND timeframe = '1h'
         ORDER BY time DESC LIMIT 2000`
      )
      .all(symbol) as unknown as Candle[];
  } else {
    candles = db
      .prepare(
        `SELECT time, open, high, low, close, volume
         FROM broker_charts
         WHERE account_id = ? AND timeframe = '1h'
         ORDER BY time DESC LIMIT 2000`
      )
      .all(accountId) as unknown as Candle[];
  }
  candles.reverse();

  // Wajib minimal 202 bar (200 untuk EMA200 + 1 candle tutup + 1 candle berjalan)
  if (candles.length < 202) return { evaluatedBarTime: 0, queued: 0 };

  // Candle yang BARU TUTUP adalah candles[length - 2] (candles[length - 1] masih berjalan / unclosed!)
  const closedIdx = candles.length - 2;
  const closedBar = candles[closedIdx];
  const closedBarTime = Number(closedBar.time);

  // Guard: Jangan evaluasi bar yang sama lebih dari 1x
  const settingKey = `last_live_eval_bar_${accountId}`;
  const lastEvalTime = getSetting<number>(db, settingKey, 0);
  if (lastEvalTime >= closedBarTime) {
    return { evaluatedBarTime: closedBarTime, queued: 0 };
  }
  // Tandai bar ini sudah dievaluasi sebelum proses lanjutan
  setSetting(db, settingKey, closedBarTime);

  const now = Math.floor(Date.now() / 1000);
  const magic = Number(acc.magic_number || PATEN_RULES.defaultMagicNumber);

  // Cek slot BUY / SELL aktif (antrean + posisi TF + pending TF di broker)
  const activeSignals = db
    .prepare(
      `SELECT order_type FROM signals
       WHERE account_id = ? AND action = 'ORDER_CREATE' AND status IN ('QUEUED', 'DISPATCHED', 'SENT')
         AND (expires_at = 0 OR expires_at > ?)`
    )
    .all(accountId, now) as Array<{ order_type: string }>;

  let hasBuy = false;
  let hasSell = false;
  for (const s of activeSignals) {
    if (String(s.order_type).toUpperCase().includes('SELL')) hasSell = true;
    else hasBuy = true;
  }

  let positions: Array<Record<string, unknown>> = [];
  let orders: Array<Record<string, unknown>> = [];
  try { positions = JSON.parse(String(acc.positions_json || '[]')); } catch { positions = []; }
  try { orders = JSON.parse(String(acc.orders_json || '[]')); } catch { orders = []; }

  const classified = classifyBrokerPositions(positions, magic);
  for (const rawPos of classified.positions) {
    const p = rawPos as Record<string, any>;
    if (p.source !== 'TRADINGFORGE') continue;
    if (String(p.type || '').toUpperCase().includes('SELL')) hasSell = true;
    else hasBuy = true;
  }
  for (const o of orders) {
    const oMagic = Number(o.magic ?? o.magicNumber ?? 0);
    if (oMagic !== 0 && oMagic !== magic) continue;
    if (String(o.type || o.orderType || '').toUpperCase().includes('SELL')) hasSell = true;
    else hasBuy = true;
  }

  if (hasBuy && hasSell) return { evaluatedBarTime: closedBarTime, queued: 0 };

  // Ambil riwayat SL 48 jam terakhir (cooldown anti-SL berulang di level SNR yang sama)
  const slCutoff = closedBarTime - PATEN_RULES.slCooldownHours * 3600;
  const slRows = db
    .prepare(
      `SELECT type, entry_price, COALESCE(exit_time, entry_time) as t
       FROM trades
       WHERE account_id = ? AND is_deleted = 0 AND (result = 'SL' OR status = 'CLOSED_SL')
         AND COALESCE(exit_time, entry_time) >= ?
       ORDER BY t ASC`
    )
    .all(accountId, slCutoff) as Array<{ type: string; entry_price: number; t: number }>;

  const recentSl: RecentSlRecord[] = slRows.map((r) => ({
    type: String(r.type).toUpperCase() === 'SELL' ? 'SELL' : 'BUY',
    price: Number(r.entry_price || 0),
    time: Number(r.t || 0),
  }));

  const candidates = evaluateOpsiE3OnClosedCandle({
    candles,
    closedIdx,
    hasBuy,
    hasSell,
    recentSl,
  });

  if (candidates.length === 0) return { evaluatedBarTime: closedBarTime, queued: 0 };

  const lot = calculateMarginUsedLot(Number(acc.equity || acc.balance || 10000), Number(acc.leverage || 100));
  const expiresAt = now + PATEN_RULES.staleLimitHours * 3600;
  let queued = 0;

  for (const cand of candidates) {
    const sigId = `livee3_${closedBarTime}_${cand.type}_${Math.random().toString(16).slice(2, 6)}`;
    db.prepare(
      `INSERT INTO signals
       (id, account_id, trade_id, action, order_type, symbol, entry_price, stop_loss, take_profit,
        lot, ticket, status, is_recovery_helper, expires_at, note, created_at, updated_at)
       VALUES (?, ?, ?, 'ORDER_CREATE', ?, ?, ?, ?, ?, ?, 0, 'QUEUED', ?, ?, ?, ?, ?)`
    ).run(
      sigId,
      accountId,
      sigId,
      cand.orderType,
      symbol,
      cand.entryPrice,
      cand.stopLoss,
      cand.takeProfit,
      lot,
      acc.operation_mode === 'SMART_RECOVERY' ? 1 : 0,
      expiresAt,
      `Auto Live Opsi E3 (${cand.patternLabel} • ${cand.snrLevelName} • EMA200 ${cand.ema200} • ATR ${cand.atr14})`,
      now,
      now
    );

    const msg = formatOrderNotification({
      eventType: 'PENDING_ORDER',
      symbol,
      orderType: cand.orderType,
      entryPrice: cand.entryPrice,
      stopLoss: cand.stopLoss,
      takeProfit: cand.takeProfit,
      lot,
      equity: Number(acc.equity || acc.balance || 0),
      broker: String(acc.broker || 'MetaQuotes Ltd.'),
      server: String(acc.server || '-'),
      platform: String(acc.platform || 'MT5'),
      login: Number(acc.login || 0),
      timestampSec: now,
      expiredHours: PATEN_RULES.staleLimitHours,
      expiresAtSec: expiresAt,
    });
    void dispatchAccountNotification(db, accountId, 'PENDING_ORDER', msg);
    queued++;
  }

  return { evaluatedBarTime: closedBarTime, queued };
}

export async function runLiveAutoEntryForAllOnlineAccounts(db: SqliteDB): Promise<number> {
  const rows = db
    .prepare(
      `SELECT id FROM mt_accounts
       WHERE platform != 'INTERNAL' AND id != 'acc_internal_sim'
         AND execution_enabled = 1 AND status = 'ONLINE'`
    )
    .all() as Array<{ id: string }>;

  let totalQueued = 0;
  for (const r of rows) {
    const res = await runLiveAutoEntryForAccount(db, r.id);
    totalQueued += res.queued;
  }
  return totalQueued;
}
