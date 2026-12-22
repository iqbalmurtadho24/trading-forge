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
  requireCandleConfirmation: true, // Wajib konfirmasi Rejection >=35% / PinBar / Engulfing / RBS-SBR Retest
  maxSlPips: 500,                // Plafon maksimal SL = $50.00 (500 pips / 50 poin XAUUSD)
  maxSlDist: 50.0,               // $50.00 di XAUUSD (1 pip = $0.10)
  maxTpSlPips: 500,              // Plafon maksimal TP & SL = $50.00 (500 pips / 50 poin XAUUSD)
  maxTpSlDist: 50.0,             // $50.00 di XAUUSD
  maxDynamicRR: 3.0,             // Rentang RR dinamis: 1:1.00 s/d 1:3.00 mengikuti SNR & Daily Range
  tpAdrMult: 1.0,                // Plafon TP terhadap ADR-14 (1.00 ADR)
  fallbackTpAdrMult: 0.65,       // Fallback TP terhadap ADR-14 saat tidak ada SNR lawan dalam rentang
  skipPlacementHoursUtc: Object.freeze([12, 13, 14, 15]), // Jeda pasang limit 12:00-15:59 UTC (19:00-22:59 WIB)
  skipPlacementDaysUtc: Object.freeze([5]), // Skip pasang order baru hari Jumat UTC (risiko penutupan pekan)
  strategyProfile: 'H2_1_MAX_PRO_S6' as const,
  noRunningTpSlIntervention: true, // Wajib Fixed TP/SL: DILARANG BE/trailing/geser TP-SL saat posisi sudah running!
  minRR: 1.0,
  maxRR: 3.0,
  marginRiskPercent: 3.0,        // Fallback / referensi margin cap dasar
  riskSizingMode: 'TIERED_FIXED_RISK' as const, // S6 3-Layer Adaptive Fixed-Risk per SL
  standardRiskPercent: 3.0,      // Layer 1 Setup 1B Standar: Fixed Risk 3.0% equity per SL
  aPlusRiskPercent: 4.5,         // Layer 1 Grade A+ (Flip SBR/RBS atau Full EMA Stack + RR >= 1:1.5): Fixed Risk 4.5% equity per SL
  aPlusMinRR: 1.5,               // Syarat minimal RR untuk Grade A+ jalur Full EMA Stack
  maxRiskMarginPercent: 15.0,    // Plafon keamanan maksimal margin terpakai 15% per order
  // Layer 2 — Mayor Flip Institutional (SNR 1.500 Bar • RBS/SBR + SC65 + EMA200 + RSI 50-80/20-50)
  l2Enabled: true,
  l2LookbackBars: 1500,
  l2StrongCloseRatio: 0.65,
  l2RsiBuyMin: 50,
  l2RsiBuyMax: 80,
  l2RsiSellMin: 20,
  l2RsiSellMax: 50,
  l2RiskPercent: 2.5,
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
  l3RiskPercent: 1.0,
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
