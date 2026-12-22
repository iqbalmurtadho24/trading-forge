/**
 * Settingan Baku Paten TradingForge (ForgeSNR Matrix Protocol™)
 * Diambil presisi dari https://trading-forge.srv1125423.hstgr.cloud/ & D:\laragon\www\trading
 * TERKUNCI PERMANEN (Object.freeze) — dilarang diubah oleh antarmuka pengguna.
 */
export const PATEN_RULES = Object.freeze({
  methodName: 'ForgeSNR Matrix Protocol™',
  symbol: 'XAUUSD',
  timeframe: '1h',
  timeframeLabel: 'H1',
  lookbackBars: 700,             // Lookback SNR 700 bar H1 (~1,5 bulan • 1B-Plus B-MAX)
  snrDistance: 0,
  pendingOrderMode: 'LIMIT_ONLY' as const,
  autoDualOrder: true,
  maxSameDirPositions: 2,        // Maks 2 posisi searah di level SNR berbeda (jarak >= max($3, 0.35 ADR))
  maxTotalActivePositions: 3,    // Maks 3 posisi aktif total lintas arah
  minSameDirPriceGapAdr: 0.35,   // Jarak minimal antar posisi searah agar tidak duplikat di harga sama
  snrReference: 'BOTH' as const, // Kombinasi Ekor & Body (Baku Traders Family)
  maxLevelsPerSide: 20,          // Semua Level
  minTouchCount: 1,              // Min. 1x (Semua)
  showSNRLevels: true,
  showSNRBufferZone: false,      // Garis Tunggal Bersih (Baku)
  innerBufferPips: 10,
  outerBufferPips: 25,
  useEma200Filter: true,         // AKTIF (1B-Plus B-MAX): Close searah EMA200 + Slope EMA200 24H
  useDailyEma480Filter: true,    // AKTIF (1B-Plus B-MAX): Daily Macro Confluence EMA480 H1 (= Daily EMA20)
  emaDailyPeriod: 480,           // Periode EMA480 H1 (konfluensi tren makro H4/D1)
  ema480SlopeLookback: 24,       // Slope EMA480 24H untuk identifikasi Grade A+ Full EMA Stack
  emaTrendPeriod: 200,           // Periode EMA200 tren utama
  emaMidPeriod: 50,              // Filter Momentum Menengah EMA50 (F6-B)
  emaFastPeriod: 20,             // Filter Momentum Cepat EMA20 (F6-B)
  ema200SlopeLookback: 24,       // Slope EMA200 24 bar H1 (1 hari) searah tren
  ema50SlopeLookback: 12,        // Slope EMA50 12 bar H1 searah tren
  rsiPeriod: 14,                 // RSI(14) Wilder Momentum (BUY 55..78, SELL 22..45)
  rsiBuyMin: 55,
  rsiBuyMax: 78,
  rsiSellMin: 22,
  rsiSellMax: 45,
  strongCloseRatio: 0.65,        // Strong Close >= 65% + Candle Searah Tren (F6-B)
  atrPeriod: 14,                 // ATR(14) H1 untuk skalasi volatilitas
  adrPeriodDays: 14,             // Daily Range dinamis rata-rata 14 hari selesai (ADR-14)
  dynamicSnrAdrMode: true,       // SL/TP & RR DINAMIS mengikuti garis SNR + Daily Range (tidak flat!)
  slCooldownHours: 48,           // Cooldown 48 jam di level SNR yang baru kena SL (radius adaptif ADR/ATR)
  slStreakTrigger: 2,            // Circuit-Breaker: 2 SL beruntun -> jeda global 24 jam (anti badai whipsaw!)
  slStreakPauseHours: 24,        // Durasi jeda global 24 jam pasca 2 SL beruntun
  requireCandleConfirmation: true, // Wajib konfirmasi Rejection >=35% / PinBar / Engulfing / RBS-SBR Retest
  maxSlPips: 300,                // Plafon maksimal SL = $30.00 (300 pips XAUUSD — pangkas DD 40%!)
  maxSlDist: 30.0,               // $30.00 di XAUUSD (1 pip = $0.10)
  maxTpSlPips: 500,              // Plafon maksimal TP = $50.00 (500 pips / 50 poin XAUUSD)
  maxTpSlDist: 50.0,             // $50.00 di XAUUSD
  maxDynamicRR: 3.0,             // Rentang RR dinamis: 1:1.00 s/d 1:3.00 mengikuti SNR & Daily Range
  tpAdrMult: 1.0,                // Plafon TP terhadap ADR-14 (1.00 ADR)
  fallbackTpAdrMult: 0.65,       // Fallback TP terhadap ADR-14 saat tidak ada SNR lawan dalam rentang
  skipPlacementHoursUtc: Object.freeze([12, 13, 14, 15]), // Jeda pasang limit 12:00-15:59 UTC (19:00-22:59 WIB)
  skipPlacementDaysUtc: Object.freeze([5]), // Skip pasang order baru hari Jumat UTC (risiko penutupan pekan)
  strategyProfile: 'H2_1_MAX_PRO_S6_PRO' as const,
  noRunningTpSlIntervention: true, // Wajib Fixed TP/SL: DILARANG BE/trailing/geser TP-SL saat posisi sudah running!
  minRR: 1.0,
  maxRR: 3.0,
  marginRiskPercent: 2.0,        // Teori Margin Used Flat 2% (Seragam L1, L1B, L2, L3 • Live = Backtest = Smart Recovery)
  riskSizingMode: 'MARGIN_USED_2PCT' as const, // Flat Margin Used 2% sesuai ketentuan terbaru
  standardRiskPercent: 2.0,      // Flat Margin Used 2%
  aPlusRiskPercent: 2.0,         // Flat Margin Used 2%
  aPlusMinRR: 1.5,               // Identifikasi label Grade A+ jalur Full EMA Stack
  maxRiskMarginPercent: 2.0,     // Plafon Margin Used Flat 2%
  // Layer 1B — Impulsive Macro Pullback (EMA 20/50/200+Slope+EMA480 + RSI 55-75/25-45 + Range >= 0.35 ADR + Body >= 40%)
  l1bEnabled: true,
  l1bMinRangeAdr: 0.35,
  l1bMinBodyRatio: 0.40,
  l1bStrongCloseRatio: 0.65,
  l1bRsiBuyMin: 55,
  l1bRsiBuyMax: 75,
  l1bRsiSellMin: 25,
  l1bRsiSellMax: 45,
  l1bTpAdrMult: 0.75,
  l1bFallbackTpAdrMult: 0.55,
  l1bMaxSameDir: 1,
  l1bMaxTotal: 2,
  // Layer 2 — Mayor Flip Institutional (SNR 1.500 Bar • RBS/SBR + SC65 + EMA200 & EMA50 + RSI 50-80/20-50)
  l2Enabled: true,
  l2RequireEma50: true,
  l2LookbackBars: 1500,
  l2StrongCloseRatio: 0.65,
  l2RsiBuyMin: 50,
  l2RsiBuyMax: 80,
  l2RsiSellMin: 20,
  l2RsiSellMax: 50,
  l2RiskPercent: 2.0,
  l2TpAdrMult: 0.65,
  l2FallbackTpAdrMult: 0.50,
  l2MaxSameDir: 1,
  l2MaxTotal: 2,
  // Layer 3 — Smart Monthly Continuity (HANYA aktif mulai tgl >= 10 jika bulan berjalan masih 0 transaksi!)
  l3Enabled: true,
  l3StartDayOfMonth: 10,
  l3FallbackDayOfMonth: 16,
  l3LookbackBars: 350,
  l3PivotLeft: 6,
  l3PivotRight: 3,
  l3StrongCloseRatio: 0.60,
  l3FallbackStrongCloseRatio: 0.65,
  l3RiskPercent: 2.0,
  l3TpAdrMult: 0.70,
  l3FallbackTpAdrMult: 0.50,
  l3MaxActive: 1,
  autoCancelHours: 48,
  staleLimitHours: 24,
  defaultLotSize: 1.9,
  defaultInitialCapital: 5000,
  noMartingale: true,
  slFirstTieBreak: true,
  simulationPreset: 'OPTIMAL_HYBRID' as const,
  filterGreedyTightSL: true,
  filterStaleLimit: true,
  filterMaxRR3: true,
  defaultMagicNumber: 777888,
});

export type NotificationEventType =
  | 'PENDING_ORDER'
  | 'ORDER_ACTIVE'
  | 'ORDER_TP'
  | 'ORDER_SL'
  | 'ORDER_EXPIRED'
  | 'ORDER_CANCEL';

export const ALL_NOTIFICATION_EVENTS: readonly NotificationEventType[] = Object.freeze([
  'PENDING_ORDER',
  'ORDER_ACTIVE',
  'ORDER_TP',
  'ORDER_SL',
  'ORDER_EXPIRED',
  'ORDER_CANCEL',
]);
