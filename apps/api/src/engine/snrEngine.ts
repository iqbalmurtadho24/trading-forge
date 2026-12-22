import { PATEN_RULES } from '../config/patenRules.js';
import { extractCleanYear } from '../db/index.js';

export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export interface SNRLevel {
  id: string;
  name: string;
  label: string;
  price: number;
  basePrice: number;
  type: 'SUPPORT' | 'RESISTANCE';
  originalType: 'SUPPORT' | 'RESISTANCE';
  isRoleReversed: boolean;
  roleReversalType: 'SBR' | 'RBS' | 'NONE';
  startTime: number;
  lastSeenTime: number;
  lastTouchTime: number;
  zoneHigh: number;
  zoneLow: number;
  outerHigh: number;
  outerLow: number;
  touches: number;
  touchCount: number;
  wickTouches: number;
  bodyTouches: number;
  distancePips: number;
  color: string;
  isClosest: boolean;
  isNewest: boolean;
}

export interface TradeRecord {
  id: string;
  no?: number;
  symbol?: string;
  type: 'BUY' | 'SELL';
  executionType?: string;
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  entryTime: number;
  entryDate?: string;
  exitPrice?: number | null;
  exitTime?: number | null;
  exitDate?: string | null;
  openedAtTime?: number | null;
  status: string;
  result: string;
  pips: number;
  pnl: number;
  lot?: number;
  timeframe?: string;
  snrDistance?: number;
  snrLookbackBars?: number;
  snrLevelName?: string;
  setupName?: string;
  durationFormatted?: string;
  notes?: string;
}

export interface SessionInfo {
  code: 'OVERLAP' | 'LONDON' | 'NEW_YORK' | 'ASIAN' | 'OFF_HOURS';
  isHighProbability: boolean;
  label: string;
  wibRange: string;
  utcRange: string;
}

/**
 * 1. Sesi Emas XAUUSD (presisi dari snrConfirmationEngine.ts)
 */
export function getXauusdSession(timestampSec = Math.floor(Date.now() / 1000)): SessionInfo {
  const d = new Date(timestampSec * 1000);
  const dec = d.getUTCHours() + d.getUTCMinutes() / 60;
  if (dec >= 12 && dec <= 16) {
    return { code: 'OVERLAP', isHighProbability: true, label: 'Golden Time: London-NY Overlap', wibRange: '19:00 - 23:00 WIB', utcRange: '12:00 - 16:00 UTC' };
  }
  if (dec >= 7 && dec < 12) {
    return { code: 'LONDON', isHighProbability: true, label: 'London Open Session', wibRange: '14:00 - 19:00 WIB', utcRange: '07:00 - 12:00 UTC' };
  }
  if (dec > 16 && dec <= 21) {
    return { code: 'NEW_YORK', isHighProbability: true, label: 'New York Session', wibRange: '23:00 - 04:00 WIB', utcRange: '16:00 - 21:00 UTC' };
  }
  if (dec >= 0 && dec < 7) {
    return { code: 'ASIAN', isHighProbability: false, label: 'Asian Session (Low Liquidity)', wibRange: '07:00 - 14:00 WIB', utcRange: '00:00 - 07:00 UTC' };
  }
  return { code: 'OFF_HOURS', isHighProbability: false, label: 'Off-Hours (Spread Lebar)', wibRange: '04:00 - 07:00 WIB', utcRange: '21:00 - 00:00 UTC' };
}

/**
 * 2. Teori Margin Used Lot Calculator (presisi dari api.php calculateMarginUsedLot)
 * Lot = floor(((Equity * (riskPercent / 100) * Leverage) / 100000) * 100) / 100
 */
export function calculateMarginUsedLot(
  equity: number,
  leverage = 100,
  riskPercent: number = PATEN_RULES.marginRiskPercent
): number {
  const eq = equity > 0 ? equity : 10000;
  const lev = leverage > 0 ? leverage : 100;
  const marginUsed = eq * (riskPercent / 100);
  let lot = Math.floor(((marginUsed * lev) / 100000) * 100) / 100;
  if (lot < 0.01) lot = 0.01;
  if (lot > 50.0) lot = 50.0;
  return Number(lot.toFixed(2));
}

/**
 * 2B. Fixed-Risk per SL Lot Calculator (1B-Plus B-MAX: Tiered Risk 3.0% Standar / 4.5% Grade A+)
 * Setiap SL selalu terukur exact % equity, dengan plafon margin aman maks 15% equity.
 */
export function calculateFixedRiskLot(
  equity: number,
  slPips: number,
  riskPercent: number = PATEN_RULES.standardRiskPercent,
  leverage = 100,
  maxMarginPercent: number = PATEN_RULES.maxRiskMarginPercent
): number {
  const eq = equity > 0 ? equity : 10000;
  const pips = slPips > 0 ? slPips : 100;
  const lev = leverage > 0 ? leverage : 100;
  const riskUsd = eq * (riskPercent / 100);
  const rawLot = riskUsd / (pips * 10); // XAUUSD: 1.00 lot = $10 per pip ($100 per $1)
  const maxMarginLot = calculateMarginUsedLot(eq, lev, maxMarginPercent);
  let lot = Math.floor(rawLot * 100) / 100;
  if (lot > maxMarginLot) lot = maxMarginLot;
  if (lot < 0.01) lot = 0.01;
  if (lot > 50.0) lot = 50.0;
  return Number(lot.toFixed(2));
}

/**
 * 3. Filter Pre-Entry Outcome-Blind 3 Lapis (presisi dari simulationFilter.ts)
 * Permanen ON mengikuti PATEN_RULES (OPTIMAL_HYBRID).
 */
export function evaluateOutcomeBlindFilter(t: TradeRecord): { excluded: boolean; reason: string | null } {
  const risk = Math.abs((t.entryPrice || 0) - (t.stopLoss || 0));
  const reward = Math.abs((t.takeProfit || 0) - (t.entryPrice || 0));
  const plannedRR = risk > 0 ? reward / risk : 0;
  const slPips = Math.round(risk * 10);

  let fillDelayHours = 0;
  if (t.openedAtTime && t.entryTime && t.openedAtTime > t.entryTime) {
    fillDelayHours = (t.openedAtTime - t.entryTime) / 3600;
  }

  if (PATEN_RULES.filterGreedyTightSL && slPips > 0 && slPips < 50 && plannedRR > 2.0) {
    return { excluded: true, reason: 'Greedy Tight SL (SL < 50 pips & RR > 2.0)' };
  }
  if (PATEN_RULES.filterStaleLimit && fillDelayHours > PATEN_RULES.staleLimitHours) {
    return { excluded: true, reason: 'Stale Limit Order (Delay Jemput > 24 Jam)' };
  }
  if (PATEN_RULES.filterMaxRR3 && plannedRR > 3.01) {
    return { excluded: true, reason: `Maksimal RR 1:3 (Planned RR 1:${plannedRR.toFixed(1)} > 3.0)` };
  }
  return { excluded: false, reason: null };
}

/**
 * 4. Deteksi Level SNR Baku — Port 100% Presisi dari indicators.ts (calculateSNRLevels)
 * - Pivot Kiri 8, Pivot Kanan 4, Lookback 700 Bar (Opsi 1 F6-B), Kombinasi Ekor & Body
 * - Dynamic Spacing: minSeparation = max(3.5, staticSpan/12), minGap = max(1.0, staticSpan/40), clusterTolerance = max(1.2, minSeparation*0.35)
 * - Mendukung Role Reversal (SBR / RBS) dan penanda [Garis Terbaru]
 */
export function detectSnrLevels(
  candles: Candle[],
  opts?: { maxLookbackBars?: number; pivotLeft?: number; pivotRight?: number }
): SNRLevel[] {
  const pivotLeft = opts?.pivotLeft ?? 8;
  const pivotRight = opts?.pivotRight ?? 4;
  const minRequired = pivotLeft + pivotRight + 1;
  if (candles.length < minRequired) return [];

  const lookbackBars = opts?.maxLookbackBars ?? (PATEN_RULES.lookbackBars || 700);
  const slice = candles.slice(-Math.min(lookbackBars, candles.length));
  const currentPrice = slice[slice.length - 1].close;
  const minimumBuffer = PATEN_RULES.innerBufferPips / 10; // $1.00 (10 pips)
  const slDistance = PATEN_RULES.outerBufferPips / 10; // $2.50 (25 pips)
  const maxLevels = 4; // 4 Resistance + 4 Support utama tersebar merata (chart merender 3 terdekat tiap sisi)

  let staticHigh = -Infinity;
  let staticLow = Infinity;
  for (const c of slice) {
    if (c.high > staticHigh) staticHigh = c.high;
    if (c.low < staticLow) staticLow = c.low;
  }
  if (!Number.isFinite(staticHigh) || !Number.isFinite(staticLow) || staticHigh <= staticLow) {
    staticHigh = currentPrice + 20;
    staticLow = currentPrice - 20;
  }

  const staticSpan = Math.max(20.0, staticHigh - staticLow);
  const minSeparation = Math.max(3.5, staticSpan / 12);
  const minGap = Math.max(1.0, staticSpan / 40);
  const clusterTolerance = Math.max(1.2, minSeparation * 0.35);

  interface RawPivot {
    price: number;
    barIndex: number;
    time: number;
    type: 'HIGH' | 'LOW';
    clearance: number;
    isRecent: boolean;
  }

  const rawPivots: RawPivot[] = [];
  const recentThreshold = slice.length - Math.min(250, Math.floor(slice.length / 2));

  for (let i = pivotLeft; i < slice.length - pivotRight; i++) {
    const cand = slice[i];
    const candHigh = cand.high;
    const candLow = cand.low;

    let isHigh = true;
    for (let k = 1; k <= pivotLeft; k++) {
      if (slice[i - k].high > candHigh) { isHigh = false; break; }
    }
    if (isHigh) {
      for (let k = 1; k <= pivotRight; k++) {
        if (slice[i + k].high > candHigh) { isHigh = false; break; }
      }
    }
    if (isHigh) {
      let leftCl = 0;
      while (leftCl < 60 && i - 1 - leftCl >= 0 && slice[i - 1 - leftCl].high <= candHigh) leftCl++;
      let rightCl = 0;
      while (rightCl < 60 && i + 1 + rightCl < slice.length && slice[i + 1 + rightCl].high <= candHigh) rightCl++;
      rawPivots.push({
        price: candHigh,
        barIndex: i,
        time: cand.time,
        type: 'HIGH',
        clearance: leftCl + rightCl,
        isRecent: i >= recentThreshold,
      });
    }

    let isLow = true;
    for (let k = 1; k <= pivotLeft; k++) {
      if (slice[i - k].low < candLow) { isLow = false; break; }
    }
    if (isLow) {
      for (let k = 1; k <= pivotRight; k++) {
        if (slice[i + k].low < candLow) { isLow = false; break; }
      }
    }
    if (isLow) {
      let leftCl = 0;
      while (leftCl < 60 && i - 1 - leftCl >= 0 && slice[i - 1 - leftCl].low >= candLow) leftCl++;
      let rightCl = 0;
      while (rightCl < 60 && i + 1 + rightCl < slice.length && slice[i + 1 + rightCl].low >= candLow) rightCl++;
      rawPivots.push({
        price: candLow,
        barIndex: i,
        time: cand.time,
        type: 'LOW',
        clearance: leftCl + rightCl,
        isRecent: i >= recentThreshold,
      });
    }
  }

  const peakCandle = slice.reduce((max, c) => (c.high > max.high ? c : max), slice[0]);
  const troughCandle = slice.reduce((min, c) => (c.low < min.low ? c : min), slice[0]);
  if (peakCandle) {
    rawPivots.push({ price: peakCandle.high, barIndex: slice.indexOf(peakCandle), time: peakCandle.time, type: 'HIGH', clearance: 120, isRecent: false });
  }
  if (troughCandle) {
    rawPivots.push({ price: troughCandle.low, barIndex: slice.indexOf(troughCandle), time: troughCandle.time, type: 'LOW', clearance: 120, isRecent: false });
  }
  if (rawPivots.length === 0) return [];

  rawPivots.sort((a, b) => a.time - b.time);

  interface SNRCluster {
    basePrice: number;
    mainClearance: number;
    pivotsCount: number;
    startTime: number;
    lastSeenTime: number;
    initialType: 'SUPPORT' | 'RESISTANCE';
    totalClearance: number;
    hasRecentPivot: boolean;
  }

  const clusters: SNRCluster[] = [];
  for (const p of rawPivots) {
    const existing = clusters.find((cl) => Math.abs(cl.basePrice - p.price) <= clusterTolerance);
    if (existing) {
      existing.pivotsCount++;
      existing.lastSeenTime = Math.max(existing.lastSeenTime, p.time);
      existing.totalClearance += p.clearance;
      if (p.isRecent) existing.hasRecentPivot = true;
      if (p.clearance > existing.mainClearance) {
        existing.basePrice = p.price;
        existing.mainClearance = p.clearance;
      }
    } else {
      clusters.push({
        basePrice: p.price,
        mainClearance: p.clearance,
        pivotsCount: 1,
        startTime: p.time,
        lastSeenTime: p.time,
        initialType: p.type === 'HIGH' ? 'RESISTANCE' : 'SUPPORT',
        totalClearance: p.clearance,
        hasRecentPivot: p.isRecent,
      });
    }
  }

  const tol = Math.max(0.8, clusterTolerance * 0.5);
  const evaluated = clusters.map((cl) => {
    let wickTouches = 0;
    let bodyTouches = 0;
    for (const c of slice) {
      if (Math.abs(c.open - cl.basePrice) <= tol || Math.abs(c.close - cl.basePrice) <= tol) bodyTouches++;
      else if (c.high >= cl.basePrice - tol && c.low <= cl.basePrice + tol) wickTouches++;
    }
    const touchCount = wickTouches + bodyTouches;
    const totalBounces = Math.max(cl.pivotsCount, touchCount);
    const totalScore = Math.min(50, totalBounces * 4) + Math.min(40, cl.totalClearance / 3) + (cl.hasRecentPivot ? 12 : 0);
    return { ...cl, wickTouches, bodyTouches, totalBounces, totalScore };
  });

  const candidateR = evaluated.filter((cl) => cl.basePrice >= currentPrice + minGap).sort((a, b) => b.totalScore - a.totalScore);
  const candidateS = evaluated.filter((cl) => cl.basePrice <= currentPrice - minGap).sort((a, b) => b.totalScore - a.totalScore);

  const selectedR: typeof evaluated = [];
  for (const cand of candidateR) {
    if (selectedR.length >= maxLevels) break;
    if (selectedR.every((s) => Math.abs(s.basePrice - cand.basePrice) >= minSeparation)) selectedR.push(cand);
  }
  selectedR.sort((a, b) => a.basePrice - b.basePrice);

  const selectedS: typeof evaluated = [];
  for (const cand of candidateS) {
    if (selectedS.length >= maxLevels) break;
    if (selectedS.every((s) => Math.abs(s.basePrice - cand.basePrice) >= minSeparation)) selectedS.push(cand);
  }
  selectedS.sort((a, b) => b.basePrice - a.basePrice);

  let newest: (typeof evaluated)[number] | null = null;
  let maxSeen = -Infinity;
  for (const cl of [...selectedR, ...selectedS]) {
    if (cl.lastSeenTime > maxSeen) { maxSeen = cl.lastSeenTime; newest = cl; }
  }

  const result: SNRLevel[] = [];
  selectedR.forEach((cl, idx) => {
    const isClosest = idx === 0;
    const isRoleReversed = cl.initialType === 'SUPPORT';
    const isNewest = cl === newest;
    let name = isClosest ? (isRoleReversed ? 'Resistance (SBR - Terdekat)' : 'Resistance Terdekat (R1)') : (isRoleReversed ? `R${idx + 1} (SBR)` : `R${idx + 1}`);
    if (isNewest) name += ' [Garis Terbaru]';
    const bp = Number(cl.basePrice.toFixed(2));
    result.push({
      id: `snr_r${idx + 1}`,
      name,
      label: name,
      price: bp,
      basePrice: bp,
      type: 'RESISTANCE',
      originalType: cl.initialType,
      isRoleReversed,
      roleReversalType: isRoleReversed ? 'SBR' : 'NONE',
      startTime: cl.startTime,
      lastSeenTime: cl.lastSeenTime,
      lastTouchTime: cl.lastSeenTime,
      zoneHigh: Number((bp + minimumBuffer).toFixed(2)),
      zoneLow: Number((bp - minimumBuffer).toFixed(2)),
      outerHigh: Number((bp + slDistance).toFixed(2)),
      outerLow: Number((bp - slDistance).toFixed(2)),
      touches: cl.totalBounces,
      touchCount: cl.totalBounces,
      wickTouches: cl.wickTouches,
      bodyTouches: cl.bodyTouches,
      distancePips: Math.round(Math.abs(bp - currentPrice) * 10),
      color: isNewest ? '#FBBF24' : isRoleReversed ? '#F97316' : '#FF5252',
      isClosest,
      isNewest,
    });
  });

  selectedS.forEach((cl, idx) => {
    const isClosest = idx === 0;
    const isRoleReversed = cl.initialType === 'RESISTANCE';
    const isNewest = cl === newest;
    let name = isClosest ? (isRoleReversed ? 'Support (RBS - Terdekat)' : 'Support Terdekat (S1)') : (isRoleReversed ? `S${idx + 1} (RBS)` : `S${idx + 1}`);
    if (isNewest) name += ' [Garis Terbaru]';
    const bp = Number(cl.basePrice.toFixed(2));
    result.push({
      id: `snr_s${idx + 1}`,
      name,
      label: name,
      price: bp,
      basePrice: bp,
      type: 'SUPPORT',
      originalType: cl.initialType,
      isRoleReversed,
      roleReversalType: isRoleReversed ? 'RBS' : 'NONE',
      startTime: cl.startTime,
      lastSeenTime: cl.lastSeenTime,
      lastTouchTime: cl.lastSeenTime,
      zoneHigh: Number((bp + minimumBuffer).toFixed(2)),
      zoneLow: Number((bp - minimumBuffer).toFixed(2)),
      outerHigh: Number((bp + slDistance).toFixed(2)),
      outerLow: Number((bp - slDistance).toFixed(2)),
      touches: cl.totalBounces,
      touchCount: cl.totalBounces,
      wickTouches: cl.wickTouches,
      bodyTouches: cl.bodyTouches,
      distancePips: Math.round(Math.abs(currentPrice - bp) * 10),
      color: isNewest ? '#FBBF24' : isRoleReversed ? '#00E5FF' : '#00BFA5',
      isClosest,
      isNewest,
    });
  });

  return result;
}

/**
 * 5. Evaluasi 1 Order Terhadap 1 Candle — SL-First Tie-Break & 24h Stale Limit Auto-Cancel
 * Presisi dari backtestEngine.ts (No-Martingale, Fixed SL/TP)
 */
export function evaluateSingleOrderOnCandle(
  order: {
    type: 'BUY' | 'SELL';
    executionType: 'LIMIT' | 'STOP' | 'MARKET';
    entryPrice: number;
    stopLoss: number;
    takeProfit: number;
    entryTime: number;
    status: 'PENDING' | 'OPEN';
  },
  candle: Candle
): { status: 'PENDING' | 'OPEN' | 'CLOSED_TP' | 'CLOSED_SL' | 'CLOSED_EXPIRED'; exitPrice?: number; pips?: number } {
  let st = order.status;

  if (st === 'PENDING') {
    const maxSec =
      PATEN_RULES.filterStaleLimit && order.executionType === 'LIMIT'
        ? PATEN_RULES.staleLimitHours * 3600
        : PATEN_RULES.autoCancelHours * 3600;
    if (candle.time >= order.entryTime + maxSec) {
      return { status: 'CLOSED_EXPIRED', exitPrice: candle.close, pips: 0 };
    }
    const triggered =
      order.type === 'BUY'
        ? order.executionType === 'LIMIT'
          ? candle.low <= order.entryPrice
          : candle.high >= order.entryPrice
        : order.executionType === 'LIMIT'
          ? candle.high >= order.entryPrice
          : candle.low <= order.entryPrice;
    if (!triggered) return { status: 'PENDING' };
    st = 'OPEN';
  }

  if (st === 'OPEN') {
    const hitSl = order.type === 'BUY' ? candle.low <= order.stopLoss : candle.high >= order.stopLoss;
    const hitTp = order.type === 'BUY' ? candle.high >= order.takeProfit : candle.low <= order.takeProfit;
    // SL-FIRST TIE-BREAK (konservatif bila SL dan TP sama-sama tersentuh dalam 1 candle)
    if (hitSl) {
      const pips = -Math.round(Math.abs(order.entryPrice - order.stopLoss) * 10);
      return { status: 'CLOSED_SL', exitPrice: order.stopLoss, pips };
    }
    if (hitTp) {
      const pips = Math.round(Math.abs(order.takeProfit - order.entryPrice) * 10);
      return { status: 'CLOSED_TP', exitPrice: order.takeProfit, pips };
    }
    return { status: 'OPEN' };
  }

  return { status: st };
}

/**
 * 6. Klasifikasi Posisi MT4/MT5: External (Luar TF) vs TradingForge (Magic 777888 / TF_ comment)
 */
export function classifyBrokerPositions(
  positions: Array<Record<string, unknown>>,
  magicNumber: number = PATEN_RULES.defaultMagicNumber
) {
  const enriched = positions.map((p) => {
    const pMagic = Number(p.magic ?? 0);
    const pComm = String(p.comment ?? '');
    const isTf = pMagic === magicNumber || pComm.startsWith('TF_') || pComm.includes('TradingForge');
    return {
      ...p,
      source: isTf ? ('TRADINGFORGE' as const) : ('EXTERNAL' as const),
    };
  });
  const externalCount = enriched.filter((p) => p.source === 'EXTERNAL').length;
  const tfCount = enriched.filter((p) => p.source === 'TRADINGFORGE').length;
  return { positions: enriched, externalCount, tfCount };
}

/**
 * 7. Komputasi Metrik Lengkap + Matriks Pips Kalender (Tahun 4-Digit Bersih × Jan–Des + YTD + TOTAL)
 */
export function computeFullAnalytics(trades: TradeRecord[], initialCapital = 5000, lotOverride?: number) {
  const evaluated = trades.map((t) => ({ trade: t, filter: evaluateOutcomeBlindFilter(t) }));
  const validTrades = evaluated.filter((x) => !x.filter.excluded).map((x) => x.trade);

  const calcMetrics = (list: TradeRecord[]) => {
    const expired = list.filter((t) => t.result === 'EXPIRED' || t.status === 'CLOSED_EXPIRED');
    const closed = list.filter((t) => t.result === 'TP' || t.result === 'SL' || t.status === 'CLOSED_TP' || t.status === 'CLOSED_SL');
    const effLot = lotOverride && Number.isFinite(lotOverride) ? lotOverride : PATEN_RULES.defaultLotSize;
    const pipDollarFactor = effLot * 10; // XAUUSD: 1.00 lot = $10/pip (0.10 lot = $1/pip)
    const hasActualPnl = closed.some((t) => Math.abs(Number(t.pnl || 0)) > 0);
    const pnlOf = (t: TradeRecord) => {
      if (hasActualPnl && Number.isFinite(Number(t.pnl))) return Number(t.pnl);
      return Number.isFinite(Number(t.pips)) ? Number(t.pips) * pipDollarFactor : Number(t.pnl || 0);
    };

    const wins = closed.filter((t) => t.result === 'TP' || (pnlOf(t) > 0 && t.result !== 'SL'));
    const losses = closed.filter((t) => t.result === 'SL' || pnlOf(t) < 0);
    const grossProfit = wins.reduce((s, t) => s + Math.max(0, pnlOf(t)), 0);
    const grossLoss = Math.abs(losses.reduce((s, t) => s + Math.min(0, pnlOf(t)), 0));
    const netPnl = closed.reduce((s, t) => s + pnlOf(t), 0);
    const netPips = closed.reduce((s, t) => s + (Number(t.pips) || 0), 0);
    const winPips = wins.reduce((s, t) => s + Math.max(0, Number(t.pips) || 0), 0);
    const lossPips = Math.abs(losses.reduce((s, t) => s + Math.min(0, Number(t.pips) || 0), 0));
    const winRate = closed.length ? (wins.length / closed.length) * 100 : 0;
    const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? 9.99 : 0;

    const chrono = [...closed].sort((a, b) => (a.entryTime || 0) - (b.entryTime || 0));
    let curPips = 0, peakPips = 0, maxDdPips = 0;
    let curBal = initialCapital, peakBal = initialCapital, maxDdPct = 0, maxDdUsd = 0;
    let curW = 0, curWPips = 0, curWUsd = 0, maxW = 0, maxWPips = 0;
    let curL = 0, curLPips = 0, curLUsd = 0, maxL = 0, maxLPips = 0;
    const winRuns: Array<{ count: number; pips: number; usd: number }> = [];
    const lossRuns: Array<{ count: number; pips: number; usd: number }> = [];
    const winStreaks: Record<number, number> = {};
    const lossStreaks: Record<number, number> = {};
    let totalDurSec = 0;
    const SHORT_MO = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
    const formatShortDate = (t: TradeRecord): { shortLabel: string; fullDate: string } => {
      const raw = String(t.entryDate || '').trim();
      const iso = raw.match(/(20\d{2})[-/](\d{1,2})[-/](\d{1,2})(?:\s+(\d{2}:\d{2}))?/);
      if (iso) {
        const yy = iso[1].slice(2);
        const mo = SHORT_MO[Math.max(0, Math.min(11, Number(iso[2]) - 1))] || iso[2];
        const dd = String(Number(iso[3])).padStart(2, '0');
        return { shortLabel: `${dd} ${mo} ${yy}`, fullDate: raw };
      }
      if (t.entryTime && t.entryTime > 946684800) {
        const sec = t.entryTime > 1e11 ? Math.floor(t.entryTime / 1000) : t.entryTime;
        const d = new Date(sec * 1000);
        const dd = String(d.getUTCDate()).padStart(2, '0');
        const mo = SHORT_MO[d.getUTCMonth()] || 'Jan';
        const yy = String(d.getUTCFullYear()).slice(2);
        const full = d.toISOString().replace('T', ' ').slice(0, 16);
        return { shortLabel: `${dd} ${mo} ${yy}`, fullDate: full };
      }
      return { shortLabel: raw.slice(0, 10) || '-', fullDate: raw || '-' };
    };

    const equityCurve: Array<{
      label: string;
      fullDate: string;
      pips: number;
      cumPips: number;
      usd: number;
      equity: number;
      tradePips: number;
      tradeUsd: number;
      result: string;
    }> = [
      {
        label: chrono.length > 0 ? formatShortDate(chrono[0]).shortLabel : 'Start',
        fullDate: chrono.length > 0 ? `Awal (${formatShortDate(chrono[0]).fullDate})` : 'Modal Awal',
        pips: 0,
        cumPips: 0,
        usd: initialCapital,
        equity: initialCapital,
        tradePips: 0,
        tradeUsd: 0,
        result: 'START',
      },
    ];

    chrono.forEach((t) => {
      const p = Number(t.pips) || 0;
      const u = pnlOf(t);
      curPips += p;
      curBal += u;
      if (curPips > peakPips) peakPips = curPips;
      if (peakPips - curPips > maxDdPips) maxDdPips = peakPips - curPips;
      if (curBal > peakBal) peakBal = curBal;
      if (peakBal - curBal > maxDdUsd) maxDdUsd = peakBal - curBal;
      const ddPct = peakBal > 0 ? ((peakBal - curBal) / peakBal) * 100 : 0;
      if (ddPct > maxDdPct) maxDdPct = ddPct;

      let dur = 0;
      if (t.exitTime && t.entryTime && t.exitTime > t.entryTime) dur = t.exitTime - t.entryTime;
      else dur = 86400; // fallback 1 hari jika tidak ada timestamp exit
      totalDurSec += dur;

      const isW = t.result === 'TP' || u > 0;
      const isL = t.result === 'SL' || u < 0;
      if (isW) {
        if (curL > 0) {
          lossStreaks[curL] = (lossStreaks[curL] || 0) + 1;
          lossRuns.push({ count: curL, pips: curLPips, usd: curLUsd });
          curL = 0; curLPips = 0; curLUsd = 0;
        }
        curW++; curWPips += p; curWUsd += u;
        if (curW > maxW) { maxW = curW; maxWPips = curWPips; }
      } else if (isL) {
        if (curW > 0) {
          winStreaks[curW] = (winStreaks[curW] || 0) + 1;
          winRuns.push({ count: curW, pips: curWPips, usd: curWUsd });
          curW = 0; curWPips = 0; curWUsd = 0;
        }
        curL++; curLPips += p; curLUsd += u;
        if (curL > maxL) { maxL = curL; maxLPips = curLPips; }
      }
      const roundedPips = Number(curPips.toFixed(1));
      const roundedBal = Number(curBal.toFixed(2));
      const { shortLabel, fullDate } = formatShortDate(t);
      equityCurve.push({
        label: shortLabel,
        fullDate,
        pips: roundedPips,
        cumPips: roundedPips,
        usd: roundedBal,
        equity: roundedBal,
        tradePips: Number(p.toFixed(1)),
        tradeUsd: Number(u.toFixed(2)),
        result: String(t.result || ''),
      });
    });
    if (curW > 0) { winStreaks[curW] = (winStreaks[curW] || 0) + 1; winRuns.push({ count: curW, pips: curWPips, usd: curWUsd }); }
    if (curL > 0) { lossStreaks[curL] = (lossStreaks[curL] || 0) + 1; lossRuns.push({ count: curL, pips: curLPips, usd: curLUsd }); }

    const buildStreakBreakdown = (runs: Array<{ count: number; pips: number; usd: number }>) => {
      const m = new Map<number, { occurrences: number; totalPips: number; totalUsd: number }>();
      for (const r of runs) {
        if (r.count < 2) continue;
        const cur = m.get(r.count) || { occurrences: 0, totalPips: 0, totalUsd: 0 };
        cur.occurrences++;
        cur.totalPips += r.pips;
        cur.totalUsd += r.usd;
        m.set(r.count, cur);
      }
      return Array.from(m.entries())
        .sort((a, b) => b[0] - a[0])
        .map(([streakCount, v]) => ({
          streakName: `Consecutive ${streakCount}X`,
          streakCount,
          occurrences: v.occurrences,
          totalPips: Number(v.totalPips.toFixed(1)),
          profitUsd: Number(v.totalUsd.toFixed(2)),
        }));
    };

    const avgRr = closed.length
      ? closed.reduce((s, t) => {
          const r = Math.abs((t.entryPrice || 0) - (t.stopLoss || 0));
          const rew = Math.abs((t.takeProfit || 0) - (t.entryPrice || 0));
          return s + (r > 0 && rew > 0 ? rew / r : 1.5);
        }, 0) / closed.length
      : 1.5;

    const avgHoldSec = closed.length ? Math.round(totalDurSec / closed.length) : 0;
    const hDays = Math.floor(avgHoldSec / 86400);
    const hRem = avgHoldSec % 86400;
    const hHrs = Math.floor(hRem / 3600);
    const hMins = Math.floor((hRem % 3600) / 60);
    const hSecs = hRem % 60;
    const avgHoldingPeriodFormatted = `${hDays} Days ${String(hHrs).padStart(2, '0')}:${String(hMins).padStart(2, '0')}:${String(hSecs).padStart(2, '0')}`;
    const avgHoldingPeriodDays = Number((avgHoldSec / 86400).toFixed(2));

    return {
      totalTrades: list.length,
      closedCount: closed.length,
      expiredCount: expired.length,
      winCount: wins.length,
      lossCount: losses.length,
      winRate: Number(winRate.toFixed(2)),
      profitFactor: Number(profitFactor.toFixed(2)),
      netPips: Number(netPips.toFixed(1)),
      winPips: Number(winPips.toFixed(1)),
      lossPips: Number(lossPips.toFixed(1)),
      peakPips: Number(peakPips.toFixed(1)),
      netPnlUsd: Number(netPnl.toFixed(2)),
      grossProfit: Number(grossProfit.toFixed(2)),
      grossLoss: Number(grossLoss.toFixed(2)),
      balance: Number((initialCapital + netPnl).toFixed(2)),
      maxDrawdownPips: Number(maxDdPips.toFixed(1)),
      maxDrawdownUsd: Number(maxDdUsd.toFixed(2)),
      maxDrawdownPct: Number(maxDdPct.toFixed(2)),
      maxWinStreak: maxW,
      maxWinStreakPips: Number(maxWPips.toFixed(1)),
      maxLossStreak: maxL,
      maxLossStreakPips: Number(maxLPips.toFixed(1)),
      consecutiveProfitBreakdown: buildStreakBreakdown(winRuns),
      consecutiveLossBreakdown: buildStreakBreakdown(lossRuns),
      avgRr: Number(avgRr.toFixed(2)),
      avgRiskToReward: `1:${Number(avgRr.toFixed(2))}`,
      avgHoldingPeriodFormatted,
      avgHoldingPeriodDays,
      pipDollarFactor,
      effLot,
      winStreaks,
      lossStreaks,
      equityCurve,
      closed,
    };
  };

  const base = calcMetrics(trades);
  const active = calcMetrics(validTrades);

  // Extract clean year & month (1..12) — NEVER produces '19 O' / '2 No' bugs!
  const getYearMonth = (t: TradeRecord): { year: number; month: number } => {
    const year = extractCleanYear(t.entryDate, t.entryTime);
    if (t.entryDate) {
      const iso = String(t.entryDate).match(/20\d{2}[-/](\d{1,2})/);
      if (iso) {
        const m = Number(iso[1]);
        if (m >= 1 && m <= 12) return { year, month: m };
      }
      const idMonths: Record<string, number> = {
        jan: 1, feb: 2, mar: 3, apr: 4, mei: 5, may: 5, jun: 6, jul: 7, agu: 8, aug: 8, sep: 9, okt: 10, oct: 10, nov: 11, des: 12, dec: 12,
      };
      const lower = String(t.entryDate).toLowerCase();
      for (const [abbr, num] of Object.entries(idMonths)) {
        if (lower.includes(abbr)) return { year, month: num };
      }
    }
    if (t.entryTime && t.entryTime > 946684800) {
      const sec = t.entryTime > 1e11 ? Math.floor(t.entryTime / 1000) : t.entryTime;
      const d = new Date(sec * 1000);
      return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 };
    }
    return { year, month: 1 };
  };

  const calMap: Record<number, { months: (number | null)[]; ytd: number }> = {};
  const grandMonths: number[] = Array(12).fill(0);
  const grandHasData: boolean[] = Array(12).fill(false);
  let grandTotalPips = 0;

  const yearlyBucket: Record<number, TradeRecord[]> = {};
  const monthlyBucket: Record<string, TradeRecord[]> = {};
  const snrNameBucket: Record<string, TradeRecord[]> = {};

  active.closed.forEach((t) => {
    const { year, month } = getYearMonth(t);
    const pips = Number(t.pips) || 0;
    if (!calMap[year]) calMap[year] = { months: Array(12).fill(null), ytd: 0 };
    calMap[year].months[month - 1] = Number(((calMap[year].months[month - 1] ?? 0) + pips).toFixed(1));
    calMap[year].ytd = Number((calMap[year].ytd + pips).toFixed(1));
    grandMonths[month - 1] = Number((grandMonths[month - 1] + pips).toFixed(1));
    grandHasData[month - 1] = true;
    grandTotalPips = Number((grandTotalPips + pips).toFixed(1));

    if (!yearlyBucket[year]) yearlyBucket[year] = [];
    yearlyBucket[year].push(t);
    const ymKey = `${year}-${String(month).padStart(2, '0')}`;
    if (!monthlyBucket[ymKey]) monthlyBucket[ymKey] = [];
    monthlyBucket[ymKey].push(t);

    const lvlKey = String(t.snrLevelName || t.setupName || 'ForgeSNR M30').trim() || 'ForgeSNR M30';
    if (!snrNameBucket[lvlKey]) snrNameBucket[lvlKey] = [];
    snrNameBucket[lvlKey].push(t);
  });

  const calendarMatrix = {
    rows: Object.keys(calMap)
      .map(Number)
      .sort((a, b) => a - b)
      .map((year) => ({ year, months: calMap[year].months, ytd: calMap[year].ytd })),
    totals: grandMonths.map((v, i) => (grandHasData[i] ? v : null)),
    grandTotal: grandTotalPips,
  };

  const yearlySummary = Object.keys(yearlyBucket)
    .map(Number)
    .sort((a, b) => a - b)
    .map((y) => {
      const m = calcMetrics(yearlyBucket[y]);
      return { year: y, trades: m.closedCount, wins: m.winCount, losses: m.lossCount, winRate: m.winRate, netPips: m.netPips, netPnlUsd: m.netPnlUsd, netPnl: m.netPnlUsd };
    });

  const MONTH_NAMES = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
  const monthlySummary = Object.keys(monthlyBucket)
    .sort()
    .map((ym) => {
      const m = calcMetrics(monthlyBucket[ym]);
      const [yr, mo] = ym.split('-');
      const monthLabel = `${MONTH_NAMES[Number(mo) - 1] || mo} ${yr}`;
      return { month: ym, monthLabel, trades: m.closedCount, wins: m.winCount, losses: m.lossCount, winRate: m.winRate, netPips: m.netPips, netPnlUsd: m.netPnlUsd, netPnl: m.netPnlUsd };
    });

  const snrComparison = [0, 1, 2].map((dist) => {
    const subset = active.closed.filter((t) => (t.snrDistance ?? 0) === dist);
    const m = calcMetrics(subset);
    return {
      distance: dist,
      label: dist === 0 ? 'SNR +0 (Terdekat S1/R1 — Paten)' : `Jarak SNR +${dist}`,
      trades: m.closedCount,
      wins: m.winCount,
      losses: m.lossCount,
      winRate: m.winRate,
      netPips: m.netPips,
      netPnlUsd: m.netPnlUsd,
    };
  });

  const snrBreakdown = Object.entries(snrNameBucket)
    .map(([level, list]) => {
      const m = calcMetrics(list);
      return { level, trades: m.closedCount, wins: m.winCount, losses: m.lossCount, winRate: m.winRate, netPips: m.netPips, netPnlUsd: m.netPnlUsd };
    })
    .sort((a, b) => b.trades - a.trades);

  const activeMonthsCount = Math.max(1, monthlySummary.length);
  const activeYearsCount = Math.max(1, yearlySummary.length);
  const closedCnt = Math.max(1, active.closedCount);
  const cap = Math.max(1, initialCapital);

  const totalProfitPercent = Number(((active.netPnlUsd / cap) * 100).toFixed(2));
  const avgProfitPerTradeUsd = Number((active.netPnlUsd / closedCnt).toFixed(2));
  const avgProfitPerTradePercent = Number(((avgProfitPerTradeUsd / cap) * 100).toFixed(2));
  const avgProfitPerMonthUsd = Number((active.netPnlUsd / activeMonthsCount).toFixed(2));
  const avgProfitPerMonthPercent = Number(((avgProfitPerMonthUsd / cap) * 100).toFixed(2));
  const avgProfitPerYearUsd = Number((active.netPnlUsd / activeYearsCount).toFixed(2));
  const avgProfitPerYearPercent = Number(((avgProfitPerYearUsd / cap) * 100).toFixed(2));

  const avgPipsPerTrade = Number((active.netPips / closedCnt).toFixed(1));
  const avgPipsPerMonth = Number((active.netPips / activeMonthsCount).toFixed(1));
  const avgPipsPerYear = Number((active.netPips / activeYearsCount).toFixed(1));

  return {
    initialCapital,
    lotSize: active.effLot,
    pipDollarFactor: active.pipDollarFactor,
    baseline: {
      totalTrades: base.closedCount,
      winRate: base.winRate,
      netPips: base.netPips,
      netPnlUsd: base.netPnlUsd,
      maxDrawdownPips: base.maxDrawdownPips,
    },
    kpis: {
      totalTrades: trades.length,
      validTrades: active.closedCount,
      expiredCount: active.expiredCount,
      filteredOutCount: trades.length - validTrades.length,
      baseWinRate: base.winRate,
      winCount: active.winCount,
      lossCount: active.lossCount,
      winRate: active.winRate,
      profitFactor: active.profitFactor,
      netPips: active.netPips,
      winPips: active.winPips,
      lossPips: active.lossPips,
      peakPips: active.peakPips,
      netPnlUsd: active.netPnlUsd,
      totalProfitPercent,
      avgProfitPerTradeUsd,
      avgProfitPerTradePercent,
      avgProfitPerMonthUsd,
      avgProfitPerMonthPercent,
      avgProfitPerYearUsd,
      avgProfitPerYearPercent,
      avgPipsPerTrade,
      avgPipsPerMonth,
      avgPipsPerYear,
      grossProfit: active.grossProfit,
      grossLoss: active.grossLoss,
      balance: active.balance,
      maxDrawdownPips: active.maxDrawdownPips,
      maxDrawdownUsd: active.maxDrawdownUsd,
      maxDrawdownPct: active.maxDrawdownPct,
      maxWinStreak: active.maxWinStreak,
      maxWinStreakPips: active.maxWinStreakPips,
      maxLossStreak: active.maxLossStreak,
      maxLossStreakPips: active.maxLossStreakPips,
      avgRr: active.avgRr,
      avgRiskToReward: active.avgRiskToReward,
      avgHoldingPeriodFormatted: active.avgHoldingPeriodFormatted,
      avgHoldingPeriodDays: active.avgHoldingPeriodDays,
    },
    consecutiveProfitBreakdown: active.consecutiveProfitBreakdown,
    consecutiveLossBreakdown: active.consecutiveLossBreakdown,
    equityCurve: active.equityCurve,
    calendarMatrix,
    yearlySummary,
    monthlySummary,
    snrComparison,
    snrBreakdown,
    winStreaks: active.winStreaks,
    lossStreaks: active.lossStreaks,
  };
}
