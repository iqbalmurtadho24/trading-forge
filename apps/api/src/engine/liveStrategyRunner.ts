import { getSetting, setSetting, type SqliteDB } from '../db/index.js';
import { PATEN_RULES } from '../config/patenRules.js';
import {
  calculateFixedRiskLot,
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

export interface ActiveOrderRef {
  type: 'BUY' | 'SELL';
  entryPrice: number;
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
  layer: 1 | 2 | 3;
  setupGrade: 'A+' | 'STD' | 'L2' | 'L3';
  riskPercent: number;
  snrLevelName: string;
  patternLabel: string;
  sessionName: string;
  ema480: number;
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
  atr14Value: number,
  tpAdrMultOverride?: number,
  fallbackTpAdrMultOverride?: number
) {
  const capSl = PATEN_RULES.maxSlDist;   // $30.00 (300 pips XAUUSD — pangkas DD 40%!)
  const capTp = PATEN_RULES.maxTpSlDist; // $50.00 (500 pips / 50 poin XAUUSD)
  const maxRR = PATEN_RULES.maxDynamicRR; // 3.0
  const tpMult = tpAdrMultOverride ?? PATEN_RULES.tpAdrMult;
  const fbMult = fallbackTpAdrMultOverride ?? PATEN_RULES.fallbackTpAdrMult;
  const adr = Math.max(2.0, Number(adr14Value || 10.0));
  const atr = Math.max(0.5, Number(atr14Value || 1.5));

  const minRisk = Math.min(capSl * 0.5, Math.max(1.0, atr * 1.5));
  const baseSl = Math.min(capSl, Math.max(minRisk, Math.min(atr * 2.5, adr * 0.45)));
  const maxSlAllow = Math.min(capSl, Math.max(baseSl * 1.25, adr * 0.55));
  const buf = Math.max(0.3, Math.min(2.0, adr * 0.05));

  let slDist: number;
  let tpDist: number;

  if (type === 'BUY') {
    const below = allSupports.filter((s) => s.basePrice < entryPrice - minRisk * 0.5).sort((a, b) => b.basePrice - a.basePrice);
    const prot = below.find((s) => entryPrice - (s.basePrice - buf) >= minRisk && entryPrice - (s.basePrice - buf) <= maxSlAllow);
    slDist = Math.min(capSl, Math.max(minRisk, prot ? entryPrice - (prot.basePrice - buf) : baseSl));

    const maxTp = Math.min(capTp, slDist * maxRR, Math.max(slDist, adr * tpMult));
    const above = allResistances
      .filter((r) => r.basePrice >= entryPrice + slDist && r.basePrice <= entryPrice + maxTp)
      .sort((a, b) => a.basePrice - b.basePrice);
    if (above.length > 0) {
      tpDist = above[0].basePrice - entryPrice;
    } else {
      const anyAbove = allResistances.find((r) => r.basePrice >= entryPrice + slDist);
      tpDist = anyAbove
        ? Math.min(maxTp, anyAbove.basePrice - entryPrice)
        : Math.min(maxTp, Math.max(slDist, adr * fbMult));
    }
  } else {
    const above = allResistances.filter((r) => r.basePrice > entryPrice + minRisk * 0.5).sort((a, b) => a.basePrice - b.basePrice);
    const prot = above.find((r) => r.basePrice + buf - entryPrice >= minRisk && r.basePrice + buf - entryPrice <= maxSlAllow);
    slDist = Math.min(capSl, Math.max(minRisk, prot ? prot.basePrice + buf - entryPrice : baseSl));

    const maxTp = Math.min(capTp, slDist * maxRR, Math.max(slDist, adr * tpMult));
    const below = allSupports
      .filter((s) => s.basePrice <= entryPrice - slDist && s.basePrice >= entryPrice - maxTp)
      .sort((a, b) => b.basePrice - a.basePrice);
    if (below.length > 0) {
      tpDist = entryPrice - below[0].basePrice;
    } else {
      const anyBelow = allSupports.find((s) => s.basePrice <= entryPrice - slDist);
      tpDist = anyBelow
        ? Math.min(maxTp, entryPrice - anyBelow.basePrice)
        : Math.min(maxTp, Math.max(slDist, adr * fbMult));
    }
  }

  slDist = Number(Math.min(capSl, slDist).toFixed(2));
  tpDist = Number(Math.min(capTp, Math.max(slDist, tpDist)).toFixed(2));
  const riskPips = Math.round(slDist * 10);
  const rewardPips = Math.round(tpDist * 10);
  if (riskPips <= 0 || rewardPips < riskPips) return null;
  if (riskPips > PATEN_RULES.maxSlPips || rewardPips > PATEN_RULES.maxTpSlPips) return null;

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
 * Evaluasi sinyal 3-Layer H2-1 MAX-PRO (S6):
 * - Layer 1 (Sniper 1B-Plus B-MAX, SNR 700 Bar): EMA 20/50/200+Slope + Daily EMA480 + RSI 55-78/22-45 + Strong Close >=65% + PinBar/Engulfing/RBS-SBR + Skip Jumat/12-15 UTC + Risk 3.0% / A+ 4.5% (TP 1.00 ADR).
 * - Layer 2 (Mayor Flip Institutional, SNR 1.500 Bar): Khusus Level Flip RBS/SBR di SNR 1.500 + Strong Close >=65% + Searah EMA200 + RSI 50-80/20-50 + Risk 2.5% (TP 0.65 ADR).
 * - Layer 3 (Smart Monthly Continuity, 100% Bulan Terisi): HANYA aktif mulai tgl >=10 jika bulan UTC berjalan masih 0 transaksi (SNR 700/350 searah EMA50, fallback EMA20/50 mulai tgl >=16, Risk 1.0%, TP 0.70 ADR).
 * 100% Zero Look-Ahead & IDENTIK BIT-FOR-BIT dengan apps/web/snr-backtest-engine.js!
 */
export function evaluateOpsiE3OnClosedCandle(params: {
  candles: Candle[];
  closedIdx: number;
  snrLevels?: SNRLevel[];
  snrLevels1500?: SNRLevel[];
  snrLevels350?: SNRLevel[];
  monthHasExecuted?: boolean;
  ema480Val?: number;
  ema480Prev24?: number;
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
  activeOrders?: ActiveOrderRef[];
  recentSl: RecentSlRecord[];
  globalCooldownUntil?: number;
}): StrategySignalCandidate[] {
  const { candles, closedIdx, hasBuy, hasSell, activeOrders, recentSl } = params;
  if (!candles || closedIdx < PATEN_RULES.ema200SlopeLookback || closedIdx >= candles.length) return [];

  const maxSameDir = PATEN_RULES.maxSameDirPositions;
  const maxTotal = PATEN_RULES.maxTotalActivePositions;
  const activeList: ActiveOrderRef[] = activeOrders
    ? activeOrders.slice()
    : [
        ...(hasBuy ? [{ type: 'BUY' as const, entryPrice: 0 }] : []),
        ...(hasSell ? [{ type: 'SELL' as const, entryPrice: 0 }] : []),
      ];
  let buyCount = activeList.filter((o) => o.type === 'BUY').length;
  let sellCount = activeList.filter((o) => o.type === 'SELL').length;
  let activeCount = activeList.length;
  if (activeCount >= maxTotal || (buyCount >= maxSameDir && sellCount >= maxSameDir)) return [];

  const c = candles[closedIdx];
  const prev = candles[closedIdx - 1];
  // Circuit-Breaker Global S6-PRO: jeda 24 jam pasca 2 SL beruntun (anti badai whipsaw!)
  if (params.globalCooldownUntil && Number(c.time) < Number(params.globalCooldownUntil)) return [];
  const dt = new Date(Number(c.time) * 1000);
  const utcHour = dt.getUTCHours();
  const utcDay = dt.getUTCDay();
  const utcDate = dt.getUTCDate();
  const l1TimeBlocked = PATEN_RULES.skipPlacementHoursUtc.includes(utcHour) || PATEN_RULES.skipPlacementDaysUtc.includes(utcDay);

  const range = Number(c.high) - Number(c.low);
  if (range <= 0.2) return [];

  const sliceClosed = candles.slice(0, closedIdx + 1);
  const ema480Series = params.ema480Val !== undefined && params.ema480Prev24 !== undefined ? null : computeEma200Series(sliceClosed, PATEN_RULES.emaDailyPeriod);
  const ema200Series = params.ema200Val !== undefined && params.ema200Prev24 !== undefined ? null : computeEma200Series(sliceClosed, PATEN_RULES.emaTrendPeriod);
  const ema50Series = params.ema50Val !== undefined && params.ema50Prev12 !== undefined ? null : computeEma200Series(sliceClosed, PATEN_RULES.emaMidPeriod);
  const ema20Val = params.ema20Val !== undefined ? params.ema20Val : computeEma200Series(sliceClosed, PATEN_RULES.emaFastPeriod)[closedIdx];
  const ema480Val = params.ema480Val !== undefined ? params.ema480Val : ema480Series![closedIdx];
  const ema480Prev24 = params.ema480Prev24 !== undefined ? params.ema480Prev24 : ema480Series![Math.max(0, closedIdx - PATEN_RULES.ema480SlopeLookback)];
  const ema200Val = params.ema200Val !== undefined ? params.ema200Val : ema200Series![closedIdx];
  const ema200Prev24 = params.ema200Prev24 !== undefined ? params.ema200Prev24 : ema200Series![closedIdx - PATEN_RULES.ema200SlopeLookback];
  const ema50Val = params.ema50Val !== undefined ? params.ema50Val : ema50Series![closedIdx];
  const ema50Prev12 = params.ema50Prev12 !== undefined ? params.ema50Prev12 : ema50Series![closedIdx - PATEN_RULES.ema50SlopeLookback];
  const rsi14Val = params.rsi14Val !== undefined ? params.rsi14Val : computeRsi14Series(sliceClosed, PATEN_RULES.rsiPeriod)[closedIdx];
  const atr14Val = params.atr14Val !== undefined ? params.atr14Val : computeAtr14Series(sliceClosed)[closedIdx];
  const adr14Val = params.adr14Val !== undefined ? params.adr14Val : computeAdr14Series(sliceClosed)[closedIdx];

  const snr700 = params.snrLevels ?? detectSnrLevels(sliceClosed, { maxLookbackBars: PATEN_RULES.lookbackBars });
  const touchTol = Math.max(0.8, Math.min(3.5, adr14Val * 0.12));
  const samePriceGap = Math.max(3.0, adr14Val * PATEN_RULES.minSameDirPriceGapAdr);
  const isSamePriceActive = (dir: 'BUY' | 'SELL', price: number) =>
    activeList.some((o) => o.type === dir && o.entryPrice > 0 && Math.abs(o.entryPrice - price) <= samePriceGap);
  const sess = getXauusdSession(Number(c.time));
  const out: StrategySignalCandidate[] = [];

  // ==================== LAYER 1: SNIPER 1B-PLUS B-MAX (SNR 700 BAR) ====================
  if (!l1TimeBlocked && snr700.length > 0) {
    const allSupports = snr700.filter((l) => l.type === 'SUPPORT').sort((a, b) => b.basePrice - a.basePrice);
    const allResistances = snr700.filter((l) => l.type === 'RESISTANCE').sort((a, b) => a.basePrice - b.basePrice);
    if (allSupports.length > 0 && allResistances.length > 0) {
      const belowS = allSupports.filter((s) => s.basePrice <= c.close);
      const aboveR = allResistances.filter((r) => r.basePrice >= c.close);
      const targetS = belowS[0] || allSupports[0];
      const targetR = aboveR[0] || allResistances[0];

      // 1A. L1 BUY LIMIT
      const ema200BuyOk = !PATEN_RULES.useEma200Filter || (Number(c.close) > ema200Val && ema200Val > ema200Prev24);
      const ema480BuyOk = !PATEN_RULES.useDailyEma480Filter || Number(c.close) > ema480Val;
      const buyMomentumOk =
        ema200BuyOk &&
        ema480BuyOk &&
        Number(c.close) > ema50Val &&
        Number(c.close) > ema20Val &&
        ema50Val > ema50Prev12 &&
        rsi14Val >= PATEN_RULES.rsiBuyMin &&
        rsi14Val <= PATEN_RULES.rsiBuyMax &&
        Number(c.close) > Number(c.open) &&
        (Number(c.close) - Number(c.low)) / range >= PATEN_RULES.strongCloseRatio;

      if (buyCount < maxSameDir && activeCount < maxTotal && buyMomentumOk && targetS) {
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
        let isFlip = false;

        if (isTouchSupport && (isRejection || isHammer || isEngulfing)) {
          const dist = c.close - targetS.basePrice;
          buyEntry =
            dist > 0 && dist < 1.0
              ? Number((c.close - Math.min(2.0, adr14Val * 0.1)).toFixed(2))
              : Number(targetS.basePrice.toFixed(2));
          patternLabel = isHammer ? 'Bullish Pin Bar' : isEngulfing ? 'Bullish Engulfing' : 'Support Rejection';
          isFlip = targetS.isRoleReversed || String(targetS.label || targetS.name || '').includes('RBS');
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
          isFlip = true;
        }

        if (
          buyEntry !== null &&
          !isSamePriceActive('BUY', buyEntry) &&
          !isOnSlCooldown(recentSl, 'BUY', buyEntry, Number(c.time), adr14Val, atr14Val)
        ) {
          const plan = buildDynamicSnrAdrPlan('BUY', buyEntry, allSupports, allResistances, adr14Val, atr14Val, PATEN_RULES.tpAdrMult, PATEN_RULES.fallbackTpAdrMult);
          if (plan) {
            const isFullStack = ema20Val > ema50Val && ema50Val > ema200Val && ema200Val > ema480Val && ema480Val > ema480Prev24;
            const isAPlus = isFlip || (isFullStack && plan.rrRatio >= PATEN_RULES.aPlusMinRR);
            const riskPercent = isAPlus ? PATEN_RULES.aPlusRiskPercent : PATEN_RULES.standardRiskPercent;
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
              layer: 1,
              setupGrade: isAPlus ? 'A+' : 'STD',
              riskPercent,
              snrLevelName: snrName,
              patternLabel,
              sessionName: sess.label,
              ema480: Number(ema480Val.toFixed(2)),
              ema200: Number(ema200Val.toFixed(2)),
              ema50: Number(ema50Val.toFixed(2)),
              ema20: Number(ema20Val.toFixed(2)),
              rsi14: Number(rsi14Val.toFixed(1)),
              atr14: Number(atr14Val.toFixed(2)),
              adr14: Number(adr14Val.toFixed(2)),
              closedBarTime: Number(c.time),
            });
            activeList.push({ type: 'BUY', entryPrice: buyEntry });
            buyCount++;
            activeCount++;
          }
        }
      }

      // 1B. L1 SELL LIMIT
      const ema200SellOk = !PATEN_RULES.useEma200Filter || (Number(c.close) < ema200Val && ema200Val < ema200Prev24);
      const ema480SellOk = !PATEN_RULES.useDailyEma480Filter || Number(c.close) < ema480Val;
      const sellMomentumOk =
        ema200SellOk &&
        ema480SellOk &&
        Number(c.close) < ema50Val &&
        Number(c.close) < ema20Val &&
        ema50Val < ema50Prev12 &&
        rsi14Val <= PATEN_RULES.rsiSellMax &&
        rsi14Val >= PATEN_RULES.rsiSellMin &&
        Number(c.close) < Number(c.open) &&
        (Number(c.high) - Number(c.close)) / range >= PATEN_RULES.strongCloseRatio;

      if (sellCount < maxSameDir && activeCount < maxTotal && sellMomentumOk && targetR) {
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
        let isFlip = false;

        if (isTouchResistance && (isRejection || isShootingStar || isBearishEngulfing)) {
          const dist = targetR.basePrice - c.close;
          sellEntry =
            dist > 0 && dist < 1.0
              ? Number((c.close + Math.min(2.0, adr14Val * 0.1)).toFixed(2))
              : Number(targetR.basePrice.toFixed(2));
          patternLabel = isShootingStar ? 'Shooting Star' : isBearishEngulfing ? 'Bearish Engulfing' : 'Resistance Rejection';
          isFlip = targetR.isRoleReversed || String(targetR.label || targetR.name || '').includes('SBR');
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
          isFlip = true;
        }

        if (
          sellEntry !== null &&
          !isSamePriceActive('SELL', sellEntry) &&
          !isOnSlCooldown(recentSl, 'SELL', sellEntry, Number(c.time), adr14Val, atr14Val)
        ) {
          const plan = buildDynamicSnrAdrPlan('SELL', sellEntry, allSupports, allResistances, adr14Val, atr14Val, PATEN_RULES.tpAdrMult, PATEN_RULES.fallbackTpAdrMult);
          if (plan) {
            const isFullStack = ema20Val < ema50Val && ema50Val < ema200Val && ema200Val < ema480Val && ema480Val < ema480Prev24;
            const isAPlus = isFlip || (isFullStack && plan.rrRatio >= PATEN_RULES.aPlusMinRR);
            const riskPercent = isAPlus ? PATEN_RULES.aPlusRiskPercent : PATEN_RULES.standardRiskPercent;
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
              layer: 1,
              setupGrade: isAPlus ? 'A+' : 'STD',
              riskPercent,
              snrLevelName: snrName,
              patternLabel,
              sessionName: sess.label,
              ema480: Number(ema480Val.toFixed(2)),
              ema200: Number(ema200Val.toFixed(2)),
              ema50: Number(ema50Val.toFixed(2)),
              ema20: Number(ema20Val.toFixed(2)),
              rsi14: Number(rsi14Val.toFixed(1)),
              atr14: Number(atr14Val.toFixed(2)),
              adr14: Number(adr14Val.toFixed(2)),
              closedBarTime: Number(c.time),
            });
            activeList.push({ type: 'SELL', entryPrice: sellEntry });
            sellCount++;
            activeCount++;
          }
        }
      }
    }
  }

  // ==================== LAYER 1B: IMPULSIVE MACRO PULLBACK (S6-PRO • EMA 20/50/200+Slope+EMA480 + Range >=0.35 ADR + Body >=40%) ====================
  if (
    PATEN_RULES.l1bEnabled &&
    !l1TimeBlocked &&
    activeCount < PATEN_RULES.l1bMaxTotal &&
    adr14Val > 0 &&
    range / adr14Val >= PATEN_RULES.l1bMinRangeAdr &&
    Math.abs(Number(c.close) - Number(c.open)) / range >= PATEN_RULES.l1bMinBodyRatio &&
    snr700.length > 0
  ) {
    const allSupports = snr700.filter((l) => l.type === 'SUPPORT').sort((a, b) => b.basePrice - a.basePrice);
    const allResistances = snr700.filter((l) => l.type === 'RESISTANCE').sort((a, b) => a.basePrice - b.basePrice);
    if (allSupports.length > 0 && allResistances.length > 0) {
      const pbTol = Math.max(0.6, Math.min(2.5, adr14Val * 0.08));

      if (
        buyCount < PATEN_RULES.l1bMaxSameDir &&
        activeCount < PATEN_RULES.l1bMaxTotal &&
        Number(c.close) > ema200Val &&
        ema200Val > ema200Prev24 &&
        Number(c.close) > ema480Val &&
        ema20Val > ema50Val &&
        ema50Val > ema50Prev12 &&
        rsi14Val >= PATEN_RULES.l1bRsiBuyMin &&
        rsi14Val <= PATEN_RULES.l1bRsiBuyMax &&
        Number(c.close) > Number(c.open) &&
        (Number(c.close) - Number(c.low)) / range >= PATEN_RULES.l1bStrongCloseRatio &&
        Number(c.low) <= ema20Val + pbTol &&
        Number(c.close) > ema20Val
      ) {
        const entry = Number(Math.min(Number(c.close) - Math.max(0.5, adr14Val * 0.05), ema20Val).toFixed(2));
        if (!isSamePriceActive('BUY', entry) && !isOnSlCooldown(recentSl, 'BUY', entry, Number(c.time), adr14Val, atr14Val)) {
          const plan = buildDynamicSnrAdrPlan('BUY', entry, allSupports, allResistances, adr14Val, atr14Val, PATEN_RULES.l1bTpAdrMult, PATEN_RULES.l1bFallbackTpAdrMult);
          if (plan) {
            out.push({
              type: 'BUY',
              orderType: 'BUY_LIMIT',
              executionType: 'LIMIT',
              entryPrice: entry,
              stopLoss: plan.stopLoss,
              takeProfit: plan.takeProfit,
              riskPips: plan.riskPips,
              rewardPips: plan.rewardPips,
              rrRatio: plan.rrRatio,
              layer: 1,
              setupGrade: 'A+',
              riskPercent: PATEN_RULES.marginRiskPercent,
              snrLevelName: 'EMA20 Macro Pullback',
              patternLabel: 'L1B Impulsive Pullback',
              sessionName: sess.label,
              ema480: Number(ema480Val.toFixed(2)),
              ema200: Number(ema200Val.toFixed(2)),
              ema50: Number(ema50Val.toFixed(2)),
              ema20: Number(ema20Val.toFixed(2)),
              rsi14: Number(rsi14Val.toFixed(1)),
              atr14: Number(atr14Val.toFixed(2)),
              adr14: Number(adr14Val.toFixed(2)),
              closedBarTime: Number(c.time),
            });
            activeList.push({ type: 'BUY', entryPrice: entry });
            buyCount++;
            activeCount++;
          }
        }
      }

      if (
        sellCount < PATEN_RULES.l1bMaxSameDir &&
        activeCount < PATEN_RULES.l1bMaxTotal &&
        Number(c.close) < ema200Val &&
        ema200Val < ema200Prev24 &&
        Number(c.close) < ema480Val &&
        ema20Val < ema50Val &&
        ema50Val < ema50Prev12 &&
        rsi14Val <= PATEN_RULES.l1bRsiSellMax &&
        rsi14Val >= PATEN_RULES.l1bRsiSellMin &&
        Number(c.close) < Number(c.open) &&
        (Number(c.high) - Number(c.close)) / range >= PATEN_RULES.l1bStrongCloseRatio &&
        Number(c.high) >= ema20Val - pbTol &&
        Number(c.close) < ema20Val
      ) {
        const entry = Number(Math.max(Number(c.close) + Math.max(0.5, adr14Val * 0.05), ema20Val).toFixed(2));
        if (!isSamePriceActive('SELL', entry) && !isOnSlCooldown(recentSl, 'SELL', entry, Number(c.time), adr14Val, atr14Val)) {
          const plan = buildDynamicSnrAdrPlan('SELL', entry, allSupports, allResistances, adr14Val, atr14Val, PATEN_RULES.l1bTpAdrMult, PATEN_RULES.l1bFallbackTpAdrMult);
          if (plan) {
            out.push({
              type: 'SELL',
              orderType: 'SELL_LIMIT',
              executionType: 'LIMIT',
              entryPrice: entry,
              stopLoss: plan.stopLoss,
              takeProfit: plan.takeProfit,
              riskPips: plan.riskPips,
              rewardPips: plan.rewardPips,
              rrRatio: plan.rrRatio,
              layer: 1,
              setupGrade: 'A+',
              riskPercent: PATEN_RULES.marginRiskPercent,
              snrLevelName: 'EMA20 Macro Pullback',
              patternLabel: 'L1B Impulsive Pullback',
              sessionName: sess.label,
              ema480: Number(ema480Val.toFixed(2)),
              ema200: Number(ema200Val.toFixed(2)),
              ema50: Number(ema50Val.toFixed(2)),
              ema20: Number(ema20Val.toFixed(2)),
              rsi14: Number(rsi14Val.toFixed(1)),
              atr14: Number(atr14Val.toFixed(2)),
              adr14: Number(adr14Val.toFixed(2)),
              closedBarTime: Number(c.time),
            });
            activeList.push({ type: 'SELL', entryPrice: entry });
            sellCount++;
            activeCount++;
          }
        }
      }
    }
  }

  // ==================== LAYER 2: MAYOR FLIP INSTITUTIONAL (SNR 1.500 BAR • RBS/SBR + SC65 + EMA200 & EMA50 + RSI 50-80/20-50) ====================
  if (PATEN_RULES.l2Enabled && activeCount < PATEN_RULES.l2MaxTotal && params.snrLevels1500 && params.snrLevels1500.length > 0) {
    const allS15 = params.snrLevels1500.filter((l) => l.type === 'SUPPORT').sort((a, b) => b.basePrice - a.basePrice);
    const allR15 = params.snrLevels1500.filter((l) => l.type === 'RESISTANCE').sort((a, b) => a.basePrice - b.basePrice);
    if (allS15.length > 0 && allR15.length > 0) {
      const targetS15 = allS15.find((s) => s.basePrice <= c.close) || allS15[0];
      const targetR15 = allR15.find((r) => r.basePrice >= c.close) || allR15[0];

      // 2A. L2 BUY LIMIT (Mayor RBS Flip 1.500 Bar • wajib searah EMA200 & EMA50)
      if (
        buyCount < PATEN_RULES.l2MaxSameDir &&
        activeCount < PATEN_RULES.l2MaxTotal &&
        targetS15 &&
        targetS15.isRoleReversed &&
        Number(c.close) > Number(c.open) &&
        (Number(c.close) - Number(c.low)) / range >= PATEN_RULES.l2StrongCloseRatio &&
        Number(c.close) > ema200Val &&
        (!PATEN_RULES.l2RequireEma50 || Number(c.close) > ema50Val) &&
        rsi14Val >= PATEN_RULES.l2RsiBuyMin &&
        rsi14Val <= PATEN_RULES.l2RsiBuyMax &&
        c.low <= targetS15.basePrice + touchTol &&
        c.close >= targetS15.basePrice - touchTol
      ) {
        const dist = c.close - targetS15.basePrice;
        const entry = dist > 0 && dist < 1.0 ? Number((c.close - Math.min(2.0, adr14Val * 0.1)).toFixed(2)) : Number(targetS15.basePrice.toFixed(2));
        if (!isSamePriceActive('BUY', entry) && !isOnSlCooldown(recentSl, 'BUY', entry, Number(c.time), adr14Val, atr14Val)) {
          const plan = buildDynamicSnrAdrPlan('BUY', entry, allS15, allR15, adr14Val, atr14Val, PATEN_RULES.l2TpAdrMult, PATEN_RULES.l2FallbackTpAdrMult);
          if (plan) {
            out.push({
              type: 'BUY',
              orderType: 'BUY_LIMIT',
              executionType: 'LIMIT',
              entryPrice: entry,
              stopLoss: plan.stopLoss,
              takeProfit: plan.takeProfit,
              riskPips: plan.riskPips,
              rewardPips: plan.rewardPips,
              rrRatio: plan.rrRatio,
              layer: 2,
              setupGrade: 'L2',
              riskPercent: PATEN_RULES.l2RiskPercent,
              snrLevelName: `${targetS15.name} [1500]`,
              patternLabel: 'L2 Mayor Flip RBS',
              sessionName: sess.label,
              ema480: Number(ema480Val.toFixed(2)),
              ema200: Number(ema200Val.toFixed(2)),
              ema50: Number(ema50Val.toFixed(2)),
              ema20: Number(ema20Val.toFixed(2)),
              rsi14: Number(rsi14Val.toFixed(1)),
              atr14: Number(atr14Val.toFixed(2)),
              adr14: Number(adr14Val.toFixed(2)),
              closedBarTime: Number(c.time),
            });
            activeList.push({ type: 'BUY', entryPrice: entry });
            buyCount++;
            activeCount++;
          }
        }
      }

      // 2B. L2 SELL LIMIT (Mayor SBR Flip 1.500 Bar • wajib searah EMA200 & EMA50)
      if (
        sellCount < PATEN_RULES.l2MaxSameDir &&
        activeCount < PATEN_RULES.l2MaxTotal &&
        targetR15 &&
        targetR15.isRoleReversed &&
        Number(c.close) < Number(c.open) &&
        (Number(c.high) - Number(c.close)) / range >= PATEN_RULES.l2StrongCloseRatio &&
        Number(c.close) < ema200Val &&
        (!PATEN_RULES.l2RequireEma50 || Number(c.close) < ema50Val) &&
        rsi14Val <= PATEN_RULES.l2RsiSellMax &&
        rsi14Val >= PATEN_RULES.l2RsiSellMin &&
        c.high >= targetR15.basePrice - touchTol &&
        c.close <= targetR15.basePrice + touchTol
      ) {
        const dist = targetR15.basePrice - c.close;
        const entry = dist > 0 && dist < 1.0 ? Number((c.close + Math.min(2.0, adr14Val * 0.1)).toFixed(2)) : Number(targetR15.basePrice.toFixed(2));
        if (!isSamePriceActive('SELL', entry) && !isOnSlCooldown(recentSl, 'SELL', entry, Number(c.time), adr14Val, atr14Val)) {
          const plan = buildDynamicSnrAdrPlan('SELL', entry, allS15, allR15, adr14Val, atr14Val, PATEN_RULES.l2TpAdrMult, PATEN_RULES.l2FallbackTpAdrMult);
          if (plan) {
            out.push({
              type: 'SELL',
              orderType: 'SELL_LIMIT',
              executionType: 'LIMIT',
              entryPrice: entry,
              stopLoss: plan.stopLoss,
              takeProfit: plan.takeProfit,
              riskPips: plan.riskPips,
              rewardPips: plan.rewardPips,
              rrRatio: plan.rrRatio,
              layer: 2,
              setupGrade: 'L2',
              riskPercent: PATEN_RULES.l2RiskPercent,
              snrLevelName: `${targetR15.name} [1500]`,
              patternLabel: 'L2 Mayor Flip SBR',
              sessionName: sess.label,
              ema480: Number(ema480Val.toFixed(2)),
              ema200: Number(ema200Val.toFixed(2)),
              ema50: Number(ema50Val.toFixed(2)),
              ema20: Number(ema20Val.toFixed(2)),
              rsi14: Number(rsi14Val.toFixed(1)),
              atr14: Number(atr14Val.toFixed(2)),
              adr14: Number(adr14Val.toFixed(2)),
              closedBarTime: Number(c.time),
            });
            activeList.push({ type: 'SELL', entryPrice: entry });
            sellCount++;
            activeCount++;
          }
        }
      }
    }
  }

  // ==================== LAYER 3: SMART MONTHLY CONTINUITY (AKTIF HANYA JIKA BULAN BERJALAN MASIH 0 TRANSAKSI MULAI TGL >=10!) ====================
  if (
    PATEN_RULES.l3Enabled &&
    params.monthHasExecuted === false &&
    utcDate >= PATEN_RULES.l3StartDayOfMonth &&
    activeCount === 0
  ) {
    const l3SnrSets: Array<{ levels: SNRLevel[]; tag: string }> = [];
    if (snr700.length > 0) l3SnrSets.push({ levels: snr700, tag: '700' });
    if (params.snrLevels350 && params.snrLevels350.length > 0) l3SnrSets.push({ levels: params.snrLevels350, tag: '350' });

    let l3Added = false;
    const l3TouchTol = Math.max(0.8, Math.min(3.5, adr14Val * 0.14));

    for (const setObj of l3SnrSets) {
      if (l3Added) break;
      const allS = setObj.levels.filter((l) => l.type === 'SUPPORT').sort((a, b) => b.basePrice - a.basePrice);
      const allR = setObj.levels.filter((l) => l.type === 'RESISTANCE').sort((a, b) => a.basePrice - b.basePrice);
      if (!allS.length || !allR.length) continue;
      const targetS = allS.find((s) => s.basePrice <= c.close) || allS[0];
      const targetR = allR.find((r) => r.basePrice >= c.close) || allR[0];

      // 3A. L3 BUY searah EMA50
      if (
        Number(c.close) > ema50Val &&
        Number(c.close) > Number(c.open) &&
        (Number(c.close) - Number(c.low)) / range >= PATEN_RULES.l3StrongCloseRatio &&
        c.low <= targetS.basePrice + l3TouchTol &&
        c.close >= targetS.basePrice - l3TouchTol
      ) {
        const d = c.close - targetS.basePrice;
        const entry = d > 0 && d < 1.0 ? Number((c.close - Math.min(2.0, adr14Val * 0.1)).toFixed(2)) : Number(targetS.basePrice.toFixed(2));
        const plan = buildDynamicSnrAdrPlan('BUY', entry, allS, allR, adr14Val, atr14Val, PATEN_RULES.l3TpAdrMult, PATEN_RULES.l3FallbackTpAdrMult);
        if (plan) {
          out.push({
            type: 'BUY',
            orderType: 'BUY_LIMIT',
            executionType: 'LIMIT',
            entryPrice: entry,
            stopLoss: plan.stopLoss,
            takeProfit: plan.takeProfit,
            riskPips: plan.riskPips,
            rewardPips: plan.rewardPips,
            rrRatio: plan.rrRatio,
            layer: 3,
            setupGrade: 'L3',
            riskPercent: PATEN_RULES.l3RiskPercent,
            snrLevelName: `${targetS.name} [L3-${setObj.tag}]`,
            patternLabel: 'L3 Monthly Continuity',
            sessionName: sess.label,
            ema480: Number(ema480Val.toFixed(2)),
            ema200: Number(ema200Val.toFixed(2)),
            ema50: Number(ema50Val.toFixed(2)),
            ema20: Number(ema20Val.toFixed(2)),
            rsi14: Number(rsi14Val.toFixed(1)),
            atr14: Number(atr14Val.toFixed(2)),
            adr14: Number(adr14Val.toFixed(2)),
            closedBarTime: Number(c.time),
          });
          l3Added = true;
          break;
        }
      }

      // 3B. L3 SELL searah EMA50
      if (
        !l3Added &&
        Number(c.close) < ema50Val &&
        Number(c.close) < Number(c.open) &&
        (Number(c.high) - Number(c.close)) / range >= PATEN_RULES.l3StrongCloseRatio &&
        c.high >= targetR.basePrice - l3TouchTol &&
        c.close <= targetR.basePrice + l3TouchTol
      ) {
        const d = targetR.basePrice - c.close;
        const entry = d > 0 && d < 1.0 ? Number((c.close + Math.min(2.0, adr14Val * 0.1)).toFixed(2)) : Number(targetR.basePrice.toFixed(2));
        const plan = buildDynamicSnrAdrPlan('SELL', entry, allS, allR, adr14Val, atr14Val, PATEN_RULES.l3TpAdrMult, PATEN_RULES.l3FallbackTpAdrMult);
        if (plan) {
          out.push({
            type: 'SELL',
            orderType: 'SELL_LIMIT',
            executionType: 'LIMIT',
            entryPrice: entry,
            stopLoss: plan.stopLoss,
            takeProfit: plan.takeProfit,
            riskPips: plan.riskPips,
            rewardPips: plan.rewardPips,
            rrRatio: plan.rrRatio,
            layer: 3,
            setupGrade: 'L3',
            riskPercent: PATEN_RULES.l3RiskPercent,
            snrLevelName: `${targetR.name} [L3-${setObj.tag}]`,
            patternLabel: 'L3 Monthly Continuity',
            sessionName: sess.label,
            ema480: Number(ema480Val.toFixed(2)),
            ema200: Number(ema200Val.toFixed(2)),
            ema50: Number(ema50Val.toFixed(2)),
            ema20: Number(ema20Val.toFixed(2)),
            rsi14: Number(rsi14Val.toFixed(1)),
            atr14: Number(atr14Val.toFixed(2)),
            adr14: Number(adr14Val.toFixed(2)),
            closedBarTime: Number(c.time),
          });
          l3Added = true;
          break;
        }
      }
    }

    // 3C. Fallback Late-Month (mulai tgl >=16): Dynamic EMA20/50 Trend Pullback agar 100% bulan terisi!
    if (!l3Added && utcDate >= PATEN_RULES.l3FallbackDayOfMonth && snr700.length > 0) {
      const allS = snr700.filter((l) => l.type === 'SUPPORT').sort((a, b) => b.basePrice - a.basePrice);
      const allR = snr700.filter((l) => l.type === 'RESISTANCE').sort((a, b) => a.basePrice - b.basePrice);
      const tol = Math.max(0.8, adr14Val * 0.10);
      if (allS.length > 0 && allR.length > 0) {
        if (
          Number(c.close) > ema20Val &&
          ema20Val > ema50Val &&
          Number(c.close) > Number(c.open) &&
          (Number(c.close) - Number(c.low)) / range >= PATEN_RULES.l3FallbackStrongCloseRatio &&
          c.low <= ema20Val + tol
        ) {
          const entry = Number(Math.min(c.close - 0.5, ema20Val).toFixed(2));
          const plan = buildDynamicSnrAdrPlan('BUY', entry, allS, allR, adr14Val, atr14Val, PATEN_RULES.l3TpAdrMult, PATEN_RULES.l3FallbackTpAdrMult);
          if (plan) {
            out.push({
              type: 'BUY',
              orderType: 'BUY_LIMIT',
              executionType: 'LIMIT',
              entryPrice: entry,
              stopLoss: plan.stopLoss,
              takeProfit: plan.takeProfit,
              riskPips: plan.riskPips,
              rewardPips: plan.rewardPips,
              rrRatio: plan.rrRatio,
              layer: 3,
              setupGrade: 'L3',
              riskPercent: PATEN_RULES.l3RiskPercent,
              snrLevelName: 'EMA20 Dynamic [L3]',
              patternLabel: 'L3 Monthly EMA Pullback',
              sessionName: sess.label,
              ema480: Number(ema480Val.toFixed(2)),
              ema200: Number(ema200Val.toFixed(2)),
              ema50: Number(ema50Val.toFixed(2)),
              ema20: Number(ema20Val.toFixed(2)),
              rsi14: Number(rsi14Val.toFixed(1)),
              atr14: Number(atr14Val.toFixed(2)),
              adr14: Number(adr14Val.toFixed(2)),
              closedBarTime: Number(c.time),
            });
          }
        } else if (
          Number(c.close) < ema20Val &&
          ema20Val < ema50Val &&
          Number(c.close) < Number(c.open) &&
          (Number(c.high) - Number(c.close)) / range >= PATEN_RULES.l3FallbackStrongCloseRatio &&
          c.high >= ema20Val - tol
        ) {
          const entry = Number(Math.max(c.close + 0.5, ema20Val).toFixed(2));
          const plan = buildDynamicSnrAdrPlan('SELL', entry, allS, allR, adr14Val, atr14Val, PATEN_RULES.l3TpAdrMult, PATEN_RULES.l3FallbackTpAdrMult);
          if (plan) {
            out.push({
              type: 'SELL',
              orderType: 'SELL_LIMIT',
              executionType: 'LIMIT',
              entryPrice: entry,
              stopLoss: plan.stopLoss,
              takeProfit: plan.takeProfit,
              riskPips: plan.riskPips,
              rewardPips: plan.rewardPips,
              rrRatio: plan.rrRatio,
              layer: 3,
              setupGrade: 'L3',
              riskPercent: PATEN_RULES.l3RiskPercent,
              snrLevelName: 'EMA20 Dynamic [L3]',
              patternLabel: 'L3 Monthly EMA Pullback',
              sessionName: sess.label,
              ema480: Number(ema480Val.toFixed(2)),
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
      `SELECT order_type, entry_price FROM signals
       WHERE account_id = ? AND action = 'ORDER_CREATE' AND status IN ('QUEUED', 'DISPATCHED', 'SENT')
         AND (expires_at = 0 OR expires_at > ?)`
    )
    .all(accountId, now) as Array<{ order_type: string; entry_price: number }>;

  const activeOrders: ActiveOrderRef[] = [];
  for (const s of activeSignals) {
    activeOrders.push({
      type: String(s.order_type).toUpperCase().includes('SELL') ? 'SELL' : 'BUY',
      entryPrice: Number(s.entry_price || 0),
    });
  }

  let positions: Array<Record<string, unknown>> = [];
  let orders: Array<Record<string, unknown>> = [];
  try { positions = JSON.parse(String(acc.positions_json || '[]')); } catch { positions = []; }
  try { orders = JSON.parse(String(acc.orders_json || '[]')); } catch { orders = []; }

  const classified = classifyBrokerPositions(positions, magic);
  for (const rawPos of classified.positions) {
    const p = rawPos as Record<string, any>;
    if (p.source !== 'TRADINGFORGE') continue;
    activeOrders.push({
      type: String(p.type || '').toUpperCase().includes('SELL') ? 'SELL' : 'BUY',
      entryPrice: Number(p.openPrice || p.price_open || 0),
    });
  }
  for (const o of orders) {
    const oMagic = Number(o.magic ?? o.magicNumber ?? 0);
    if (oMagic !== 0 && oMagic !== magic) continue;
    activeOrders.push({
      type: String(o.type || o.orderType || '').toUpperCase().includes('SELL') ? 'SELL' : 'BUY',
      entryPrice: Number(o.openPrice || o.price || 0),
    });
  }

  const buyCount = activeOrders.filter((o) => o.type === 'BUY').length;
  const sellCount = activeOrders.filter((o) => o.type === 'SELL').length;
  const hasBuy = buyCount >= PATEN_RULES.maxSameDirPositions;
  const hasSell = sellCount >= PATEN_RULES.maxSameDirPositions;
  if (activeOrders.length >= PATEN_RULES.maxTotalActivePositions || (hasBuy && hasSell)) {
    return { evaluatedBarTime: closedBarTime, queued: 0 };
  }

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

  // Circuit-Breaker Global S6-PRO: cek apakah 2 transaksi tereksekusi terakhir berturut-turut kena SL -> jeda 24 jam!
  let globalCooldownUntil = 0;
  const lastDecided = db
    .prepare(
      `SELECT result, COALESCE(exit_time, entry_time) as t
       FROM trades
       WHERE account_id = ? AND is_deleted = 0 AND result IN ('TP', 'SL')
       ORDER BY COALESCE(exit_time, entry_time) DESC, id DESC LIMIT ?`
    )
    .all(accountId, PATEN_RULES.slStreakTrigger) as Array<{ result: string; t: number }>;
  if (
    lastDecided.length >= PATEN_RULES.slStreakTrigger &&
    lastDecided.every((r) => String(r.result).toUpperCase() === 'SL')
  ) {
    globalCooldownUntil = Number(lastDecided[0].t || 0) + PATEN_RULES.slStreakPauseHours * 3600;
  }

  // Cek apakah bulan UTC berjalan sudah memiliki transaksi tereksekusi (untuk Layer 3 Smart Monthly Continuity!)
  const closedDt = new Date(closedBarTime * 1000);
  const monthStartSec = Math.floor(Date.UTC(closedDt.getUTCFullYear(), closedDt.getUTCMonth(), 1, 0, 0, 0) / 1000);
  const monthTradeRow = db
    .prepare(
      `SELECT COUNT(*) as c FROM trades
       WHERE account_id = ? AND is_deleted = 0 AND result IN ('TP', 'SL')
         AND entry_time >= ?`
    )
    .get(accountId, monthStartSec) as { c: number };
  const hasOpenThisMonth = classified.positions.some((rawPos) => {
    const p = rawPos as Record<string, any>;
    return p.source === 'TRADINGFORGE' && Number(p.openedAt || p.time || 0) >= monthStartSec;
  });
  const monthHasExecuted = (monthTradeRow?.c || 0) > 0 || hasOpenThisMonth;

  const sliceForSnr = candles.slice(0, closedIdx + 1);
  const snrLevels700 = detectSnrLevels(sliceForSnr, { maxLookbackBars: PATEN_RULES.lookbackBars });
  const snrLevels1500 = PATEN_RULES.l2Enabled
    ? detectSnrLevels(sliceForSnr, { maxLookbackBars: PATEN_RULES.l2LookbackBars })
    : [];
  const snrLevels350 =
    PATEN_RULES.l3Enabled && !monthHasExecuted && closedDt.getUTCDate() >= PATEN_RULES.l3StartDayOfMonth
      ? detectSnrLevels(sliceForSnr, {
          maxLookbackBars: PATEN_RULES.l3LookbackBars,
          pivotLeft: PATEN_RULES.l3PivotLeft,
          pivotRight: PATEN_RULES.l3PivotRight,
        })
      : [];

  const candidates = evaluateOpsiE3OnClosedCandle({
    candles,
    closedIdx,
    snrLevels: snrLevels700,
    snrLevels1500,
    snrLevels350,
    monthHasExecuted,
    hasBuy,
    hasSell,
    activeOrders,
    recentSl,
    globalCooldownUntil,
  });

  if (candidates.length === 0) return { evaluatedBarTime: closedBarTime, queued: 0 };

  const accEquity = Number(acc.equity || acc.balance || 10000);
  const accLeverage = Number(acc.leverage || 100);
  const expiresAt = now + PATEN_RULES.staleLimitHours * 3600;
  let queued = 0;

  for (const cand of candidates) {
    const lot = calculateMarginUsedLot(accEquity, accLeverage, PATEN_RULES.marginRiskPercent);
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
      `Auto Live S6-PRO [L${cand.layer} ${cand.setupGrade} • Margin 2%] (${cand.patternLabel} • ${cand.snrLevelName} • RR 1:${cand.rrRatio} • RSI ${cand.rsi14} • ADR $${cand.adr14})`,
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
