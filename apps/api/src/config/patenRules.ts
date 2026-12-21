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
  lookbackBars: 1500,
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
  maxSlPips: 250,                // Opsi 1: Tolak setup dengan SL jumbo > 250 pips ($25.00)
  maxSlDist: 25.0,               // $25.00 di XAUUSD (1 pip = $0.10)
  maxTpSlPips: 500,
  maxTpSlDist: 50.0,             // $50.00 di XAUUSD (1 pip = $0.10)
  skipPlacementHoursUtc: Object.freeze([12, 13, 14, 15]), // Opsi 1: Jeda pasang limit 12:00-15:59 UTC (19:00-22:59 WIB)
  noRunningTpSlIntervention: true, // Wajib Fixed TP/SL: DILARANG BE/trailing/geser TP-SL saat posisi sudah running!
  minRR: 1.0,
  maxRR: 3.0,
  marginRiskPercent: 2.0,        // Teori Margin Used 2% (Video 10)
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
