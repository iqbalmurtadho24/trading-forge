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
  lookbackBars: 700,             // Lookback SNR 700 bar H1 (~1,5 bulan • Opsi 1 F6-B: WR 56,56%, 2,1x frekuensi)
  snrDistance: 0,
  pendingOrderMode: 'LIMIT_ONLY' as const,
  autoDualOrder: true,
  snrReference: 'BOTH' as const, // Kombinasi Ekor & Body (Baku Traders Family)
  maxLevelsPerSide: 20,          // Semua Level
  minTouchCount: 1,              // Min. 1x (Semua)
  showSNRLevels: true,
  showSNRBufferZone: false,      // Garis Tunggal Bersih (Baku)
  innerBufferPips: 10,
  outerBufferPips: 25,
  useEma200Filter: false,        // Sementara DIMATIKAN untuk uji coba backtest & evaluasi (EMA20/50 + Slope + RSI tetap aktif)
  emaTrendPeriod: 200,           // Periode EMA200 (siap diaktifkan kembali kapan saja)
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
  maxDynamicRR: 3.0,             // Rentang RR dinamis F6-B Varian 3: 1:1.00 s/d 1:3.00 mengikuti SNR & Daily Range
  tpAdrMult: 1.0,                // Plafon TP terhadap ADR-14 (Varian 3: 1.00 ADR)
  fallbackTpAdrMult: 0.65,       // Fallback TP terhadap ADR-14 saat tidak ada SNR lawan dalam rentang
  skipPlacementHoursUtc: Object.freeze([12, 13, 14, 15]), // Jeda pasang limit 12:00-15:59 UTC (19:00-22:59 WIB)
  skipPlacementDaysUtc: Object.freeze([5]), // Skip pasang order baru hari Jumat UTC (risiko penutupan pekan)
  strategyProfile: 'F6B_V3_SNR700_RR13_ADR100' as const,
  noRunningTpSlIntervention: true, // Wajib Fixed TP/SL: DILARANG BE/trailing/geser TP-SL saat posisi sudah running!
  minRR: 1.0,
  maxRR: 3.0,
  marginRiskPercent: 3.0,        // Teori Margin Used 3% (Lot otomatis mengikuti Equity & Leverage)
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
