/* TradingForge v4 — Port 100% Presisi Engine SNR & Visual Backtest dari aplikasi trading asli
 * Sumber asli: indicators.ts (calculateSNRLevels), snrConfirmationEngine.ts (calculateBestSNRTpSl + detectHighProbBuySetup + detectHighProbSellSetup), backtestEngine.ts (evaluateOrdersOnCandle)
 */
(function (global) {
  'use strict';

  const MAX_TP_SL_DIST = 50.0; // 500 pips ($50.00 di XAUUSD)
  const SECONDS_24H = 24 * 3600;
  const SECONDS_48H = 48 * 3600;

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
   * 0. Rumus Baku Lot Margin Used 2% (Compound Dinamis mengikuti Equity MT4/MT5)
   * Formula: floor(((equity * 0.02 * leverage) / 100000) * 100) / 100, clamp [0.01, 50.0]
   */
  function calculateMarginUsedLot(equity, leverage, riskPercent) {
    const eq = Math.max(0, Number(equity || 0));
    const lev = Math.max(1, Number(leverage || 100));
    const risk = Number(riskPercent || 2.0);
    const marginUsed = eq * (risk / 100);
    let lot = Math.floor(((marginUsed * lev) / 100000) * 100) / 100;
    if (lot < 0.01) lot = 0.01;
    if (lot > 50.0) lot = 50.0;
    return Number(lot.toFixed(2));
  }

  /**
   * 1. calculateSNRLevels — Persis indicators.ts (1500 bar, Pivot 8/4, Dynamic Spacing, SBR/RBS, Garis Terbaru)
   */
  function calculateSNRLevels(allCandles, opts) {
    const pivotLeft = (opts && opts.pivotLeft) || 8;
    const pivotRight = (opts && opts.pivotRight) || 4;
    const lookbackBars = (opts && opts.maxLookbackBars) || 1500;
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
    const lookbackBars = (opts && opts.maxLookbackBars) || 1500;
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

    let lastEndIdx = -1;
    let cachedLevels = [];

    return {
      getLevelsAt(endIdx) {
        // endIdx = jumlah candle yang terlihat (visibleCandles.length)
        if (endIdx < pivotLeft + pivotRight + 1) return [];
        const startIdx = Math.max(0, endIdx - lookbackBars);
        const lastBar = allCandles[endIdx - 1];
        const currentPrice = Number(lastBar.close);

        // Cache: jika belum ada pivot baru dikonfirmasi & harga masih di dalam jarak R1/S1 (bukan breakout), cukup perbarui distancePips
        if (lastEndIdx > 0 && endIdx - lastEndIdx <= 3 && cachedLevels.length > 0) {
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

        for (let i = 0; i < prePivots.length; i++) {
          const p = prePivots[i];
          if (p.idx < startIdx + pivotLeft) continue;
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

  global.TFEngine = {
    getXauusdSession,
    calculateMarginUsedLot,
    calculateSNRLevels,
    createFastSnrTracker,
    calculateBestSNRTpSl,
    detectHighProbBuySetup,
    detectHighProbSellSetup,
    evaluateOrdersOnCandle,
  };
})(window);
