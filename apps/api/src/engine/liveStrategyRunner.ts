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
  ema50: number;
  ema20: number;
  rsi14: number;
  atr14: number;
  adr14: number;
  closedBarTime: number;
}

/**
 * EMA generik (EMA200 / EMA50 / EMA20) — Identik 100% dengan apps/web/snr-backtest-engine.js (computeEma200Series)
 */
export function computeEma200Series(candles: Candle[], period: number = PATEN_RULES.emaTrendPeriod): Float64Array {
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
 * RSI 14 (Wilder) — Identik 100% dengan apps/web/snr-backtest-engine.js (computeRsi14Series)
 */
export function computeRsi14Series(candles: Candle[], period: number = PATEN_RULES.rsiPeriod): Float64Array {
  const n = candles.length;
  const out = new Float64Array(n);
  if (n === 0) return out;
  out[0] = 50;
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i < n; i++) {
    const chg = Number(candles[i].close) - Number(candles[i - 1].close);
    const g = chg > 0 ? chg : 0;
    const l = chg < 0 ? -chg : 0;
    if (i <= period) {
      avgGain += g / period;
      avgLoss += l / period;
    } else {
      avgGain = (avgGain * (period - 1) + g) / period;
      avgLoss = (avgLoss * (period - 1) + l) / period;
    }
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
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
 * Rolling Daily Range 14 Hari Selesai (ADR-14, 100% Zero Look-Ahead — hanya memakai hari UTC yang sudah tutup!).
 * Identik 100% dengan apps/web/snr-backtest-engine.js (computeAdr14Series).
 */
export function computeAdr14Series(candles: Candle[], periodDays = PATEN_RULES.adrPeriodDays): Float64Array {
  const n = candles.length;
  const out = new Float64Array(n);
  if (n === 0) return out;

  let curDay = Math.floor(Number(candles[0].time) / 86400);
  let dayHi = Number(candles[0].high);
  let dayLo = Number(candles[0].low);
  const completed: number[] = [];
  let curAdr = Math.max(2.0, (dayHi - dayLo) * 4);
  out[0] = curAdr;

  for (let i = 1; i < n; i++) {
    const c = candles[i];
    const h = Number(c.high);
    const l = Number(c.low);
    const d = Math.floor(Number(c.time) / 86400);
    if (d !== curDay) {
      const r = dayHi - dayLo;
      if (r > 0.2) {
        completed.push(r);
        if (completed.length > periodDays) completed.shift();
        let sum = 0;
        for (let j = 0; j < completed.length; j++) sum += completed[j];
        curAdr = sum / completed.length;
      }
      curDay = d;
      dayHi = h;
      dayLo = l;
    } else {
      if (h > dayHi) dayHi = h;
      if (l < dayLo) dayLo = l;
    }
    out[i] = curAdr;
  }
  return out;
}

/**
 * Kalkulasi SL & TP DINAMIS berbasis Garis SNR + Daily Range (ADR-14) + ATR(14):
 * - RR TIDAK FLAT: selalu >= 1:1.0 dan bervariasi alami (1:1.00 .. 1:1.80) mengikuti jarak garis SNR & Daily Range!
 * - Plafon Mutlak: TP & SL TIDAK BOLEH melebihi $50.00 (500 pips / 50 poin XAUUSD).
 * Identik 100% dengan apps/web/snr-backtest-engine.js (buildDynamicSnrAdrPlan).
 */
export function buildDynamicSnrAdrPlan(
  type: 'BUY' | 'SELL',
  entryPrice: number,
  allSupports: SNRLevel[],
  allResistances: SNRLevel[],
  adr14Value: number,
  atr14Value: number
) {
  const cap = PATEN_RULES.maxTpSlDist; // $50.00 (500 pips / 50 poin XAUUSD)
  const maxRR = PATEN_RULES.maxDynamicRR; // 1.8
  const adr = Math.max(2.0, Number(adr14Value || 10.0));
  const atr = Math.max(0.5, Number(atr14Value || 1.5));

  const minRisk = Math.min(cap * 0.5, Math.max(1.0, atr * 1.5));
  const baseSl = Math.min(cap, Math.max(minRisk, Math.min(atr * 2.5, adr * 0.45)));
  const maxSlAllow = Math.min(cap, Math.max(baseSl * 1.25, adr * 0.55));
  const buf = Math.max(0.3, Math.min(2.0, adr * 0.05));

  let slDist: number;
  let tpDist: number;

  if (type === 'BUY') {
    const below = allSupports.filter((s) => s.basePrice < entryPrice - minRisk * 0.5).sort((a, b) => b.basePrice - a.basePrice);
    const prot = below.find((s) => entryPrice - (s.basePrice - buf) >= minRisk && entryPrice - (s.basePrice - buf) <= maxSlAllow);
    slDist = Math.min(cap, Math.max(minRisk, prot ? entryPrice - (prot.basePrice - buf) : baseSl));

    const maxTp = Math.min(cap, slDist * maxRR, Math.max(slDist, adr * PATEN_RULES.tpAdrMult));
    const above = allResistances
      .filter((r) => r.basePrice >= entryPrice + slDist && r.basePrice <= entryPrice + maxTp)
      .sort((a, b) => a.basePrice - b.basePrice);
    if (above.length > 0) {
      tpDist = above[0].basePrice - entryPrice;
    } else {
      const anyAbove = allResistances.find((r) => r.basePrice >= entryPrice + slDist);
      tpDist = anyAbove
        ? Math.min(maxTp, anyAbove.basePrice - entryPrice)
        : Math.min(maxTp, Math.max(slDist, adr * PATEN_RULES.fallbackTpAdrMult));
    }
  } else {
    const above = allResistances.filter((r) => r.basePrice > entryPrice + minRisk * 0.5).sort((a, b) => a.basePrice - b.basePrice);
    const prot = above.find((r) => r.basePrice + buf - entryPrice >= minRisk && r.basePrice + buf - entryPrice <= maxSlAllow);
    slDist = Math.min(cap, Math.max(minRisk, prot ? prot.basePrice + buf - entryPrice : baseSl));

    const maxTp = Math.min(cap, slDist * maxRR, Math.max(slDist, adr * PATEN_RULES.tpAdrMult));
    const below = allSupports
      .filter((s) => s.basePrice <= entryPrice - slDist && s.basePrice >= entryPrice - maxTp)
      .sort((a, b) => b.basePrice - a.basePrice);
    if (below.length > 0) {
      tpDist = entryPrice - below[0].basePrice;
    } else {
      const anyBelow = allSupports.find((s) => s.basePrice <= entryPrice - slDist);
      tpDist = anyBelow
        ? Math.min(maxTp, entryPrice - anyBelow.basePrice)
        : Math.min(maxTp, Math.max(slDist, adr * PATEN_RULES.fallbackTpAdrMult));
    }
  }

  slDist = Number(Math.min(cap, slDist).toFixed(2));
  tpDist = Number(Math.min(cap, Math.max(slDist, tpDist)).toFixed(2));
  const riskPips = Math.round(slDist * 10);
  const rewardPips = Math.round(tpDist * 10);
  if (riskPips <= 0 || rewardPips < riskPips) return null;
  if (riskPips > PATEN_RULES.maxTpSlPips || rewardPips > PATEN_RULES.maxTpSlPips) return null;

  const stopLoss = Number((type === 'BUY' ? entryPrice - slDist : entryPrice + slDist).toFixed(2));
  const takeProfit = Number((type === 'BUY' ? entryPrice + tpDist : entryPrice - tpDist).toFixed(2));
  const rrRatio = Number((tpDist / slDist).toFixed(2));
  if (rrRatio > maxRR) return null;
  return { stopLoss, takeProfit, riskPips, rewardPips, rrRatio };
}

function isOnSlCooldown(
  recentSl: RecentSlRecord[],
  type: 'BUY' | 'SELL',
  entryPrice: number,
  barTime: number,
  adr14Value: number,
  atr14Value: number
): boolean {
  const cdSec = PATEN_RULES.slCooldownHours * 3600;
  const band = Math.max(Number(adr14Value || 10.0) * 0.25, Number(atr14Value || 1.5) * 2.0);
  for (let i = recentSl.length - 1; i >= 0; i--) {
    const r = recentSl[i];
    if (r.type === type && barTime >= r.time && barTime - r.time <= cdSec && Math.abs(r.price - entryPrice) <= band) {
      return true;
    }
  }
  return false;
}

/**
 * Evaluasi sinyal Opsi F6-B (Momentum EMA20/50/200 + Slope + RSI14 + Candle Searah Strong Close >=65% + Skip Jumat + Dynamic SNR/ADR-14)
 * pada SATU candle H1 yang BARU TUTUP (100% Zero Look-Ahead!).
 * Rumus ini IDENTIK BIT-FOR-BIT dengan apps/web/snr-backtest-engine.js agar
 * hasil entry Live MT4/MT5 persis sama dengan Visual Backtest.
 */
export function evaluateOpsiE3OnClosedCandle(params: {
  candles: Candle[];
  closedIdx: number;
  snrLevels?: SNRLevel[];
  ema200Val?: number;
  ema200Prev24?: number;
  ema50Val?: number;
  ema50Prev12?: number;
  ema20Val?: number;
  rsi14Val?: number;
  atr14Val?: number;
  adr14Val?: number;
  hasBuy: boolean;
  hasSell: boolean;
  recentSl: RecentSlRecord[];
}): StrategySignalCandidate[] {
  const { candles, closedIdx, hasBuy, hasSell, recentSl } = params;
  if (!candles || closedIdx < PATEN_RULES.ema200SlopeLookback || closedIdx >= candles.length) return [];
  if (hasBuy && hasSell) return [];

  const c = candles[closedIdx];
  const prev = candles[closedIdx - 1];
  const dt = new Date(Number(c.time) * 1000);
  const utcHour = dt.getUTCHours();
  const utcDay = dt.getUTCDay();
  if (PATEN_RULES.skipPlacementHoursUtc.includes(utcHour)) return [];
  if (PATEN_RULES.skipPlacementDaysUtc.includes(utcDay)) return [];

  const range = Number(c.high) - Number(c.low);
  if (range <= 0.2) return [];

  const sliceClosed = candles.slice(0, closedIdx + 1);
  const ema200Series = params.ema200Val !== undefined && params.ema200Prev24 !== undefined ? null : computeEma200Series(sliceClosed, PATEN_RULES.emaTrendPeriod);
  const ema50Series = params.ema50Val !== undefined && params.ema50Prev12 !== undefined ? null : computeEma200Series(sliceClosed, PATEN_RULES.emaMidPeriod);
  const ema20Val = params.ema20Val !== undefined ? params.ema20Val : computeEma200Series(sliceClosed, PATEN_RULES.emaFastPeriod)[closedIdx];
  const ema200Val = params.ema200Val !== undefined ? params.ema200Val : ema200Series![closedIdx];
  const ema200Prev24 = params.ema200Prev24 !== undefined ? params.ema200Prev24 : ema200Series![closedIdx - PATEN_RULES.ema200SlopeLookback];
  const ema50Val = params.ema50Val !== undefined ? params.ema50Val : ema50Series![closedIdx];
  const ema50Prev12 = params.ema50Prev12 !== undefined ? params.ema50Prev12 : ema50Series![closedIdx - PATEN_RULES.ema50SlopeLookback];
  const rsi14Val = params.rsi14Val !== undefined ? params.rsi14Val : computeRsi14Series(sliceClosed, PATEN_RULES.rsiPeriod)[closedIdx];
  const atr14Val = params.atr14Val !== undefined ? params.atr14Val : computeAtr14Series(sliceClosed)[closedIdx];
  const adr14Val = params.adr14Val !== undefined ? params.adr14Val : computeAdr14Series(sliceClosed)[closedIdx];

  const snrLevels = params.snrLevels ?? detectSnrLevels(sliceClosed);
  if (!snrLevels.length) return [];

  const allSupports = snrLevels.filter((l) => l.type === 'SUPPORT').sort((a, b) => b.basePrice - a.basePrice);
  const allResistances = snrLevels.filter((l) => l.type === 'RESISTANCE').sort((a, b) => a.basePrice - b.basePrice);
  if (allSupports.length === 0 || allResistances.length === 0) return [];

  const belowS = allSupports.filter((s) => s.basePrice <= c.close);
  const aboveR = allResistances.filter((r) => r.basePrice >= c.close);
  const targetS = belowS[0] || allSupports[0];
  const targetR = aboveR[0] || allResistances[0];

  // Toleransi sentuh SNR dinamis mengikuti Daily Range era tersebut (bukan angka dolar mati!)
  const touchTol = Math.max(0.8, Math.min(3.5, adr14Val * 0.12));
  const sess = getXauusdSession(Number(c.time));
  const out: StrategySignalCandidate[] = [];
  let activeCount = (hasBuy ? 1 : 0) + (hasSell ? 1 : 0);

  // 1. BUY LIMIT (F6-B Varian 3) — Close > EMA20/50 (+ EMA200 jika aktif) + Slope Naik + RSI 55..78 + Strong Close >=65% + SNR
  const ema200BuyOk = !PATEN_RULES.useEma200Filter || (Number(c.close) > ema200Val && ema200Val > ema200Prev24);
  const buyMomentumOk =
    ema200BuyOk &&
    Number(c.close) > ema50Val &&
    Number(c.close) > ema20Val &&
    ema50Val > ema50Prev12 &&
    rsi14Val >= PATEN_RULES.rsiBuyMin &&
    rsi14Val <= PATEN_RULES.rsiBuyMax &&
    Number(c.close) > Number(c.open) &&
    (Number(c.close) - Number(c.low)) / range >= PATEN_RULES.strongCloseRatio;

  if (!hasBuy && activeCount < 2 && buyMomentumOk && targetS) {
    const lowerWick = Math.min(c.open, c.close) - c.low;
    const lowerWickRatio = lowerWick / range;
    const isBullish = c.close > c.open;

    const isTouchSupport = c.low <= targetS.basePrice + touchTol && c.close >= targetS.basePrice - touchTol;
    const isRejection = lowerWickRatio >= 0.35;
    const isHammer = lowerWickRatio >= 0.30 && c.close >= c.low + range * 0.40;
    const isEngulfing =
      prev && isBullish && prev.close < prev.open && c.close >= prev.open && c.low <= targetS.basePrice + touchTol;

    let buyEntry: number | null = null;
    let snrName = targetS.name;
    let patternLabel = '';

    if (isTouchSupport && (isRejection || isHammer || isEngulfing)) {
      const dist = c.close - targetS.basePrice;
      buyEntry =
        dist > 0 && dist < 1.0
          ? Number((c.close - Math.min(2.0, adr14Val * 0.1)).toFixed(2))
          : Number(targetS.basePrice.toFixed(2));
      patternLabel = isHammer ? 'Bullish Pin Bar' : isEngulfing ? 'Bullish Engulfing' : 'Support Rejection';
    } else if (
      targetR &&
      prev &&
      prev.close > targetR.basePrice + 0.5 &&
      c.low <= targetR.basePrice + touchTol * 0.6 &&
      c.close >= targetR.basePrice - touchTol * 0.4
    ) {
      buyEntry = Number(targetR.basePrice.toFixed(2));
      snrName = targetR.name;
      patternLabel = 'RBS Retest';
    }

    if (buyEntry !== null && !isOnSlCooldown(recentSl, 'BUY', buyEntry, Number(c.time), adr14Val, atr14Val)) {
      const plan = buildDynamicSnrAdrPlan('BUY', buyEntry, allSupports, allResistances, adr14Val, atr14Val);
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
          ema50: Number(ema50Val.toFixed(2)),
          ema20: Number(ema20Val.toFixed(2)),
          rsi14: Number(rsi14Val.toFixed(1)),
          atr14: Number(atr14Val.toFixed(2)),
          adr14: Number(adr14Val.toFixed(2)),
          closedBarTime: Number(c.time),
        });
        activeCount++;
      }
    }
  }

  // 2. SELL LIMIT (F6-B Varian 3) — Close < EMA20/50 (+ EMA200 jika aktif) + Slope Turun + RSI 22..45 + Strong Close >=65% + SNR
  const ema200SellOk = !PATEN_RULES.useEma200Filter || (Number(c.close) < ema200Val && ema200Val < ema200Prev24);
  const sellMomentumOk =
    ema200SellOk &&
    Number(c.close) < ema50Val &&
    Number(c.close) < ema20Val &&
    ema50Val < ema50Prev12 &&
    rsi14Val <= PATEN_RULES.rsiSellMax &&
    rsi14Val >= PATEN_RULES.rsiSellMin &&
    Number(c.close) < Number(c.open) &&
    (Number(c.high) - Number(c.close)) / range >= PATEN_RULES.strongCloseRatio;

  if (!hasSell && activeCount < 2 && sellMomentumOk && targetR) {
    const upperWick = c.high - Math.max(c.open, c.close);
    const upperWickRatio = upperWick / range;
    const isBearish = c.close < c.open;

    const isTouchResistance = c.high >= targetR.basePrice - touchTol && c.close <= targetR.basePrice + touchTol;
    const isRejection = upperWickRatio >= 0.35;
    const isShootingStar = upperWickRatio >= 0.30 && c.close <= c.high - range * 0.40;
    const isBearishEngulfing =
      prev && isBearish && prev.close > prev.open && c.close <= prev.open && c.high >= targetR.basePrice - touchTol;

    let sellEntry: number | null = null;
    let snrName = targetR.name;
    let patternLabel = '';

    if (isTouchResistance && (isRejection || isShootingStar || isBearishEngulfing)) {
      const dist = targetR.basePrice - c.close;
      sellEntry =
        dist > 0 && dist < 1.0
          ? Number((c.close + Math.min(2.0, adr14Val * 0.1)).toFixed(2))
          : Number(targetR.basePrice.toFixed(2));
      patternLabel = isShootingStar ? 'Shooting Star' : isBearishEngulfing ? 'Bearish Engulfing' : 'Resistance Rejection';
    } else if (
      targetS &&
      prev &&
      prev.close < targetS.basePrice - 0.5 &&
      c.high >= targetS.basePrice - touchTol * 0.6 &&
      c.close <= targetS.basePrice + touchTol * 0.4
    ) {
      sellEntry = Number(targetS.basePrice.toFixed(2));
      snrName = targetS.name;
      patternLabel = 'SBR Retest';
    }

    if (sellEntry !== null && !isOnSlCooldown(recentSl, 'SELL', sellEntry, Number(c.time), adr14Val, atr14Val)) {
      const plan = buildDynamicSnrAdrPlan('SELL', sellEntry, allSupports, allResistances, adr14Val, atr14Val);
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
          ema50: Number(ema50Val.toFixed(2)),
          ema20: Number(ema20Val.toFixed(2)),
          rsi14: Number(rsi14Val.toFixed(1)),
          atr14: Number(atr14Val.toFixed(2)),
          adr14: Number(adr14Val.toFixed(2)),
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
  if (Number(acc.execution_enabled) !== 1) return { evaluatedBarTime: 0, queued: 0 };

  const isInternal = String(acc.platform || '') === 'INTERNAL' || String(acc.id) === 'acc_internal_sim';
  const symbol = String(acc.chart_symbol || 'XAUUSD').toUpperCase();
  const useDatabase = isInternal || String(acc.chart_source || 'BROKER').toUpperCase() === 'DATABASE';

  // Muat hingga 2.000 bar H1 terakhir agar EMA200, ADR14, & SNR 1500 bar 100% matang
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

  if (candles.length < 202) return { evaluatedBarTime: 0, queued: 0 };

  const closedIdx = candles.length - 2;
  const closedBar = candles[closedIdx];
  const closedBarTime = Number(closedBar.time);

  const settingKey = `last_live_eval_bar_${accountId}`;
  const lastEvalTime = getSetting<number>(db, settingKey, 0);
  if (lastEvalTime >= closedBarTime) {
    return { evaluatedBarTime: closedBarTime, queued: 0 };
  }
  setSetting(db, settingKey, closedBarTime);

  const now = Math.floor(Date.now() / 1000);
  const magic = Number(acc.magic_number || PATEN_RULES.defaultMagicNumber);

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
    const sigId = `livedyn_${closedBarTime}_${cand.type}_${Math.random().toString(16).slice(2, 6)}`;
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
      `Auto Live F6-B (${cand.patternLabel} • ${cand.snrLevelName} • RR 1:${cand.rrRatio} • RSI ${cand.rsi14} • ADR $${cand.adr14})`,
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
       WHERE execution_enabled = 1
         AND (status = 'ONLINE' OR id = 'acc_internal_sim' OR platform = 'INTERNAL')`
    )
    .all() as Array<{ id: string }>;

  let totalQueued = 0;
  for (const r of rows) {
    const res = await runLiveAutoEntryForAccount(db, r.id);
    totalQueued += res.queued;
  }
  return totalQueued;
}
