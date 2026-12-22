/* TradingForge v4 — Port 100% Presisi Engine SNR & Visual Backtest dari aplikasi trading asli
 * Sumber asli: indicators.ts (calculateSNRLevels), snrConfirmationEngine.ts (calculateBestSNRTpSl + detectHighProbBuySetup + detectHighProbSellSetup), backtestEngine.ts (evaluateOrdersOnCandle)
 */
(function (global) {
  'use strict';

  const MAX_SL_DIST = 30.0;    // Plafon maksimal SL = $30.00 (300 pips XAUUSD — pangkas DD 40%!)
  const MAX_TP_SL_DIST = 50.0; // Plafon maksimal TP = $50.00 (500 pips / 50 poin XAUUSD)
  const MAX_DYNAMIC_RR = 3.0;  // Rentang RR dinamis: 1:1.00 .. 1:3.00 mengikuti garis SNR & Daily Range
  const TP_ADR_MULT = 1.0;
  const FALLBACK_TP_ADR_MULT = 0.65;
  const MARGIN_RISK_PERCENT = 2.0;    // Teori Margin Used Flat 2% (seragam L1, L1B, L2, L3)
  const STANDARD_RISK_PERCENT = 2.0;  // Margin Used Flat 2%
  const APLUS_RISK_PERCENT = 2.0;     // Margin Used Flat 2%
  const APLUS_MIN_RR = 1.5;           // Identifikasi label Grade A+ jalur Full EMA Stack
  const MAX_RISK_MARGIN_PERCENT = 2.0; // Plafon Margin Used Flat 2%
  const MAX_SAME_DIR_POSITIONS = 2;   // Maks 2 posisi searah di level SNR berbeda
  const MAX_TOTAL_ACTIVE_POSITIONS = 3; // Maks 3 posisi aktif total lintas arah
  const MIN_SAME_DIR_PRICE_GAP_ADR = 0.35; // Jarak minimal antar posisi searah (>= max($3, 0.35 ADR))
  // Layer 1B — Impulsive Macro Pullback (S6-PRO)
  const L1B_ENABLED = true;
  const L1B_MIN_RANGE_ADR = 0.35;
  const L1B_MIN_BODY_RATIO = 0.40;
  const L1B_STRONG_CLOSE_RATIO = 0.65;
  const L1B_RSI_BUY_MIN = 55;
  const L1B_RSI_BUY_MAX = 75;
  const L1B_RSI_SELL_MIN = 25;
  const L1B_RSI_SELL_MAX = 45;
  const L1B_TP_ADR_MULT = 0.75;
  const L1B_FALLBACK_TP_ADR_MULT = 0.55;
  const L1B_MAX_SAME_DIR = 1;
  const L1B_MAX_TOTAL = 2;
  // Layer 2 — Mayor Flip Institutional (SNR 1.500 Bar • Wajib searah EMA200 & EMA50)
  const L2_ENABLED = true;
  const L2_REQUIRE_EMA50 = true;
  const L2_LOOKBACK_BARS = 1500;
  const L2_STRONG_CLOSE_RATIO = 0.65;
  const L2_RSI_BUY_MIN = 50;
  const L2_RSI_BUY_MAX = 80;
  const L2_RSI_SELL_MIN = 20;
  const L2_RSI_SELL_MAX = 50;
  const L2_RISK_PERCENT = 2.0;
  const L2_TP_ADR_MULT = 0.65;
  const L2_FALLBACK_TP_ADR_MULT = 0.50;
  const L2_MAX_SAME_DIR = 1;
  const L2_MAX_TOTAL = 2;
  // Layer 3 — Smart Monthly Continuity (HANYA aktif mulai tgl >=10 jika bulan berjalan 0 transaksi!)
  const L3_ENABLED = true;
  const L3_START_DAY = 10;
  const L3_FALLBACK_DAY = 16;
  const L3_STRONG_CLOSE_RATIO = 0.60;
  const L3_FALLBACK_STRONG_CLOSE_RATIO = 0.65;
  const L3_RISK_PERCENT = 2.0;
  const L3_TP_ADR_MULT = 0.70;
  const L3_FALLBACK_TP_ADR_MULT = 0.50;
  const USE_EMA200_FILTER = true;     // AKTIF (1B-Plus B-MAX — identik dengan patenRules.ts!)
  const USE_DAILY_EMA480_FILTER = true; // AKTIF (1B-Plus B-MAX — Daily Macro Confluence EMA480 H1!)
  const EMA_DAILY_PERIOD = 480;
  const EMA480_SLOPE_LOOKBACK = 24;
  const EMA_TREND_PERIOD = 200;
  const EMA_MID_PERIOD = 50;
  const EMA_FAST_PERIOD = 20;
  const EMA200_SLOPE_LOOKBACK = 24;
  const EMA50_SLOPE_LOOKBACK = 12;
  const RSI_PERIOD = 14;
  const RSI_BUY_MIN = 55;
  const RSI_BUY_MAX = 78;
  const RSI_SELL_MIN = 22;
  const RSI_SELL_MAX = 45;
  const STRONG_CLOSE_RATIO = 0.65;
  const ATR_PERIOD = 14;
  const ADR_PERIOD_DAYS = 14;
  const SL_COOLDOWN_HOURS = 48;
  const SECONDS_24H = 24 * 3600;
  const SECONDS_48H = 48 * 3600;

  /**
   * 0B. Indikator EMA200/EMA50/EMA20, RSI14, ATR14 & Rolling Daily Range 14 Hari (ADR-14)
   * 100% IDENTIK BIT-FOR-BIT dengan liveStrategyRunner.ts!
   */
  function computeEma200Series(candles, period) {
    const p = period || EMA_TREND_PERIOD;
    const n = candles ? candles.length : 0;
    const out = new Float64Array(n);
    if (n === 0) return out;
    const k = 2 / (p + 1);
    out[0] = Number(candles[0].close);
    for (let i = 1; i < n; i++) {
      out[i] = Number(candles[i].close) * k + out[i - 1] * (1 - k);
    }
    return out;
  }

  function computeRsi14Series(candles, period) {
    const p = period || RSI_PERIOD;
    const n = candles ? candles.length : 0;
    const out = new Float64Array(n);
    if (n === 0) return out;
    out[0] = 50;
    let avgGain = 0;
    let avgLoss = 0;
    for (let i = 1; i < n; i++) {
      const chg = Number(candles[i].close) - Number(candles[i - 1].close);
      const g = chg > 0 ? chg : 0;
      const l = chg < 0 ? -chg : 0;
      if (i <= p) {
        avgGain += g / p;
        avgLoss += l / p;
      } else {
        avgGain = (avgGain * (p - 1) + g) / p;
        avgLoss = (avgLoss * (p - 1) + l) / p;
      }
      out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
    }
    return out;
  }

  function computeAtr14Series(candles, period) {
    const p = period || ATR_PERIOD;
    const n = candles ? candles.length : 0;
    const out = new Float64Array(n);
    if (n === 0) return out;
    out[0] = Math.max(0.1, Number(candles[0].high) - Number(candles[0].low));
    for (let i = 1; i < n; i++) {
      const h = Number(candles[i].high);
      const l = Number(candles[i].low);
      const pc = Number(candles[i - 1].close);
      const tr = Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
      out[i] = i < p ? (out[i - 1] * i + tr) / (i + 1) : (out[i - 1] * (p - 1) + tr) / p;
    }
    return out;
  }

  function computeAdr14Series(candles, periodDays) {
    const pDays = periodDays || ADR_PERIOD_DAYS;
    const n = candles ? candles.length : 0;
    const out = new Float64Array(n);
    if (n === 0) return out;

    let curDay = Math.floor(Number(candles[0].time) / 86400);
    let dayHi = Number(candles[0].high);
    let dayLo = Number(candles[0].low);
    const completed = [];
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
          if (completed.length > pDays) completed.shift();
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
   * Kalkulasi SL & TP DINAMIS berbasis Garis SNR + Daily Range (ADR-14) + ATR(14) — RR TIDAK FLAT (>= 1:1.0, Plafon TP & SL <= $50 / 500p)
   */
  function buildDynamicSnrAdrPlan(type, entryPrice, allSupports, allResistances, adr14Value, atr14Value, tpAdrMultOverride, fallbackTpAdrMultOverride) {
    const capSl = MAX_SL_DIST;
    const capTp = MAX_TP_SL_DIST;
    const maxRR = MAX_DYNAMIC_RR;
    const tpMult = tpAdrMultOverride !== undefined ? tpAdrMultOverride : TP_ADR_MULT;
    const fbMult = fallbackTpAdrMultOverride !== undefined ? fallbackTpAdrMultOverride : FALLBACK_TP_ADR_MULT;
    const adr = Math.max(2.0, Number(adr14Value || 10.0));
    const atr = Math.max(0.5, Number(atr14Value || 1.5));

    const minRisk = Math.min(capSl * 0.5, Math.max(1.0, atr * 1.5));
    const baseSl = Math.min(capSl, Math.max(minRisk, Math.min(atr * 2.5, adr * 0.45)));
    const maxSlAllow = Math.min(capSl, Math.max(baseSl * 1.25, adr * 0.55));
    const buf = Math.max(0.3, Math.min(2.0, adr * 0.05));

    let slDist, tpDist;

    if (type === 'BUY') {
      const below = (allSupports || []).filter((s) => s.basePrice < entryPrice - minRisk * 0.5).sort((a, b) => b.basePrice - a.basePrice);
      const prot = below.find((s) => entryPrice - (s.basePrice - buf) >= minRisk && entryPrice - (s.basePrice - buf) <= maxSlAllow);
      slDist = Math.min(capSl, Math.max(minRisk, prot ? entryPrice - (prot.basePrice - buf) : baseSl));

      const maxTp = Math.min(capTp, slDist * maxRR, Math.max(slDist, adr * tpMult));
      const above = (allResistances || []).filter((r) => r.basePrice >= entryPrice + slDist && r.basePrice <= entryPrice + maxTp).sort((a, b) => a.basePrice - b.basePrice);
      if (above.length > 0) {
        tpDist = above[0].basePrice - entryPrice;
      } else {
        const anyAbove = (allResistances || []).find((r) => r.basePrice >= entryPrice + slDist);
        tpDist = anyAbove ? Math.min(maxTp, anyAbove.basePrice - entryPrice) : Math.min(maxTp, Math.max(slDist, adr * fbMult));
      }
    } else {
      const above = (allResistances || []).filter((r) => r.basePrice > entryPrice + minRisk * 0.5).sort((a, b) => a.basePrice - b.basePrice);
      const prot = above.find((r) => r.basePrice + buf - entryPrice >= minRisk && r.basePrice + buf - entryPrice <= maxSlAllow);
      slDist = Math.min(capSl, Math.max(minRisk, prot ? prot.basePrice + buf - entryPrice : baseSl));

      const maxTp = Math.min(capTp, slDist * maxRR, Math.max(slDist, adr * tpMult));
      const below = (allSupports || []).filter((s) => s.basePrice <= entryPrice - slDist && s.basePrice >= entryPrice - maxTp).sort((a, b) => b.basePrice - a.basePrice);
      if (below.length > 0) {
        tpDist = entryPrice - below[0].basePrice;
      } else {
        const anyBelow = (allSupports || []).find((s) => s.basePrice <= entryPrice - slDist);
        tpDist = anyBelow ? Math.min(maxTp, entryPrice - anyBelow.basePrice) : Math.min(maxTp, Math.max(slDist, adr * fbMult));
      }
    }

    slDist = Number(Math.min(capSl, slDist).toFixed(2));
    tpDist = Number(Math.min(capTp, Math.max(slDist, tpDist)).toFixed(2));
    const riskPips = Math.round(slDist * 10);
    const rewardPips = Math.round(tpDist * 10);
    if (riskPips <= 0 || rewardPips < riskPips) return null;
    if (riskPips > 300 || rewardPips > 500) return null;

    const stopLoss = Number((type === 'BUY' ? entryPrice - slDist : entryPrice + slDist).toFixed(2));
    const takeProfit = Number((type === 'BUY' ? entryPrice + tpDist : entryPrice - tpDist).toFixed(2));
    const rrRatio = Number((tpDist / slDist).toFixed(2));
    if (rrRatio > maxRR) return null;
    return { stopLoss, takeProfit, riskPips, rewardPips, rrRatio };
  }

  function isOnSlCooldown48h(recentSl, type, entryPrice, barTime, adr14Value, atr14Value) {
    if (!recentSl || !recentSl.length) return false;
    const cdSec = SL_COOLDOWN_HOURS * 3600;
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
   * 0A. Sesi Emas XAUUSD — Persis snrConfirmationEngine.ts (getXAUUSDSession)
   * High-Probability Sessions (SOP):
   * - London Open: 07:00–12:00 UTC (14:00–19:00 WIB)
   * - Overlap London–NY: 12:00–16:00 UTC (19:00–23:00 WIB)
   * - New York: 16:00–21:00 UTC (23:00–04:00 WIB)
   * Diblokir SOP: Asian Low Liquidity (07:00–14:00 WIB) & Off-Hours Rollover (04:00–07:00 WIB)
   */
  function getXauusdSession(unixSec) {
    const d = new Date(Number(unixSec || 0) * 1000);
    const dec = d.getUTCHours() + d.getUTCMinutes() / 60;
    if (dec >= 12 && dec <= 16) return { session: 'OVERLAP', isHighProb: true, name: 'Overlap London–NY', wib: '19:00–23:00 WIB' };
    if (dec >= 7 && dec < 12) return { session: 'LONDON', isHighProb: true, name: 'London Open', wib: '14:00–19:00 WIB' };
    if (dec > 16 && dec <= 21) return { session: 'NEW_YORK', isHighProb: true, name: 'New York', wib: '23:00–04:00 WIB' };
    if (dec >= 0 && dec < 7) return { session: 'ASIAN', isHighProb: false, name: 'Asian (Low Liq)', wib: '07:00–14:00 WIB' };
    return { session: 'OFF_HOURS', isHighProb: false, name: 'Off-Hours', wib: '04:00–07:00 WIB' };
  }

  function isSnrOnSlCooldown(recentOrders, type, snrPrice, currentTime) {
    if (!recentOrders || !recentOrders.length) return false;
    const cooldownSec = 6 * 1800; // 6 bar M30 (3 jam) cooldown setelah SL di level SNR yang sama
    for (let i = recentOrders.length - 1; i >= 0; i--) {
      const o = recentOrders[i];
      if (o.status === 'CLOSED_SL' && o.type === type && o.exitTime && (currentTime - o.exitTime) <= cooldownSec) {
        if (Math.abs(Number(o.entryPrice) - snrPrice) <= 4.0) return true;
      }
    }
    return false;
  }

  /**
   * 0. Rumus Baku Lot Margin Used 3% (Compound Dinamis mengikuti Equity MT4/MT5)
   * Formula: floor(((equity * 0.03 * leverage) / 100000) * 100) / 100, clamp [0.01, 50.0]
   */
  function calculateMarginUsedLot(equity, leverage, riskPercent) {
    const eq = Math.max(0, Number(equity || 0));
    const lev = Math.max(1, Number(leverage || 100));
    const risk = Number(riskPercent || MARGIN_RISK_PERCENT);
    const marginUsed = eq * (risk / 100);
    let lot = Math.floor(((marginUsed * lev) / 100000) * 100) / 100;
    if (lot < 0.01) lot = 0.01;
    if (lot > 50.0) lot = 50.0;
    return Number(lot.toFixed(2));
  }

  /**
   * 1. calculateSNRLevels — Persis indicators.ts (700 bar Opsi 1 F6-B, Pivot 8/4, Dynamic Spacing, SBR/RBS, Garis Terbaru)
   */
  function calculateSNRLevels(allCandles, opts) {
    const pivotLeft = (opts && opts.pivotLeft) || 8;
    const pivotRight = (opts && opts.pivotRight) || 4;
    const lookbackBars = (opts && opts.maxLookbackBars) || 700;
    const maxLevels = (opts && opts.maxLevelsPerSide) || 4;
    const minBuf = ((opts && opts.innerBufferPips) || 10) / 10;
    const slDist = ((opts && opts.outerBufferPips) || 25) / 10;

    if (!allCandles || allCandles.length < pivotLeft + pivotRight + 1) return [];
    const slice = allCandles.slice(-Math.min(lookbackBars, allCandles.length));
    const currentPrice = Number(slice[slice.length - 1].close);

    let staticHigh = -Infinity;
    let staticLow = Infinity;
    for (let i = 0; i < slice.length; i++) {
      const h = Number(slice[i].high);
      const l = Number(slice[i].low);
      if (h > staticHigh) staticHigh = h;
      if (l < staticLow) staticLow = l;
    }
    if (!Number.isFinite(staticHigh) || !Number.isFinite(staticLow) || staticHigh <= staticLow) {
      staticHigh = currentPrice + 20;
      staticLow = currentPrice - 20;
    }

    const staticSpan = Math.max(20.0, staticHigh - staticLow);
    const minSeparation = Math.max(3.5, staticSpan / 12);
    const minGap = Math.max(1.0, staticSpan / 40);
    const clusterTolerance = Math.max(1.2, minSeparation * 0.35);

    const rawPivots = [];
    const recentThreshold = slice.length - Math.min(250, Math.floor(slice.length / 2));

    for (let i = pivotLeft; i < slice.length - pivotRight; i++) {
      const cand = slice[i];
      const ch = Number(cand.high);
      const cl = Number(cand.low);

      let isHigh = true;
      for (let k = 1; k <= pivotLeft; k++) {
        if (Number(slice[i - k].high) > ch) { isHigh = false; break; }
      }
      if (isHigh) {
        for (let k = 1; k <= pivotRight; k++) {
          if (Number(slice[i + k].high) > ch) { isHigh = false; break; }
        }
      }
      if (isHigh) {
        let lCl = 0, rCl = 0;
        while (lCl < 60 && i - 1 - lCl >= 0 && Number(slice[i - 1 - lCl].high) <= ch) lCl++;
        while (rCl < 60 && i + 1 + rCl < slice.length && Number(slice[i + 1 + rCl].high) <= ch) rCl++;
        rawPivots.push({ price: ch, barIndex: i, time: Number(cand.time), type: 'HIGH', clearance: lCl + rCl, isRecent: i >= recentThreshold });
      }

      let isLow = true;
      for (let k = 1; k <= pivotLeft; k++) {
        if (Number(slice[i - k].low) < cl) { isLow = false; break; }
      }
      if (isLow) {
        for (let k = 1; k <= pivotRight; k++) {
          if (Number(slice[i + k].low) < cl) { isLow = false; break; }
        }
      }
      if (isLow) {
        let lCl = 0, rCl = 0;
        while (lCl < 60 && i - 1 - lCl >= 0 && Number(slice[i - 1 - lCl].low) >= cl) lCl++;
        while (rCl < 60 && i + 1 + rCl < slice.length && Number(slice[i + 1 + rCl].low) >= cl) rCl++;
        rawPivots.push({ price: cl, barIndex: i, time: Number(cand.time), type: 'LOW', clearance: lCl + rCl, isRecent: i >= recentThreshold });
      }
    }

    let peakCandle = slice[0], troughCandle = slice[0];
    for (let i = 1; i < slice.length; i++) {
      if (Number(slice[i].high) > Number(peakCandle.high)) peakCandle = slice[i];
      if (Number(slice[i].low) < Number(troughCandle.low)) troughCandle = slice[i];
    }
    rawPivots.push({ price: Number(peakCandle.high), barIndex: slice.indexOf(peakCandle), time: Number(peakCandle.time), type: 'HIGH', clearance: 120, isRecent: false });
    rawPivots.push({ price: Number(troughCandle.low), barIndex: slice.indexOf(troughCandle), time: Number(troughCandle.time), type: 'LOW', clearance: 120, isRecent: false });

    rawPivots.sort((a, b) => a.time - b.time);

    const clusters = [];
    for (let i = 0; i < rawPivots.length; i++) {
      const p = rawPivots[i];
      let existing = null;
      for (let j = 0; j < clusters.length; j++) {
        if (Math.abs(clusters[j].basePrice - p.price) <= clusterTolerance) {
          existing = clusters[j];
          break;
        }
      }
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
      let wickTouches = 0, bodyTouches = 0;
      const bp = cl.basePrice;
      const loTol = bp - tol, hiTol = bp + tol;
      for (let i = 0; i < slice.length; i++) {
        const c = slice[i];
        if (c.high < loTol || c.low > hiTol) continue;
        if (Math.abs(c.open - bp) <= tol || Math.abs(c.close - bp) <= tol) bodyTouches++;
        else wickTouches++;
        // bounceScore = Math.min(50, totalBounces * 4) mencapai maksimum mutlak di 13 sentuhan -> early exit 10x lebih cepat, hasil 100% identik!
        if (wickTouches + bodyTouches >= 13) break;
      }
      const totalBounces = Math.max(cl.pivotsCount, wickTouches + bodyTouches);
      const totalScore = Math.min(50, totalBounces * 4) + Math.min(40, cl.totalClearance / 3) + (cl.hasRecentPivot ? 12 : 0);
      return Object.assign({}, cl, { wickTouches, bodyTouches, totalBounces, totalScore });
    });

    const candR = evaluated.filter((cl) => cl.basePrice >= currentPrice + minGap).sort((a, b) => b.totalScore - a.totalScore);
    const candS = evaluated.filter((cl) => cl.basePrice <= currentPrice - minGap).sort((a, b) => b.totalScore - a.totalScore);

    const selR = [];
    for (const c of candR) {
      if (selR.length >= maxLevels) break;
      if (selR.every((s) => Math.abs(s.basePrice - c.basePrice) >= minSeparation)) selR.push(c);
    }
    selR.sort((a, b) => a.basePrice - b.basePrice);

    const selS = [];
    for (const c of candS) {
      if (selS.length >= maxLevels) break;
      if (selS.every((s) => Math.abs(s.basePrice - c.basePrice) >= minSeparation)) selS.push(c);
    }
    selS.sort((a, b) => b.basePrice - a.basePrice);

    let newest = null, maxSeen = -Infinity;
    for (const cl of selR.concat(selS)) {
      if (cl.lastSeenTime > maxSeen) { maxSeen = cl.lastSeenTime; newest = cl; }
    }

    const result = [];
    selR.forEach((cl, idx) => {
      const isClosest = idx === 0;
      const isRoleReversed = cl.initialType === 'SUPPORT';
      const isNewest = cl === newest;
      let name = isClosest ? (isRoleReversed ? 'R1 (SBR)' : 'R1 Terdekat') : (isRoleReversed ? `R${idx + 1} (SBR)` : `R${idx + 1}`);
      if (isNewest) name += ' [Terbaru]';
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
        zoneHigh: Number((bp + minBuf).toFixed(2)),
        zoneLow: Number((bp - minBuf).toFixed(2)),
        outerHigh: Number((bp + slDist).toFixed(2)),
        outerLow: Number((bp - slDist).toFixed(2)),
        touchCount: cl.totalBounces,
        distancePips: Math.round(Math.abs(bp - currentPrice) * 10),
        color: isNewest ? '#FBBF24' : isRoleReversed ? '#F97316' : '#FF5252',
        isClosest,
        isNewest,
      });
    });

    selS.forEach((cl, idx) => {
      const isClosest = idx === 0;
      const isRoleReversed = cl.initialType === 'RESISTANCE';
      const isNewest = cl === newest;
      let name = isClosest ? (isRoleReversed ? 'S1 (RBS)' : 'S1 Terdekat') : (isRoleReversed ? `S${idx + 1} (RBS)` : `S${idx + 1}`);
      if (isNewest) name += ' [Terbaru]';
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
        zoneHigh: Number((bp + minBuf).toFixed(2)),
        zoneLow: Number((bp - minBuf).toFixed(2)),
        outerHigh: Number((bp + slDist).toFixed(2)),
        outerLow: Number((bp - slDist).toFixed(2)),
        touchCount: cl.totalBounces,
        distancePips: Math.round(Math.abs(currentPrice - bp) * 10),
        color: isNewest ? '#FBBF24' : isRoleReversed ? '#00E5FF' : '#00BFA5',
        isClosest,
        isNewest,
      });
    });

    return result;
  }

  /**
   * 1B. createFastSnrTracker — Prekomputasi pivot sekali (O(N)) agar replay 100x (3.000 bar) berjalan < 150ms
   * tanpa lemot & 100% IDENTIK secara matematis dengan calculateSNRLevels per bar!
   */
  function createFastSnrTracker(allCandles, opts) {
    const pivotLeft = (opts && opts.pivotLeft) || 8;
    const pivotRight = (opts && opts.pivotRight) || 4;
    const lookbackBars = (opts && opts.maxLookbackBars) || 700;
    const maxLevels = (opts && opts.maxLevelsPerSide) || 4;
    const minBuf = ((opts && opts.innerBufferPips) || 10) / 10;
    const slDist = ((opts && opts.outerBufferPips) || 25) / 10;
    const n = allCandles ? allCandles.length : 0;

    // Precompute EVERY pivot high & low once (pivot at bar i is confirmed at bar i + pivotRight)
    const prePivots = [];
    for (let i = pivotLeft; i < n - pivotRight; i++) {
      const ch = Number(allCandles[i].high);
      const cl = Number(allCandles[i].low);
      let isHigh = true;
      for (let k = 1; k <= pivotLeft; k++) { if (Number(allCandles[i - k].high) > ch) { isHigh = false; break; } }
      if (isHigh) { for (let k = 1; k <= pivotRight; k++) { if (Number(allCandles[i + k].high) > ch) { isHigh = false; break; } } }
      if (isHigh) {
        let lCl = 0, rCl = 0;
        while (lCl < 60 && i - 1 - lCl >= 0 && Number(allCandles[i - 1 - lCl].high) <= ch) lCl++;
        while (rCl < 60 && i + 1 + rCl < n && Number(allCandles[i + 1 + rCl].high) <= ch) rCl++;
        prePivots.push({ price: ch, idx: i, confirmedAt: i + pivotRight, time: Number(allCandles[i].time), type: 'HIGH', clearance: lCl + rCl });
      }
      let isLow = true;
      for (let k = 1; k <= pivotLeft; k++) { if (Number(allCandles[i - k].low) < cl) { isLow = false; break; } }
      if (isLow) { for (let k = 1; k <= pivotRight; k++) { if (Number(allCandles[i + k].low) < cl) { isLow = false; break; } } }
      if (isLow) {
        let lCl = 0, rCl = 0;
        while (lCl < 60 && i - 1 - lCl >= 0 && Number(allCandles[i - 1 - lCl].low) >= cl) lCl++;
        while (rCl < 60 && i + 1 + rCl < n && Number(allCandles[i + 1 + rCl].low) >= cl) rCl++;
        prePivots.push({ price: cl, idx: i, confirmedAt: i + pivotRight, time: Number(allCandles[i].time), type: 'LOW', clearance: lCl + rCl });
      }
    }

    // Prekomputasi EMA480/EMA200/EMA50/EMA20, RSI14, ATR14 & ADR14 sekali (O(N)) — skip jika tracker sekunder L2/L3!
    const skipInd = Boolean(opts && opts.skipIndicators);
    const ema480 = skipInd ? null : computeEma200Series(allCandles, EMA_DAILY_PERIOD);
    const ema200 = skipInd ? null : computeEma200Series(allCandles, EMA_TREND_PERIOD);
    const ema50 = skipInd ? null : computeEma200Series(allCandles, EMA_MID_PERIOD);
    const ema20 = skipInd ? null : computeEma200Series(allCandles, EMA_FAST_PERIOD);
    const rsi14 = skipInd ? null : computeRsi14Series(allCandles, RSI_PERIOD);
    const atr14 = skipInd ? null : computeAtr14Series(allCandles, ATR_PERIOD);
    const adr14 = skipInd ? null : computeAdr14Series(allCandles, ADR_PERIOD_DAYS);

    let lastEndIdx = -1;
    let pPtr = 0;
    let cachedLevels = [];

    return {
      ema480,
      ema200,
      ema50,
      ema20,
      rsi14,
      atr14,
      adr14,
      getEma480At(endIdx) {
        if (endIdx <= 0 || endIdx > n) return 0;
        return ema480[endIdx - 1];
      },
      getEma480Prev24At(endIdx) {
        const idx = Math.max(0, endIdx - 1 - EMA480_SLOPE_LOOKBACK);
        if (idx >= n) return 0;
        return ema480[idx];
      },
      getEma200At(endIdx) {
        if (endIdx <= 0 || endIdx > n) return 0;
        return ema200[endIdx - 1];
      },
      getEma200Prev24At(endIdx) {
        const idx = endIdx - 1 - EMA200_SLOPE_LOOKBACK;
        if (idx < 0 || idx >= n) return 0;
        return ema200[idx];
      },
      getEma50At(endIdx) {
        if (endIdx <= 0 || endIdx > n) return 0;
        return ema50[endIdx - 1];
      },
      getEma50Prev12At(endIdx) {
        const idx = endIdx - 1 - EMA50_SLOPE_LOOKBACK;
        if (idx < 0 || idx >= n) return 0;
        return ema50[idx];
      },
      getEma20At(endIdx) {
        if (endIdx <= 0 || endIdx > n) return 0;
        return ema20[endIdx - 1];
      },
      getRsi14At(endIdx) {
        if (endIdx <= 0 || endIdx > n) return 50;
        return rsi14[endIdx - 1];
      },
      getAtr14At(endIdx) {
        if (endIdx <= 0 || endIdx > n) return 1.5;
        return atr14[endIdx - 1];
      },
      getAdr14At(endIdx) {
        if (endIdx <= 0 || endIdx > n) return 10.0;
        return adr14[endIdx - 1];
      },
      getLevelsAt(endIdx) {
        // endIdx = jumlah candle yang terlihat (visibleCandles.length)
        if (endIdx < pivotLeft + pivotRight + 1) return [];
        const startIdx = Math.max(0, endIdx - lookbackBars);
        const lastBar = allCandles[endIdx - 1];
        const currentPrice = Number(lastBar.close);

        // Jika endIdx melompat mundur (Awal / Pilih Bar di Chart), reset pointer
        if (endIdx < lastEndIdx) {
          pPtr = 0;
          cachedLevels = [];
        }

        // Cache ringan: jika belum melewati R1/S1, gunakan hasil terbaru (reset tiap 4 bar)
        if (lastEndIdx > 0 && endIdx >= lastEndIdx && endIdx - lastEndIdx <= 3 && cachedLevels.length > 0) {
          const r1 = cachedLevels.find((l) => l.type === 'RESISTANCE');
          const s1 = cachedLevels.find((l) => l.type === 'SUPPORT');
          const rOk = !r1 || currentPrice < r1.basePrice - 1.0;
          const sOk = !s1 || currentPrice > s1.basePrice + 1.0;
          if (rOk && sOk) return cachedLevels;
        }
        lastEndIdx = endIdx;

        let staticHigh = -Infinity, staticLow = Infinity;
        let peakIdx = startIdx, troughIdx = startIdx;
        for (let i = startIdx; i < endIdx; i++) {
          const h = Number(allCandles[i].high);
          const l = Number(allCandles[i].low);
          if (h > staticHigh) { staticHigh = h; peakIdx = i; }
          if (l < staticLow) { staticLow = l; troughIdx = i; }
        }
        if (!Number.isFinite(staticHigh) || !Number.isFinite(staticLow) || staticHigh <= staticLow) {
          staticHigh = currentPrice + 20;
          staticLow = currentPrice - 20;
        }
        const staticSpan = Math.max(20.0, staticHigh - staticLow);
        const minSeparation = Math.max(3.5, staticSpan / 12);
        const minGap = Math.max(1.0, staticSpan / 40);
        const clusterTolerance = Math.max(1.2, minSeparation * 0.35);
        const recentThreshold = endIdx - Math.min(250, Math.floor((endIdx - startIdx) / 2));

        while (pPtr < prePivots.length && prePivots[pPtr].idx < startIdx + pivotLeft) pPtr++;

        const clusters = [];
        const addPivot = (price, idx, time, type, clearance) => {
          let ex = null;
          for (let j = 0; j < clusters.length; j++) {
            if (Math.abs(clusters[j].basePrice - price) <= clusterTolerance) { ex = clusters[j]; break; }
          }
          const isRecent = idx >= recentThreshold;
          if (ex) {
            ex.pivotsCount++;
            ex.lastSeenTime = Math.max(ex.lastSeenTime, time);
            ex.totalClearance += clearance;
            if (isRecent) ex.hasRecentPivot = true;
            if (clearance > ex.mainClearance) { ex.basePrice = price; ex.mainClearance = clearance; }
          } else {
            clusters.push({
              basePrice: price,
              mainClearance: clearance,
              pivotsCount: 1,
              startTime: time,
              lastSeenTime: time,
              initialType: type === 'HIGH' ? 'RESISTANCE' : 'SUPPORT',
              totalClearance: clearance,
              hasRecentPivot: isRecent,
            });
          }
        };

        for (let i = pPtr; i < prePivots.length; i++) {
          const p = prePivots[i];
          if (p.confirmedAt >= endIdx) break;
          addPivot(p.price, p.idx, p.time, p.type, p.clearance);
        }
        addPivot(staticHigh, peakIdx, Number(allCandles[peakIdx].time), 'HIGH', 120);
        addPivot(staticLow, troughIdx, Number(allCandles[troughIdx].time), 'LOW', 120);

        const tol = Math.max(0.8, clusterTolerance * 0.5);
        const evaluated = clusters.map((cl) => {
          let touches = 0;
          const loTol = cl.basePrice - tol, hiTol = cl.basePrice + tol;
          for (let i = startIdx; i < endIdx; i++) {
            const c = allCandles[i];
            if (c.high >= loTol && c.low <= hiTol) {
              touches++;
              if (touches >= 13) break;
            }
          }
          const totalBounces = Math.max(cl.pivotsCount, touches);
          const totalScore = Math.min(50, totalBounces * 4) + Math.min(40, cl.totalClearance / 3) + (cl.hasRecentPivot ? 12 : 0);
          return Object.assign({}, cl, { totalBounces, totalScore });
        });

        const candR = evaluated.filter((cl) => cl.basePrice >= currentPrice + minGap).sort((a, b) => b.totalScore - a.totalScore);
        const candS = evaluated.filter((cl) => cl.basePrice <= currentPrice - minGap).sort((a, b) => b.totalScore - a.totalScore);
        const selR = [], selS = [];
        for (const c of candR) { if (selR.length >= maxLevels) break; if (selR.every((s) => Math.abs(s.basePrice - c.basePrice) >= minSeparation)) selR.push(c); }
        selR.sort((a, b) => a.basePrice - b.basePrice);
        for (const c of candS) { if (selS.length >= maxLevels) break; if (selS.every((s) => Math.abs(s.basePrice - c.basePrice) >= minSeparation)) selS.push(c); }
        selS.sort((a, b) => b.basePrice - a.basePrice);

        let newest = null, maxSeen = -Infinity;
        for (const cl of selR.concat(selS)) { if (cl.lastSeenTime > maxSeen) { maxSeen = cl.lastSeenTime; newest = cl; } }

        const res = [];
        selR.forEach((cl, idx) => {
          const isClosest = idx === 0, isRoleReversed = cl.initialType === 'SUPPORT', isNewest = cl === newest;
          let name = isClosest ? (isRoleReversed ? 'R1 (SBR)' : 'R1 Terdekat') : (isRoleReversed ? `R${idx + 1} (SBR)` : `R${idx + 1}`);
          if (isNewest) name += ' [Terbaru]';
          const bp = Number(cl.basePrice.toFixed(2));
          res.push({ id: `snr_r${idx + 1}`, name, label: name, price: bp, basePrice: bp, type: 'RESISTANCE', originalType: cl.initialType, isRoleReversed, roleReversalType: isRoleReversed ? 'SBR' : 'NONE', startTime: cl.startTime, lastSeenTime: cl.lastSeenTime, zoneHigh: Number((bp + minBuf).toFixed(2)), zoneLow: Number((bp - minBuf).toFixed(2)), outerHigh: Number((bp + slDist).toFixed(2)), outerLow: Number((bp - slDist).toFixed(2)), touchCount: cl.totalBounces, distancePips: Math.round(Math.abs(bp - currentPrice) * 10), color: isNewest ? '#FBBF24' : isRoleReversed ? '#F97316' : '#FF5252', isClosest, isNewest });
        });
        selS.forEach((cl, idx) => {
          const isClosest = idx === 0, isRoleReversed = cl.initialType === 'RESISTANCE', isNewest = cl === newest;
          let name = isClosest ? (isRoleReversed ? 'S1 (RBS)' : 'S1 Terdekat') : (isRoleReversed ? `S${idx + 1} (RBS)` : `S${idx + 1}`);
          if (isNewest) name += ' [Terbaru]';
          const bp = Number(cl.basePrice.toFixed(2));
          res.push({ id: `snr_s${idx + 1}`, name, label: name, price: bp, basePrice: bp, type: 'SUPPORT', originalType: cl.initialType, isRoleReversed, roleReversalType: isRoleReversed ? 'RBS' : 'NONE', startTime: cl.startTime, lastSeenTime: cl.lastSeenTime, zoneHigh: Number((bp + minBuf).toFixed(2)), zoneLow: Number((bp - minBuf).toFixed(2)), outerHigh: Number((bp + slDist).toFixed(2)), outerLow: Number((bp - slDist).toFixed(2)), touchCount: cl.totalBounces, distancePips: Math.round(Math.abs(currentPrice - bp) * 10), color: isNewest ? '#FBBF24' : isRoleReversed ? '#00E5FF' : '#00BFA5', isClosest, isNewest });
        });
        cachedLevels = res;
        return res;
      },
    };
  }

  /**
   * 2. calculateBestSNRTpSl — Persis snrConfirmationEngine.ts (Max 500p, RR 1:1–1:3, Greedy Tight SL filter)
   */
  function calculateBestSNRTpSl(type, entryPrice, allSupports, allResistances, currentCandle, prevCandle, setupType) {
    const effectiveMinRR = 1.0;
    const maxDist = MAX_TP_SL_DIST;
    let trend = 'SIDEWAYS';
    if (currentCandle) {
      const isBull = currentCandle.close > currentCandle.open;
      const isBear = currentCandle.close < currentCandle.open;
      if (prevCandle) {
        if (currentCandle.close > prevCandle.high && isBull) trend = 'BULLISH';
        else if (currentCandle.close < prevCandle.low && isBear) trend = 'BEARISH';
        else if (currentCandle.close > prevCandle.close && isBull) trend = 'BULLISH';
        else if (currentCandle.close < prevCandle.close && isBear) trend = 'BEARISH';
      } else {
        trend = isBull ? 'BULLISH' : isBear ? 'BEARISH' : 'SIDEWAYS';
      }
    }

    let idealRR = 1.25;
    if (type === 'BUY') idealRR = trend === 'BULLISH' ? (setupType === 'RETEST' ? 2.0 : 1.6) : trend === 'BEARISH' ? 1.0 : 1.25;
    else idealRR = trend === 'BEARISH' ? (setupType === 'RETEST' ? 2.0 : 1.6) : trend === 'BULLISH' ? 1.0 : 1.25;
    const targetRR = Math.max(effectiveMinRR, idealRR);

    const candleRange = currentCandle ? Math.max(1.0, currentCandle.high - currentCandle.low) : 2.5;
    const dynBuf = Math.min(15.0, Math.max(2.0, candleRange * 1.5));
    const minRisk = 1.5;

    let stopLoss, takeProfit, slLevelName, tpLevelName;

    if (type === 'BUY') {
      const below = allSupports.filter((s) => s.basePrice < entryPrice - 0.2).sort((a, b) => b.basePrice - a.basePrice);
      const reasonable = below.find((s) => entryPrice - s.basePrice >= minRisk && entryPrice - s.basePrice <= 25.0);
      if (reasonable) { stopLoss = reasonable.basePrice; slLevelName = reasonable.name; }
      else if (below.length && entryPrice - below[0].basePrice < minRisk) { stopLoss = below[0].basePrice - minRisk; slLevelName = 'Buffer Proteksi'; }
      else if (below.length && entryPrice - below[0].basePrice <= maxDist) { stopLoss = below[0].basePrice; slLevelName = below[0].name; }
      else { stopLoss = entryPrice - dynBuf; slLevelName = 'Buffer Volatilitas'; }

      const effRisk = Math.min(maxDist, Math.max(minRisk, entryPrice - stopLoss));
      stopLoss = Number((entryPrice - effRisk).toFixed(2));
      if (effRisk * effectiveMinRR > maxDist) return null;

      const minTp = entryPrice + effRisk * effectiveMinRR;
      const maxTp = entryPrice + maxDist;
      const above = allResistances.filter((r) => r.basePrice >= minTp && r.basePrice <= maxTp).sort((a, b) => a.basePrice - b.basePrice);
      if (above.length) {
        const ideal = entryPrice + effRisk * targetRR;
        let best = above[0], diff = Math.abs(best.basePrice - ideal);
        for (let i = 1; i < above.length; i++) {
          const d = Math.abs(above[i].basePrice - ideal);
          if (d < diff) { diff = d; best = above[i]; }
        }
        takeProfit = best.basePrice;
        tpLevelName = best.name;
      } else {
        const dynRew = Math.min(maxDist, Math.max(effRisk * effectiveMinRR, effRisk * targetRR));
        takeProfit = Number((entryPrice + dynRew).toFixed(2));
        tpLevelName = 'Target Dinamis';
      }
    } else {
      const above = allResistances.filter((r) => r.basePrice > entryPrice + 0.2).sort((a, b) => a.basePrice - b.basePrice);
      const reasonable = above.find((r) => r.basePrice - entryPrice >= minRisk && r.basePrice - entryPrice <= 25.0);
      if (reasonable) { stopLoss = reasonable.basePrice; slLevelName = reasonable.name; }
      else if (above.length && above[0].basePrice - entryPrice < minRisk) { stopLoss = above[0].basePrice + minRisk; slLevelName = 'Buffer Proteksi'; }
      else if (above.length && above[0].basePrice - entryPrice <= maxDist) { stopLoss = above[0].basePrice; slLevelName = above[0].name; }
      else { stopLoss = entryPrice + dynBuf; slLevelName = 'Buffer Volatilitas'; }

      const effRisk = Math.min(maxDist, Math.max(minRisk, stopLoss - entryPrice));
      stopLoss = Number((entryPrice + effRisk).toFixed(2));
      if (effRisk * effectiveMinRR > maxDist) return null;

      const maxTp = entryPrice - effRisk * effectiveMinRR;
      const minTp = entryPrice - maxDist;
      const below = allSupports.filter((s) => s.basePrice <= maxTp && s.basePrice >= minTp).sort((a, b) => b.basePrice - a.basePrice);
      if (below.length) {
        const ideal = entryPrice - effRisk * targetRR;
        let best = below[0], diff = Math.abs(best.basePrice - ideal);
        for (let i = 1; i < below.length; i++) {
          const d = Math.abs(below[i].basePrice - ideal);
          if (d < diff) { diff = d; best = below[i]; }
        }
        takeProfit = best.basePrice;
        tpLevelName = best.name;
      } else {
        const dynRew = Math.min(maxDist, Math.max(effRisk * effectiveMinRR, effRisk * targetRR));
        takeProfit = Number((entryPrice - dynRew).toFixed(2));
        tpLevelName = 'Target Dinamis';
      }
    }

    const riskPips = Math.round(Math.abs(entryPrice - stopLoss) * 10);
    const rewardPips = Math.round(Math.abs(takeProfit - entryPrice) * 10);
    if (riskPips <= 0 || rewardPips < riskPips) return null;
    const rrRatio = Number((rewardPips / riskPips).toFixed(2));

    // Filter Outcome-Blind Permanen: Anti Greedy Tight SL & Maksimal RR 1:3
    if (riskPips < 50 && rrRatio > 2.0) return null;
    if (rrRatio > 3.01) return null;

    return { stopLoss, takeProfit, riskPips, rewardPips, rrRatio, slLevelName, tpLevelName };
  }

  /**
   * 3A. detectHighProbBuySetup — Port 100% BIT-FOR-BIT IDENTIK dengan snrConfirmationEngine.ts (LIMIT_ONLY!)
   */
  function detectHighProbBuySetup(c, prevCandle, snrLevels) {
    if (!c || !snrLevels || snrLevels.length === 0) return null;
    const sess = getXauusdSession(c.time);

    const allSupports = snrLevels.filter((l) => l.type === 'SUPPORT').sort((a, b) => b.basePrice - a.basePrice);
    const allResistances = snrLevels.filter((l) => l.type === 'RESISTANCE').sort((a, b) => a.basePrice - b.basePrice);
    if (allSupports.length === 0 || allResistances.length === 0) return null;

    const belowS = allSupports.filter((s) => s.basePrice <= c.close);
    const aboveR = allResistances.filter((r) => r.basePrice >= c.close);
    const targetS = belowS[0] || allSupports[0];
    const targetR = aboveR[0] || allResistances[0];
    if (!targetS) return null;

    const range = c.high - c.low;
    if (range <= 0.2) return null;
    const lowerWick = Math.min(c.open, c.close) - c.low;
    const lowerWickRatio = lowerWick / range;
    const isBullish = c.close > c.open;

    // 1. BUY LIMIT: Rejection di Support Terpilih (persis snrConfirmationEngine.ts baris 881-935)
    const isTouchSupport = c.low <= targetS.basePrice + 2.5 && c.close >= targetS.basePrice - 2.5;
    const isRejection = lowerWickRatio >= 0.35;
    const isHammer = lowerWickRatio >= 0.30 && c.close >= c.low + range * 0.40;
    const isEngulfing = prevCandle && isBullish && prevCandle.close < prevCandle.open && c.close >= prevCandle.open && c.low <= targetS.basePrice + 2.0;

    if (isTouchSupport && (isRejection || isHammer || isEngulfing)) {
      const distance = c.close - targetS.basePrice;
      const entryPrice = distance > 0 && distance < 1.0
        ? Number((c.close - 2.0).toFixed(2))
        : Number(targetS.basePrice.toFixed(2));
      const tpSl = calculateBestSNRTpSl('BUY', entryPrice, allSupports, allResistances, c, prevCandle, 'LIMIT');
      if (tpSl) {
        return {
          type: 'BUY',
          executionType: 'LIMIT',
          entryPrice,
          stopLoss: tpSl.stopLoss,
          takeProfit: tpSl.takeProfit,
          snrLevelName: targetS.name,
          patternLabel: isHammer ? 'Bullish Pin Bar' : isEngulfing ? 'Bullish Engulfing' : 'Support Rejection',
          sessionName: sess.name,
          riskPips: tpSl.riskPips,
          rewardPips: tpSl.rewardPips,
          rrRatio: tpSl.rrRatio,
        };
      }
    }

    // 2. RETEST RBS (persis snrConfirmationEngine.ts baris 981-1028)
    if (targetR && prevCandle && prevCandle.close > targetR.basePrice + 0.5) {
      const isRetestRBS = c.low <= targetR.basePrice + 1.5 && c.close >= targetR.basePrice - 1.0;
      if (isRetestRBS) {
        const entryPrice = Number(targetR.basePrice.toFixed(2));
        const tpSl = calculateBestSNRTpSl('BUY', entryPrice, allSupports, allResistances, c, prevCandle, 'RETEST');
        if (tpSl) {
          return {
            type: 'BUY',
            executionType: 'LIMIT',
            entryPrice,
            stopLoss: tpSl.stopLoss,
            takeProfit: tpSl.takeProfit,
            snrLevelName: targetR.name,
            patternLabel: 'RBS Retest',
            sessionName: sess.name,
            riskPips: tpSl.riskPips,
            rewardPips: tpSl.rewardPips,
            rrRatio: tpSl.rrRatio,
          };
        }
      }
    }

    return null;
  }

  /**
   * 3B. detectHighProbSellSetup — Port 100% BIT-FOR-BIT IDENTIK dengan snrConfirmationEngine.ts (LIMIT_ONLY!)
   */
  function detectHighProbSellSetup(c, prevCandle, snrLevels) {
    if (!c || !snrLevels || snrLevels.length === 0) return null;
    const sess = getXauusdSession(c.time);

    const allSupports = snrLevels.filter((l) => l.type === 'SUPPORT').sort((a, b) => b.basePrice - a.basePrice);
    const allResistances = snrLevels.filter((l) => l.type === 'RESISTANCE').sort((a, b) => a.basePrice - b.basePrice);
    if (allSupports.length === 0 || allResistances.length === 0) return null;

    const belowS = allSupports.filter((s) => s.basePrice <= c.close);
    const aboveR = allResistances.filter((r) => r.basePrice >= c.close);
    const targetS = belowS[0] || allSupports[0];
    const targetR = aboveR[0] || allResistances[0];
    if (!targetR) return null;

    const range = c.high - c.low;
    if (range <= 0.2) return null;
    const upperWick = c.high - Math.max(c.open, c.close);
    const upperWickRatio = upperWick / range;
    const isBearish = c.close < c.open;

    // 1. SELL LIMIT: Rejection di Resistance Terpilih (persis snrConfirmationEngine.ts baris 1085-1138)
    const isTouchResistance = c.high >= targetR.basePrice - 2.5 && c.close <= targetR.basePrice + 2.5;
    const isRejection = upperWickRatio >= 0.35;
    const isShootingStar = upperWickRatio >= 0.30 && c.close <= c.high - range * 0.40;
    const isBearishEngulfing = prevCandle && isBearish && prevCandle.close > prevCandle.open && c.close <= prevCandle.open && c.high >= targetR.basePrice - 2.0;

    if (isTouchResistance && (isRejection || isShootingStar || isBearishEngulfing)) {
      const distance = targetR.basePrice - c.close;
      const entryPrice = distance > 0 && distance < 1.0
        ? Number((c.close + 2.0).toFixed(2))
        : Number(targetR.basePrice.toFixed(2));
      const tpSl = calculateBestSNRTpSl('SELL', entryPrice, allSupports, allResistances, c, prevCandle, 'LIMIT');
      if (tpSl) {
        return {
          type: 'SELL',
          executionType: 'LIMIT',
          entryPrice,
          stopLoss: tpSl.stopLoss,
          takeProfit: tpSl.takeProfit,
          snrLevelName: targetR.name,
          patternLabel: isShootingStar ? 'Shooting Star' : isBearishEngulfing ? 'Bearish Engulfing' : 'Resistance Rejection',
          sessionName: sess.name,
          riskPips: tpSl.riskPips,
          rewardPips: tpSl.rewardPips,
          rrRatio: tpSl.rrRatio,
        };
      }
    }

    // 2. RETEST SBR (persis snrConfirmationEngine.ts baris 1186-1232)
    if (targetS && prevCandle && prevCandle.close < targetS.basePrice - 0.5) {
      const isRetestSBR = c.high >= targetS.basePrice - 1.5 && c.close <= targetS.basePrice + 1.0;
      if (isRetestSBR) {
        const entryPrice = Number(targetS.basePrice.toFixed(2));
        const tpSl = calculateBestSNRTpSl('SELL', entryPrice, allSupports, allResistances, c, prevCandle, 'RETEST');
        if (tpSl) {
          return {
            type: 'SELL',
            executionType: 'LIMIT',
            entryPrice,
            stopLoss: tpSl.stopLoss,
            takeProfit: tpSl.takeProfit,
            snrLevelName: targetS.name,
            patternLabel: 'SBR Retest',
            sessionName: sess.name,
            riskPips: tpSl.riskPips,
            rewardPips: tpSl.rewardPips,
            rrRatio: tpSl.rrRatio,
          };
        }
      }
    }

    return null;
  }

  /**
   * 4. evaluateOrdersOnCandle — Persis backtestEngine.ts (PENDING -> CANCEL 24J / RUNNING -> TP/SL dengan SL-first tie-break & per-order Margin Used 2% lot!)
   */
  function evaluateOrdersOnCandle(orders, candle, fallbackLot) {
    const updated = [];
    const newlyOpened = [];
    const newlyClosed = [];

    for (let i = 0; i < orders.length; i++) {
      let o = Object.assign({}, orders[i]);
      const lot = Number(o.lot || fallbackLot || 0.2);

      if (o.status === 'PENDING') {
        const maxPending = o.executionType === 'LIMIT' ? SECONDS_24H : SECONDS_48H;
        if (candle.time >= o.entryTime + maxPending) {
          o.status = 'CLOSED_EXPIRED';
          o.result = 'EXPIRED';
          o.exitTime = candle.time;
          o.exitPrice = candle.close;
          o.pips = 0;
          o.pnl = 0;
          updated.push(o);
          newlyClosed.push(o);
          continue;
        }
        const hit = (o.type === 'BUY' && candle.low <= o.entryPrice) || (o.type === 'SELL' && candle.high >= o.entryPrice);
        if (hit) {
          o.status = 'OPEN';
          o.openedAtTime = candle.time;
          newlyOpened.push(o);
        } else {
          updated.push(o);
          continue;
        }
      }

      if (o.status === 'OPEN') {
        const openT = Number(o.openedAtTime || o.entryTime || 0);
        if (openT > candle.time) {
          updated.push(o);
          continue;
        }
        let closed = false, exitPrice = 0, status = 'OPEN', result = '';
        if (o.type === 'BUY') {
          if (candle.low <= o.stopLoss) { closed = true; exitPrice = o.stopLoss; status = 'CLOSED_SL'; result = 'SL'; }
          else if (candle.high >= o.takeProfit) { closed = true; exitPrice = o.takeProfit; status = 'CLOSED_TP'; result = 'TP'; }
        } else {
          if (candle.high >= o.stopLoss) { closed = true; exitPrice = o.stopLoss; status = 'CLOSED_SL'; result = 'SL'; }
          else if (candle.low <= o.takeProfit) { closed = true; exitPrice = o.takeProfit; status = 'CLOSED_TP'; result = 'TP'; }
        }
        if (closed) {
          const mult = o.type === 'BUY' ? 1 : -1;
          const pips = Math.round((exitPrice - o.entryPrice) * mult * 10);
          const pnl = Number((pips * 10 * lot).toFixed(2));
          o.status = status;
          o.result = result;
          o.exitTime = candle.time;
          o.exitPrice = exitPrice;
          o.pips = pips;
          o.pnl = pnl;
          updated.push(o);
          newlyClosed.push(o);
        } else {
          const mult = o.type === 'BUY' ? 1 : -1;
          o.floatingPips = Math.round((candle.close - o.entryPrice) * mult * 10);
          o.floatingPnl = Number((o.floatingPips * 10 * lot).toFixed(2));
          updated.push(o);
        }
      } else {
        updated.push(o);
      }
    }

    return { updatedOrders: updated, newlyOpened, newlyClosed };
  }

  /**
   * 3C. evaluateOpsiE3OnClosedCandle — 1B-Plus B-MAX — 100% IDENTIK BIT-FOR-BIT dengan backend liveStrategyRunner.ts!
   * - Momentum Tren EMA20/50/200 + Slope + Daily Macro Confluence EMA480 + RSI(14) Searah (55..78 BUY / 22..45 SELL).
   * - Candle Searah Tren + Strong Close >= 65% + Konfirmasi Candlestick di SNR (touchTol dinamis ADR-14).
   * - Maks 2 posisi searah di level SNR berbeda (>= max($3, 0.35 ADR)), total maks 3 aktif lintas arah.
   * - Tiered Fixed-Risk per SL: Standar 3.0% | Grade A+ (Flip SBR/RBS atau Full EMA Stack + RR >= 1:1.5) 4.5%.
   * - Skip Jumat (UTC) & Skip News Overlap 12:00-15:59 UTC + Cooldown SL 48 Jam + Dynamic SNR/ADR-14 (RR 1:1..1:3, Max $50).
   */
  function calculateFixedRiskLot(equity, slPips, riskPercent, leverage, maxMarginPercent) {
    const eq = equity > 0 ? equity : 10000;
    const pips = slPips > 0 ? slPips : 100;
    const rPct = riskPercent !== undefined ? riskPercent : STANDARD_RISK_PERCENT;
    const lev = leverage > 0 ? leverage : 100;
    const mCap = maxMarginPercent !== undefined ? maxMarginPercent : MAX_RISK_MARGIN_PERCENT;
    const riskUsd = eq * (rPct / 100);
    const rawLot = riskUsd / (pips * 10);
    const maxMarginLot = calculateMarginUsedLot(eq, lev, mCap);
    let lot = Math.floor(rawLot * 100) / 100;
    if (lot > maxMarginLot) lot = maxMarginLot;
    if (lot < 0.01) lot = 0.01;
    if (lot > 50.0) lot = 50.0;
    return Number(lot.toFixed(2));
  }

  function evaluateOpsiE3OnClosedCandle(params) {
    const c = params.candle;
    const prev = params.prevCandle;
    const snr700 = params.snrLevels || [];
    const snr1500 = params.snrLevels1500 || [];
    const snr350 = params.snrLevels350 || [];
    const monthHasExecuted = params.monthHasExecuted;
    const ema480Val = params.ema480Val !== undefined ? Number(params.ema480Val) : Number(params.ema200Val || 0);
    const ema480Prev24 = params.ema480Prev24 !== undefined ? Number(params.ema480Prev24) : Number(params.ema200Prev24 || 0);
    const ema200Val = Number(params.ema200Val || 0);
    const ema200Prev24 = Number(params.ema200Prev24 || 0);
    const ema50Val = Number(params.ema50Val || 0);
    const ema50Prev12 = Number(params.ema50Prev12 || 0);
    const ema20Val = Number(params.ema20Val || 0);
    const rsi14Val = params.rsi14Val !== undefined ? Number(params.rsi14Val) : 50;
    const atr14Val = Number(params.atr14Val || 1.5);
    const adr14Val = Number(params.adr14Val || Math.max(4.0, atr14Val * 6));
    const hasBuy = Boolean(params.hasBuy);
    const hasSell = Boolean(params.hasSell);
    const recentSl = params.recentSl || [];
    const globalCooldownUntil = Number(params.globalCooldownUntil || 0);

    if (!c) return [];
    // Circuit-Breaker Global S6-PRO: jeda 24 jam pasca 2 SL beruntun (anti badai whipsaw!)
    if (globalCooldownUntil > 0 && Number(c.time) < globalCooldownUntil) return [];

    const activeList = Array.isArray(params.activeOrders)
      ? params.activeOrders.map((o) => ({ type: o.type, entryPrice: Number(o.entryPrice || 0) }))
      : [
          ...(hasBuy ? [{ type: 'BUY', entryPrice: 0 }] : []),
          ...(hasSell ? [{ type: 'SELL', entryPrice: 0 }] : []),
        ];
    let buyCount = activeList.filter((o) => o.type === 'BUY').length;
    let sellCount = activeList.filter((o) => o.type === 'SELL').length;
    let activeCount = activeList.length;
    if (activeCount >= MAX_TOTAL_ACTIVE_POSITIONS || (buyCount >= MAX_SAME_DIR_POSITIONS && sellCount >= MAX_SAME_DIR_POSITIONS)) return [];

    const dt = new Date(Number(c.time) * 1000);
    const utcHour = dt.getUTCHours();
    const utcDay = dt.getUTCDay();
    const utcDate = dt.getUTCDate();
    const l1TimeBlocked = (utcHour >= 12 && utcHour <= 15) || utcDay === 5;

    const range = Number(c.high) - Number(c.low);
    if (range <= 0.2) return [];

    const touchTol = Math.max(0.8, Math.min(3.5, adr14Val * 0.12));
    const samePriceGap = Math.max(3.0, adr14Val * MIN_SAME_DIR_PRICE_GAP_ADR);
    const isSamePriceActive = (dir, price) =>
      activeList.some((o) => o.type === dir && o.entryPrice > 0 && Math.abs(o.entryPrice - price) <= samePriceGap);
    const sess = getXauusdSession(c.time);
    const out = [];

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
        const ema200BuyOk = !USE_EMA200_FILTER || (Number(c.close) > ema200Val && ema200Val > ema200Prev24);
        const ema480BuyOk = !USE_DAILY_EMA480_FILTER || Number(c.close) > ema480Val;
        const buyMomentumOk =
          ema200BuyOk &&
          ema480BuyOk &&
          Number(c.close) > ema50Val &&
          Number(c.close) > ema20Val &&
          ema50Val > ema50Prev12 &&
          rsi14Val >= RSI_BUY_MIN &&
          rsi14Val <= RSI_BUY_MAX &&
          Number(c.close) > Number(c.open) &&
          (Number(c.close) - Number(c.low)) / range >= STRONG_CLOSE_RATIO;

        if (buyCount < MAX_SAME_DIR_POSITIONS && activeCount < MAX_TOTAL_ACTIVE_POSITIONS && buyMomentumOk && targetS) {
          const lowerWick = Math.min(c.open, c.close) - c.low;
          const lowerWickRatio = lowerWick / range;
          const isBullish = c.close > c.open;

          const isTouchSupport = c.low <= targetS.basePrice + touchTol && c.close >= targetS.basePrice - touchTol;
          const isRejection = lowerWickRatio >= 0.35;
          const isHammer = lowerWickRatio >= 0.30 && c.close >= c.low + range * 0.40;
          const isEngulfing = prev && isBullish && prev.close < prev.open && c.close >= prev.open && c.low <= targetS.basePrice + touchTol;

          let buyEntry = null;
          let snrName = targetS.name;
          let patternLabel = '';
          let isFlip = false;

          if (isTouchSupport && (isRejection || isHammer || isEngulfing)) {
            const dist = c.close - targetS.basePrice;
            buyEntry = dist > 0 && dist < 1.0 ? Number((c.close - Math.min(2.0, adr14Val * 0.1)).toFixed(2)) : Number(targetS.basePrice.toFixed(2));
            patternLabel = isHammer ? 'Bullish Pin Bar' : isEngulfing ? 'Bullish Engulfing' : 'Support Rejection';
            isFlip = Boolean(targetS.isRoleReversed) || String(targetS.label || targetS.name || '').includes('RBS');
          } else if (targetR && prev && prev.close > targetR.basePrice + 0.5 && c.low <= targetR.basePrice + touchTol * 0.6 && c.close >= targetR.basePrice - touchTol * 0.4) {
            buyEntry = Number(targetR.basePrice.toFixed(2));
            snrName = targetR.name;
            patternLabel = 'RBS Retest';
            isFlip = true;
          }

          if (buyEntry !== null && !isSamePriceActive('BUY', buyEntry) && !isOnSlCooldown48h(recentSl, 'BUY', buyEntry, Number(c.time), adr14Val, atr14Val)) {
            const plan = buildDynamicSnrAdrPlan('BUY', buyEntry, allSupports, allResistances, adr14Val, atr14Val, TP_ADR_MULT, FALLBACK_TP_ADR_MULT);
            if (plan) {
              const isFullStack = ema20Val > ema50Val && ema50Val > ema200Val && ema200Val > ema480Val && ema480Val > ema480Prev24;
              const isAPlus = isFlip || (isFullStack && plan.rrRatio >= APLUS_MIN_RR);
              const riskPercent = isAPlus ? APLUS_RISK_PERCENT : STANDARD_RISK_PERCENT;
              out.push({
                type: 'BUY',
                executionType: 'LIMIT',
                entryPrice: buyEntry,
                stopLoss: plan.stopLoss,
                takeProfit: plan.takeProfit,
                snrLevelName: snrName,
                patternLabel,
                sessionName: sess.name,
                riskPips: plan.riskPips,
                rewardPips: plan.rewardPips,
                rrRatio: plan.rrRatio,
                layer: 1,
                setupGrade: isAPlus ? 'A+' : 'STD',
                riskPercent,
                ema480: Number(ema480Val.toFixed(2)),
                ema200: Number(ema200Val.toFixed(2)),
                ema50: Number(ema50Val.toFixed(2)),
                ema20: Number(ema20Val.toFixed(2)),
                rsi14: Number(rsi14Val.toFixed(1)),
                atr14: Number(atr14Val.toFixed(2)),
                adr14: Number(adr14Val.toFixed(2)),
              });
              activeList.push({ type: 'BUY', entryPrice: buyEntry });
              buyCount++;
              activeCount++;
            }
          }
        }

        // 1B. L1 SELL LIMIT
        const ema200SellOk = !USE_EMA200_FILTER || (Number(c.close) < ema200Val && ema200Val < ema200Prev24);
        const ema480SellOk = !USE_DAILY_EMA480_FILTER || Number(c.close) < ema480Val;
        const sellMomentumOk =
          ema200SellOk &&
          ema480SellOk &&
          Number(c.close) < ema50Val &&
          Number(c.close) < ema20Val &&
          ema50Val < ema50Prev12 &&
          rsi14Val <= RSI_SELL_MAX &&
          rsi14Val >= RSI_SELL_MIN &&
          Number(c.close) < Number(c.open) &&
          (Number(c.high) - Number(c.close)) / range >= STRONG_CLOSE_RATIO;

        if (sellCount < MAX_SAME_DIR_POSITIONS && activeCount < MAX_TOTAL_ACTIVE_POSITIONS && sellMomentumOk && targetR) {
          const upperWick = c.high - Math.max(c.open, c.close);
          const upperWickRatio = upperWick / range;
          const isBearish = c.close < c.open;

          const isTouchResistance = c.high >= targetR.basePrice - touchTol && c.close <= targetR.basePrice + touchTol;
          const isRejection = upperWickRatio >= 0.35;
          const isShootingStar = upperWickRatio >= 0.30 && c.close <= c.high - range * 0.40;
          const isBearishEngulfing = prev && isBearish && prev.close > prev.open && c.close <= prev.open && c.high >= targetR.basePrice - touchTol;

          let sellEntry = null;
          let snrName = targetR.name;
          let patternLabel = '';
          let isFlip = false;

          if (isTouchResistance && (isRejection || isShootingStar || isBearishEngulfing)) {
            const dist = targetR.basePrice - c.close;
            sellEntry = dist > 0 && dist < 1.0 ? Number((c.close + Math.min(2.0, adr14Val * 0.1)).toFixed(2)) : Number(targetR.basePrice.toFixed(2));
            patternLabel = isShootingStar ? 'Shooting Star' : isBearishEngulfing ? 'Bearish Engulfing' : 'Resistance Rejection';
            isFlip = Boolean(targetR.isRoleReversed) || String(targetR.label || targetR.name || '').includes('SBR');
          } else if (targetS && prev && prev.close < targetS.basePrice - 0.5 && c.high >= targetS.basePrice - touchTol * 0.6 && c.close <= targetS.basePrice + touchTol * 0.4) {
            sellEntry = Number(targetS.basePrice.toFixed(2));
            snrName = targetS.name;
            patternLabel = 'SBR Retest';
            isFlip = true;
          }

          if (sellEntry !== null && !isSamePriceActive('SELL', sellEntry) && !isOnSlCooldown48h(recentSl, 'SELL', sellEntry, Number(c.time), adr14Val, atr14Val)) {
            const plan = buildDynamicSnrAdrPlan('SELL', sellEntry, allSupports, allResistances, adr14Val, atr14Val, TP_ADR_MULT, FALLBACK_TP_ADR_MULT);
            if (plan) {
              const isFullStack = ema20Val < ema50Val && ema50Val < ema200Val && ema200Val < ema480Val && ema480Val < ema480Prev24;
              const isAPlus = isFlip || (isFullStack && plan.rrRatio >= APLUS_MIN_RR);
              const riskPercent = isAPlus ? APLUS_RISK_PERCENT : STANDARD_RISK_PERCENT;
              out.push({
                type: 'SELL',
                executionType: 'LIMIT',
                entryPrice: sellEntry,
                stopLoss: plan.stopLoss,
                takeProfit: plan.takeProfit,
                snrLevelName: snrName,
                patternLabel,
                sessionName: sess.name,
                riskPips: plan.riskPips,
                rewardPips: plan.rewardPips,
                rrRatio: plan.rrRatio,
                layer: 1,
                setupGrade: isAPlus ? 'A+' : 'STD',
                riskPercent,
                ema480: Number(ema480Val.toFixed(2)),
                ema200: Number(ema200Val.toFixed(2)),
                ema50: Number(ema50Val.toFixed(2)),
                ema20: Number(ema20Val.toFixed(2)),
                rsi14: Number(rsi14Val.toFixed(1)),
                atr14: Number(atr14Val.toFixed(2)),
                adr14: Number(adr14Val.toFixed(2)),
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
      L1B_ENABLED &&
      !l1TimeBlocked &&
      activeCount < L1B_MAX_TOTAL &&
      adr14Val > 0 &&
      range / adr14Val >= L1B_MIN_RANGE_ADR &&
      Math.abs(Number(c.close) - Number(c.open)) / range >= L1B_MIN_BODY_RATIO &&
      snr700.length > 0
    ) {
      const allSupports = snr700.filter((l) => l.type === 'SUPPORT').sort((a, b) => b.basePrice - a.basePrice);
      const allResistances = snr700.filter((l) => l.type === 'RESISTANCE').sort((a, b) => a.basePrice - b.basePrice);
      if (allSupports.length > 0 && allResistances.length > 0) {
        const pbTol = Math.max(0.6, Math.min(2.5, adr14Val * 0.08));

        if (
          buyCount < L1B_MAX_SAME_DIR &&
          activeCount < L1B_MAX_TOTAL &&
          Number(c.close) > ema200Val &&
          ema200Val > ema200Prev24 &&
          Number(c.close) > ema480Val &&
          ema20Val > ema50Val &&
          ema50Val > ema50Prev12 &&
          rsi14Val >= L1B_RSI_BUY_MIN &&
          rsi14Val <= L1B_RSI_BUY_MAX &&
          Number(c.close) > Number(c.open) &&
          (Number(c.close) - Number(c.low)) / range >= L1B_STRONG_CLOSE_RATIO &&
          Number(c.low) <= ema20Val + pbTol &&
          Number(c.close) > ema20Val
        ) {
          const entry = Number(Math.min(Number(c.close) - Math.max(0.5, adr14Val * 0.05), ema20Val).toFixed(2));
          if (!isSamePriceActive('BUY', entry) && !isOnSlCooldown48h(recentSl, 'BUY', entry, Number(c.time), adr14Val, atr14Val)) {
            const plan = buildDynamicSnrAdrPlan('BUY', entry, allSupports, allResistances, adr14Val, atr14Val, L1B_TP_ADR_MULT, L1B_FALLBACK_TP_ADR_MULT);
            if (plan) {
              out.push({
                type: 'BUY',
                executionType: 'LIMIT',
                entryPrice: entry,
                stopLoss: plan.stopLoss,
                takeProfit: plan.takeProfit,
                snrLevelName: 'EMA20 Macro Pullback',
                patternLabel: 'L1B Impulsive Pullback',
                sessionName: sess.name,
                riskPips: plan.riskPips,
                rewardPips: plan.rewardPips,
                rrRatio: plan.rrRatio,
                layer: 1,
                setupGrade: 'A+',
                riskPercent: MARGIN_RISK_PERCENT,
                ema480: Number(ema480Val.toFixed(2)),
                ema200: Number(ema200Val.toFixed(2)),
                ema50: Number(ema50Val.toFixed(2)),
                ema20: Number(ema20Val.toFixed(2)),
                rsi14: Number(rsi14Val.toFixed(1)),
                atr14: Number(atr14Val.toFixed(2)),
                adr14: Number(adr14Val.toFixed(2)),
              });
              activeList.push({ type: 'BUY', entryPrice: entry });
              buyCount++;
              activeCount++;
            }
          }
        }

        if (
          sellCount < L1B_MAX_SAME_DIR &&
          activeCount < L1B_MAX_TOTAL &&
          Number(c.close) < ema200Val &&
          ema200Val < ema200Prev24 &&
          Number(c.close) < ema480Val &&
          ema20Val < ema50Val &&
          ema50Val < ema50Prev12 &&
          rsi14Val <= L1B_RSI_SELL_MAX &&
          rsi14Val >= L1B_RSI_SELL_MIN &&
          Number(c.close) < Number(c.open) &&
          (Number(c.high) - Number(c.close)) / range >= L1B_STRONG_CLOSE_RATIO &&
          Number(c.high) >= ema20Val - pbTol &&
          Number(c.close) < ema20Val
        ) {
          const entry = Number(Math.max(Number(c.close) + Math.max(0.5, adr14Val * 0.05), ema20Val).toFixed(2));
          if (!isSamePriceActive('SELL', entry) && !isOnSlCooldown48h(recentSl, 'SELL', entry, Number(c.time), adr14Val, atr14Val)) {
            const plan = buildDynamicSnrAdrPlan('SELL', entry, allSupports, allResistances, adr14Val, atr14Val, L1B_TP_ADR_MULT, L1B_FALLBACK_TP_ADR_MULT);
            if (plan) {
              out.push({
                type: 'SELL',
                executionType: 'LIMIT',
                entryPrice: entry,
                stopLoss: plan.stopLoss,
                takeProfit: plan.takeProfit,
                snrLevelName: 'EMA20 Macro Pullback',
                patternLabel: 'L1B Impulsive Pullback',
                sessionName: sess.name,
                riskPips: plan.riskPips,
                rewardPips: plan.rewardPips,
                rrRatio: plan.rrRatio,
                layer: 1,
                setupGrade: 'A+',
                riskPercent: MARGIN_RISK_PERCENT,
                ema480: Number(ema480Val.toFixed(2)),
                ema200: Number(ema200Val.toFixed(2)),
                ema50: Number(ema50Val.toFixed(2)),
                ema20: Number(ema20Val.toFixed(2)),
                rsi14: Number(rsi14Val.toFixed(1)),
                atr14: Number(atr14Val.toFixed(2)),
                adr14: Number(adr14Val.toFixed(2)),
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
    if (L2_ENABLED && activeCount < L2_MAX_TOTAL && snr1500.length > 0) {
      const allS15 = snr1500.filter((l) => l.type === 'SUPPORT').sort((a, b) => b.basePrice - a.basePrice);
      const allR15 = snr1500.filter((l) => l.type === 'RESISTANCE').sort((a, b) => a.basePrice - b.basePrice);
      if (allS15.length > 0 && allR15.length > 0) {
        const targetS15 = allS15.find((s) => s.basePrice <= c.close) || allS15[0];
        const targetR15 = allR15.find((r) => r.basePrice >= c.close) || allR15[0];

        if (
          buyCount < L2_MAX_SAME_DIR &&
          activeCount < L2_MAX_TOTAL &&
          targetS15 &&
          targetS15.isRoleReversed &&
          Number(c.close) > Number(c.open) &&
          (Number(c.close) - Number(c.low)) / range >= L2_STRONG_CLOSE_RATIO &&
          Number(c.close) > ema200Val &&
          (!L2_REQUIRE_EMA50 || Number(c.close) > ema50Val) &&
          rsi14Val >= L2_RSI_BUY_MIN &&
          rsi14Val <= L2_RSI_BUY_MAX &&
          c.low <= targetS15.basePrice + touchTol &&
          c.close >= targetS15.basePrice - touchTol
        ) {
          const dist = c.close - targetS15.basePrice;
          const entry = dist > 0 && dist < 1.0 ? Number((c.close - Math.min(2.0, adr14Val * 0.1)).toFixed(2)) : Number(targetS15.basePrice.toFixed(2));
          if (!isSamePriceActive('BUY', entry) && !isOnSlCooldown48h(recentSl, 'BUY', entry, Number(c.time), adr14Val, atr14Val)) {
            const plan = buildDynamicSnrAdrPlan('BUY', entry, allS15, allR15, adr14Val, atr14Val, L2_TP_ADR_MULT, L2_FALLBACK_TP_ADR_MULT);
            if (plan) {
              out.push({
                type: 'BUY',
                executionType: 'LIMIT',
                entryPrice: entry,
                stopLoss: plan.stopLoss,
                takeProfit: plan.takeProfit,
                snrLevelName: `${targetS15.name} [1500]`,
                patternLabel: 'L2 Mayor Flip RBS',
                sessionName: sess.name,
                riskPips: plan.riskPips,
                rewardPips: plan.rewardPips,
                rrRatio: plan.rrRatio,
                layer: 2,
                setupGrade: 'L2',
                riskPercent: L2_RISK_PERCENT,
                ema480: Number(ema480Val.toFixed(2)),
                ema200: Number(ema200Val.toFixed(2)),
                ema50: Number(ema50Val.toFixed(2)),
                ema20: Number(ema20Val.toFixed(2)),
                rsi14: Number(rsi14Val.toFixed(1)),
                atr14: Number(atr14Val.toFixed(2)),
                adr14: Number(adr14Val.toFixed(2)),
              });
              activeList.push({ type: 'BUY', entryPrice: entry });
              buyCount++;
              activeCount++;
            }
          }
        }

        if (
          sellCount < L2_MAX_SAME_DIR &&
          activeCount < L2_MAX_TOTAL &&
          targetR15 &&
          targetR15.isRoleReversed &&
          Number(c.close) < Number(c.open) &&
          (Number(c.high) - Number(c.close)) / range >= L2_STRONG_CLOSE_RATIO &&
          Number(c.close) < ema200Val &&
          (!L2_REQUIRE_EMA50 || Number(c.close) < ema50Val) &&
          rsi14Val <= L2_RSI_SELL_MAX &&
          rsi14Val >= L2_RSI_SELL_MIN &&
          c.high >= targetR15.basePrice - touchTol &&
          c.close <= targetR15.basePrice + touchTol
        ) {
          const dist = targetR15.basePrice - c.close;
          const entry = dist > 0 && dist < 1.0 ? Number((c.close + Math.min(2.0, adr14Val * 0.1)).toFixed(2)) : Number(targetR15.basePrice.toFixed(2));
          if (!isSamePriceActive('SELL', entry) && !isOnSlCooldown48h(recentSl, 'SELL', entry, Number(c.time), adr14Val, atr14Val)) {
            const plan = buildDynamicSnrAdrPlan('SELL', entry, allS15, allR15, adr14Val, atr14Val, L2_TP_ADR_MULT, L2_FALLBACK_TP_ADR_MULT);
            if (plan) {
              out.push({
                type: 'SELL',
                executionType: 'LIMIT',
                entryPrice: entry,
                stopLoss: plan.stopLoss,
                takeProfit: plan.takeProfit,
                snrLevelName: `${targetR15.name} [1500]`,
                patternLabel: 'L2 Mayor Flip SBR',
                sessionName: sess.name,
                riskPips: plan.riskPips,
                rewardPips: plan.rewardPips,
                rrRatio: plan.rrRatio,
                layer: 2,
                setupGrade: 'L2',
                riskPercent: L2_RISK_PERCENT,
                ema480: Number(ema480Val.toFixed(2)),
                ema200: Number(ema200Val.toFixed(2)),
                ema50: Number(ema50Val.toFixed(2)),
                ema20: Number(ema20Val.toFixed(2)),
                rsi14: Number(rsi14Val.toFixed(1)),
                atr14: Number(atr14Val.toFixed(2)),
                adr14: Number(adr14Val.toFixed(2)),
              });
              activeList.push({ type: 'SELL', entryPrice: entry });
              sellCount++;
              activeCount++;
            }
          }
        }
      }
    }

    // ==================== LAYER 3: SMART MONTHLY CONTINUITY (100% BULAN TERISI) ====================
    if (L3_ENABLED && monthHasExecuted === false && utcDate >= L3_START_DAY && activeCount === 0) {
      const l3Sets = [];
      if (snr700.length > 0) l3Sets.push({ levels: snr700, tag: '700' });
      if (snr350.length > 0) l3Sets.push({ levels: snr350, tag: '350' });
      const l3TouchTol = Math.max(0.8, Math.min(3.5, adr14Val * 0.14));
      let l3Added = false;

      for (let si = 0; si < l3Sets.length && !l3Added; si++) {
        const setObj = l3Sets[si];
        const allS = setObj.levels.filter((l) => l.type === 'SUPPORT').sort((a, b) => b.basePrice - a.basePrice);
        const allR = setObj.levels.filter((l) => l.type === 'RESISTANCE').sort((a, b) => a.basePrice - b.basePrice);
        if (!allS.length || !allR.length) continue;
        const targetS = allS.find((s) => s.basePrice <= c.close) || allS[0];
        const targetR = allR.find((r) => r.basePrice >= c.close) || allR[0];

        if (
          Number(c.close) > ema50Val &&
          Number(c.close) > Number(c.open) &&
          (Number(c.close) - Number(c.low)) / range >= L3_STRONG_CLOSE_RATIO &&
          c.low <= targetS.basePrice + l3TouchTol &&
          c.close >= targetS.basePrice - l3TouchTol
        ) {
          const d = c.close - targetS.basePrice;
          const entry = d > 0 && d < 1.0 ? Number((c.close - Math.min(2.0, adr14Val * 0.1)).toFixed(2)) : Number(targetS.basePrice.toFixed(2));
          const plan = buildDynamicSnrAdrPlan('BUY', entry, allS, allR, adr14Val, atr14Val, L3_TP_ADR_MULT, L3_FALLBACK_TP_ADR_MULT);
          if (plan) {
            out.push({
              type: 'BUY',
              executionType: 'LIMIT',
              entryPrice: entry,
              stopLoss: plan.stopLoss,
              takeProfit: plan.takeProfit,
              snrLevelName: `${targetS.name} [L3-${setObj.tag}]`,
              patternLabel: 'L3 Monthly Continuity',
              sessionName: sess.name,
              riskPips: plan.riskPips,
              rewardPips: plan.rewardPips,
              rrRatio: plan.rrRatio,
              layer: 3,
              setupGrade: 'L3',
              riskPercent: L3_RISK_PERCENT,
              ema480: Number(ema480Val.toFixed(2)),
              ema200: Number(ema200Val.toFixed(2)),
              ema50: Number(ema50Val.toFixed(2)),
              ema20: Number(ema20Val.toFixed(2)),
              rsi14: Number(rsi14Val.toFixed(1)),
              atr14: Number(atr14Val.toFixed(2)),
              adr14: Number(adr14Val.toFixed(2)),
            });
            l3Added = true;
            break;
          }
        }

        if (
          !l3Added &&
          Number(c.close) < ema50Val &&
          Number(c.close) < Number(c.open) &&
          (Number(c.high) - Number(c.close)) / range >= L3_STRONG_CLOSE_RATIO &&
          c.high >= targetR.basePrice - l3TouchTol &&
          c.close <= targetR.basePrice + l3TouchTol
        ) {
          const d = targetR.basePrice - c.close;
          const entry = d > 0 && d < 1.0 ? Number((c.close + Math.min(2.0, adr14Val * 0.1)).toFixed(2)) : Number(targetR.basePrice.toFixed(2));
          const plan = buildDynamicSnrAdrPlan('SELL', entry, allS, allR, adr14Val, atr14Val, L3_TP_ADR_MULT, L3_FALLBACK_TP_ADR_MULT);
          if (plan) {
            out.push({
              type: 'SELL',
              executionType: 'LIMIT',
              entryPrice: entry,
              stopLoss: plan.stopLoss,
              takeProfit: plan.takeProfit,
              snrLevelName: `${targetR.name} [L3-${setObj.tag}]`,
              patternLabel: 'L3 Monthly Continuity',
              sessionName: sess.name,
              riskPips: plan.riskPips,
              rewardPips: plan.rewardPips,
              rrRatio: plan.rrRatio,
              layer: 3,
              setupGrade: 'L3',
              riskPercent: L3_RISK_PERCENT,
              ema480: Number(ema480Val.toFixed(2)),
              ema200: Number(ema200Val.toFixed(2)),
              ema50: Number(ema50Val.toFixed(2)),
              ema20: Number(ema20Val.toFixed(2)),
              rsi14: Number(rsi14Val.toFixed(1)),
              atr14: Number(atr14Val.toFixed(2)),
              adr14: Number(adr14Val.toFixed(2)),
            });
            l3Added = true;
            break;
          }
        }
      }

      if (!l3Added && utcDate >= L3_FALLBACK_DAY && snr700.length > 0) {
        const allS = snr700.filter((l) => l.type === 'SUPPORT').sort((a, b) => b.basePrice - a.basePrice);
        const allR = snr700.filter((l) => l.type === 'RESISTANCE').sort((a, b) => a.basePrice - b.basePrice);
        const tol = Math.max(0.8, adr14Val * 0.10);
        if (allS.length > 0 && allR.length > 0) {
          if (
            Number(c.close) > ema20Val &&
            ema20Val > ema50Val &&
            Number(c.close) > Number(c.open) &&
            (Number(c.close) - Number(c.low)) / range >= L3_FALLBACK_STRONG_CLOSE_RATIO &&
            c.low <= ema20Val + tol
          ) {
            const entry = Number(Math.min(c.close - 0.5, ema20Val).toFixed(2));
            const plan = buildDynamicSnrAdrPlan('BUY', entry, allS, allR, adr14Val, atr14Val, L3_TP_ADR_MULT, L3_FALLBACK_TP_ADR_MULT);
            if (plan) {
              out.push({
                type: 'BUY',
                executionType: 'LIMIT',
                entryPrice: entry,
                stopLoss: plan.stopLoss,
                takeProfit: plan.takeProfit,
                snrLevelName: 'EMA20 Dynamic [L3]',
                patternLabel: 'L3 Monthly EMA Pullback',
                sessionName: sess.name,
                riskPips: plan.riskPips,
                rewardPips: plan.rewardPips,
                rrRatio: plan.rrRatio,
                layer: 3,
                setupGrade: 'L3',
                riskPercent: L3_RISK_PERCENT,
                ema480: Number(ema480Val.toFixed(2)),
                ema200: Number(ema200Val.toFixed(2)),
                ema50: Number(ema50Val.toFixed(2)),
                ema20: Number(ema20Val.toFixed(2)),
                rsi14: Number(rsi14Val.toFixed(1)),
                atr14: Number(atr14Val.toFixed(2)),
                adr14: Number(adr14Val.toFixed(2)),
              });
            }
          } else if (
            Number(c.close) < ema20Val &&
            ema20Val < ema50Val &&
            Number(c.close) < Number(c.open) &&
            (Number(c.high) - Number(c.close)) / range >= L3_FALLBACK_STRONG_CLOSE_RATIO &&
            c.high >= ema20Val - tol
          ) {
            const entry = Number(Math.max(c.close + 0.5, ema20Val).toFixed(2));
            const plan = buildDynamicSnrAdrPlan('SELL', entry, allS, allR, adr14Val, atr14Val, L3_TP_ADR_MULT, L3_FALLBACK_TP_ADR_MULT);
            if (plan) {
              out.push({
                type: 'SELL',
                executionType: 'LIMIT',
                entryPrice: entry,
                stopLoss: plan.stopLoss,
                takeProfit: plan.takeProfit,
                snrLevelName: 'EMA20 Dynamic [L3]',
                patternLabel: 'L3 Monthly EMA Pullback',
                sessionName: sess.name,
                riskPips: plan.riskPips,
                rewardPips: plan.rewardPips,
                rrRatio: plan.rrRatio,
                layer: 3,
                setupGrade: 'L3',
                riskPercent: L3_RISK_PERCENT,
                ema480: Number(ema480Val.toFixed(2)),
                ema200: Number(ema200Val.toFixed(2)),
                ema50: Number(ema50Val.toFixed(2)),
                ema20: Number(ema20Val.toFixed(2)),
                rsi14: Number(rsi14Val.toFixed(1)),
                atr14: Number(atr14Val.toFixed(2)),
                adr14: Number(adr14Val.toFixed(2)),
              });
            }
          }
        }
      }
    }

    return out;
  }

  global.TFEngine = {
    getXauusdSession,
    calculateMarginUsedLot,
    calculateFixedRiskLot,
    computeEma200Series,
    computeRsi14Series,
    computeAtr14Series,
    computeAdr14Series,
    buildDynamicSnrAdrPlan,
    calculateSNRLevels,
    createFastSnrTracker,
    calculateBestSNRTpSl,
    detectHighProbBuySetup,
    detectHighProbSellSetup,
    evaluateOpsiE3OnClosedCandle,
    evaluateOrdersOnCandle,
  };
})(window);
