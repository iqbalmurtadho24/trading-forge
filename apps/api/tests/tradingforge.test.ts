import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { afterEach, describe, expect, it } from 'vitest';
import { getDb, hashApiKey, type SqliteDB } from '../src/db/index.js';
import { buildServer } from '../src/server.js';
import {
  calculateFixedRiskLot,
  calculateMarginUsedLot,
  computeFullAnalytics,
  detectSnrLevels,
  evaluateOutcomeBlindFilter,
  evaluateSingleOrderOnCandle,
  type Candle,
  type TradeRecord,
} from '../src/engine/snrEngine.js';
import {
  computeAdr14Series,
  computeAtr14Series,
  computeEma200Series,
  computeRsi14Series,
  evaluateOpsiE3OnClosedCandle,
  runLiveAutoEntryForAccount,
} from '../src/engine/liveStrategyRunner.js';
import { processInternalAccountTick } from '../src/engine/internalLiveFeed.js';
import { PATEN_RULES } from '../src/config/patenRules.js';

const tempFiles: string[] = [];

function makeTempDbPath(): string {
  const p = path.join(os.tmpdir(), `tf-test-${Date.now()}-${Math.random().toString(16).slice(2)}.sqlite`);
  tempFiles.push(p);
  return p;
}

afterEach(() => {
  while (tempFiles.length > 0) {
    const f = tempFiles.pop()!;
    for (const ext of ['', '-wal', '-shm']) {
      try {
        if (fs.existsSync(f + ext)) fs.unlinkSync(f + ext);
      } catch {
        // ignore cleanup race on Windows
      }
    }
  }
});

describe('TradingForge v4 — Paten Rules & Strategy Engine', () => {
  it('enforces exact Margin Used Flat 2% lot sizing formula and [0.01, 50.0] clamp', () => {
    // equity=10000, leverage=100, 2% => floor(((10000 * 0.02 * 100)/100000)*100)/100 = 0.20
    expect(calculateMarginUsedLot(10000, 100)).toBe(0.2);
    // equity=100000, leverage=100, 2% => 2.00
    expect(calculateMarginUsedLot(100000, 100)).toBe(2.0);
    // tiny equity clamps to 0.01
    expect(calculateMarginUsedLot(10, 100)).toBe(0.01);
    // huge equity clamps to 50.0
    expect(calculateMarginUsedLot(99999999, 500)).toBe(50.0);

    // 1B-Plus B-MAX Tiered Fixed-Risk per SL (3.0% Std / 4.5% A+, capped by 15% margin)
    // Equity $10,000, SL 100p ($10/pip/lot -> $1,000/lot): 3.0% = $300 -> 0.30 lot; 4.5% = $450 -> 0.45 lot
    expect(calculateFixedRiskLot(10000, 100, 3.0, 100, 15.0)).toBe(0.3);
    expect(calculateFixedRiskLot(10000, 100, 4.5, 100, 15.0)).toBe(0.45);
    // Tight SL 10p -> rawLot = $300 / $100 = 3.00 lot, capped by 15% margin at 1:100 = 1.50 lot
    expect(calculateFixedRiskLot(10000, 10, 3.0, 100, 15.0)).toBe(1.5);
    // Wide SL 500p -> $300 / $5,000 = 0.06 lot (protects against DD shock!)
    expect(calculateFixedRiskLot(10000, 500, 3.0, 100, 15.0)).toBe(0.06);
  });

  it('applies all 3 permanent Outcome-Blind Filters accurately', () => {
    const base: TradeRecord = {
      id: 't1',
      symbol: 'XAUUSD',
      type: 'BUY',
      executionType: 'LIMIT',
      entryPrice: 3600,
      stopLoss: 3596, // 40 pips (< 50)
      takeProfit: 3610, // 100 pips => RR 2.5 (> 2.0)
      entryTime: 1700000000,
      entryDate: '2026-01-10 10:00',
      openedAtTime: 1700003600,
      status: 'CLOSED_TP',
      result: 'TP',
      pips: 100,
      pnl: 1000,
      lot: 1,
    };
    const r1 = evaluateOutcomeBlindFilter(base);
    expect(r1.excluded).toBe(true);
    expect(r1.reason).toContain('Greedy Tight SL');

    // Filter 2: Stale Limit (> 24h wait)
    const r2 = evaluateOutcomeBlindFilter({
      ...base,
      stopLoss: 3590, // 100p
      takeProfit: 3620, // 200p (RR 2.0)
      openedAtTime: base.entryTime + 26 * 3600,
    });
    expect(r2.excluded).toBe(true);
    expect(r2.reason).toContain('Stale Limit');

    // Filter 3: Max RR > 1:3
    const r3 = evaluateOutcomeBlindFilter({
      ...base,
      stopLoss: 3590, // 100p
      takeProfit: 3635, // 350p (RR 3.5)
    });
    expect(r3.excluded).toBe(true);
    expect(r3.reason).toContain('Maksimal RR');

    // Valid paten trade passes all 3 filters
    const valid = evaluateOutcomeBlindFilter({
      ...base,
      stopLoss: 3590,
      takeProfit: 3615,
      openedAtTime: base.entryTime + 2 * 3600,
    });
    expect(valid.excluded).toBe(false);
  });

  it('uses SL-first tie-break when both SL and TP are hit in the same candle and auto-cancels stale limits > 24h', () => {
    const order = {
      type: 'BUY' as const,
      executionType: 'LIMIT' as const,
      entryPrice: 3600,
      stopLoss: 3590,
      takeProfit: 3610,
      entryTime: 1700000000,
      status: 'OPEN' as const,
    };
    // Same candle touches both SL (3588) and TP (3615) -> MUST resolve SL-first!
    const tie = evaluateSingleOrderOnCandle(order, {
      time: 1700001800,
      open: 3600,
      high: 3615,
      low: 3588,
      close: 3612,
    });
    expect(tie.status).toBe('CLOSED_SL');
    expect(tie.pips).toBe(-100);

    // Pending limit older than 24h -> CANCELLED
    const stale = evaluateSingleOrderOnCandle(
      { ...order, status: 'PENDING' },
      { time: 1700000000 + 25 * 3600, open: 3620, high: 3625, low: 3615, close: 3622 }
    );
    expect(stale.status).toBe('CLOSED_EXPIRED');
  });

  it('generates clean 4-digit Calendar Pips Matrix without garbage rows (19 O / 2 No)', () => {
    const trades: TradeRecord[] = [
      {
        id: '1', symbol: 'XAUUSD', type: 'BUY', executionType: 'LIMIT',
        entryPrice: 3500, stopLoss: 3490, takeProfit: 3520,
        entryTime: Date.UTC(2025, 3, 15) / 1000, entryDate: '15 Apr 2025',
        status: 'CLOSED_TP', result: 'TP', pips: 200, pnl: 3800, lot: 1.9,
      },
      {
        id: '2', symbol: 'XAUUSD', type: 'SELL', executionType: 'LIMIT',
        entryPrice: 3600, stopLoss: 3610, takeProfit: 3585,
        entryTime: Date.UTC(2026, 0, 19) / 1000, entryDate: '19 Okt', // legacy malformed string!
        status: 'CLOSED_TP', result: 'TP', pips: 150, pnl: 2850, lot: 1.9,
      },
    ];
    const stats = computeFullAnalytics(trades, 5000, 1.9);
    const years = stats.calendarMatrix.rows.map((r) => r.year);
    expect(years).toEqual([2025, 2026]);
    expect(stats.calendarMatrix.grandTotal).toBe(350);
    // Verifikasi label sumbu X grafik berupa tanggal (bukan #1/#2) + fullDate untuk tooltip hover
    expect(stats.equityCurve[1].label).toMatch(/\d{2}\s+[A-Z][a-z]{2}\s+\d{2}/);
    expect(stats.equityCurve[1].fullDate).toBeTruthy();
  });
});

describe('TradingForge v4 — Multi-Account MT4/MT5, Legacy API Key, Kill-Switch, Smart Recovery & Persistence', () => {
  it('supports legacy API key on /api.php, MT4+MT5 multi-account, flat JSON poll, kill-switch & Smart Recovery auto-transition', async () => {
    const dbPath = makeTempDbPath();
    const db: SqliteDB = getDb(dbPath);
    const app = await buildServer({ db, enableCron: false });

    // 1. Seed legacy MT5 account + legacy key
    const legacyKey = 'tf_live_3cf375561b08a7fa';
    const createMt5 = await app.inject({
      method: 'POST',
      url: '/api/v1/accounts',
      payload: {
        label: 'MT5 MetaQuotes-Demo',
        platform: 'MT5',
        login: 5060669256,
        broker: 'MetaQuotes Ltd.',
        server: 'MetaQuotes-Demo',
        executionEnabled: true,
        useLegacyKey: true,
        customApiKey: legacyKey,
      },
    });
    expect(createMt5.statusCode).toBe(201);
    const mt5Id = createMt5.json().account.id as string;

    // 2. Seed second account (MT4)
    const createMt4 = await app.inject({
      method: 'POST',
      url: '/api/v1/accounts',
      payload: {
        label: 'MT4 Exness Real',
        platform: 'MT4',
        login: 8821045,
        broker: 'Exness',
        server: 'Exness-Real4',
        executionEnabled: true,
      },
    });
    expect(createMt4.statusCode).toBe(201);
    const mt4Acc = createMt4.json().account;
    const mt4Key = mt4Acc.apiKey as string;

    // 3. Legacy /api.php?action=mt5_heartbeat with 1 external position (magic=0) & 1 TF position (magic=777888)
    const hb1 = await app.inject({
      method: 'POST',
      url: '/api.php?action=mt5_heartbeat',
      payload: {
        apiKey: legacyKey,
        broker: 'MetaQuotes Ltd.',
        server: 'MetaQuotes-Demo',
        login: 5060669256,
        balance: 100000,
        equity: 98500,
        leverage: 100,
        bid: 3620.5,
        ask: 3620.8,
        positions: [
          { ticket: 1001, symbol: 'XAUUSD', type: 'BUY', volume: 1.0, openPrice: 3630, profit: -1500, magic: 0, comment: 'Manual' },
          { ticket: 1002, symbol: 'XAUUSD', type: 'SELL', volume: 0.5, openPrice: 3625, profit: 225, magic: PATEN_RULES.defaultMagicNumber, comment: 'TF_Helper' },
        ],
      },
    });
    expect(hb1.statusCode).toBe(200);
    expect(hb1.json().externalPositionsCount).toBe(1);

    // 4. Enable SMART_RECOVERY mode on MT5 account
    const recOn = await app.inject({
      method: 'PATCH',
      url: `/api/v1/accounts/${mt5Id}/execution`,
      payload: { operationMode: 'SMART_RECOVERY' },
    });
    expect(recOn.statusCode).toBe(200);
    expect(recOn.json().account.operationMode).toBe('SMART_RECOVERY');

    // 5. Heartbeat arrives with 0 external positions -> MUST AUTO-TRANSITION to NORMAL!
    const hb2 = await app.inject({
      method: 'POST',
      url: '/api.php?action=mt5_heartbeat',
      payload: {
        apiKey: legacyKey,
        login: 5060669256,
        balance: 100250,
        equity: 100250,
        positions: [],
      },
    });
    expect(hb2.statusCode).toBe(200);
    expect(hb2.json().operationMode).toBe('NORMAL');
    expect(hb2.json().transitionedToNormal).toBe(true);

    // 6. MT4 heartbeat via modern /api/v1/ea/heartbeat
    const hbMt4 = await app.inject({
      method: 'POST',
      url: '/api/v1/ea/heartbeat',
      payload: { apiKey: mt4Key, platform: 'MT4', login: 8821045, balance: 25000, equity: 25000, positions: [] },
    });
    expect(hbMt4.statusCode).toBe(200);
    expect(hbMt4.json().platform).toBe('MT4');

    // 7. Queue a LIMIT signal on MT5 (valid hour 08:00 UTC, SL=100p <= 250p) and verify FLAT JSON on /api.php?action=mt5_poll_signals
    const validUtcTs = Math.floor(Date.UTC(2026, 11, 21, 8, 0, 0) / 1000);
    const newsUtcTs = Math.floor(Date.UTC(2026, 11, 21, 13, 30, 0) / 1000);

    // Guard: SL > 500p ($50.00) MUST be rejected (409)
    const jumboSlRes = await app.inject({
      method: 'POST',
      url: `/api/v1/accounts/${mt5Id}/signals`,
      payload: { orderType: 'BUY_LIMIT', entryPrice: 3610, stopLoss: 3550, takeProfit: 3670, lot: 2.0, signalTime: validUtcTs },
    });
    expect(jumboSlRes.statusCode).toBe(409);

    // Guard: TP > 500p ($50.00) MUST be rejected (409)
    const jumboTpRes = await app.inject({
      method: 'POST',
      url: `/api/v1/accounts/${mt5Id}/signals`,
      payload: { orderType: 'BUY_LIMIT', entryPrice: 3610, stopLoss: 3590, takeProfit: 3670, lot: 2.0, signalTime: validUtcTs },
    });
    expect(jumboTpRes.statusCode).toBe(409);

    // Guard: RR < 1:1 (TP < SL) MUST be rejected (409)
    const lowRrRes = await app.inject({
      method: 'POST',
      url: `/api/v1/accounts/${mt5Id}/signals`,
      payload: { orderType: 'BUY_LIMIT', entryPrice: 3610, stopLoss: 3590, takeProfit: 3620, lot: 2.0, signalTime: validUtcTs },
    });
    expect(lowRrRes.statusCode).toBe(409);

    // Opsi 1 Guard: News Overlap 12:00-15:59 UTC MUST be rejected (409)
    const newsRes = await app.inject({
      method: 'POST',
      url: `/api/v1/accounts/${mt5Id}/signals`,
      payload: { orderType: 'BUY_LIMIT', entryPrice: 3610, stopLoss: 3600, takeProfit: 3625, lot: 2.0, signalTime: newsUtcTs },
    });
    expect(newsRes.statusCode).toBe(409);

    // No Running TP/SL Intervention Guard: MODIFY_SL_TP MUST be rejected (409)
    const modRes = await app.inject({
      method: 'POST',
      url: `/api/v1/accounts/${mt5Id}/signals`,
      payload: { action: 'MODIFY_SL_TP', ticket: 1002, stopLoss: 3615 },
    });
    expect(modRes.statusCode).toBe(409);

    const sigRes = await app.inject({
      method: 'POST',
      url: `/api/v1/accounts/${mt5Id}/signals`,
      payload: { orderType: 'BUY_LIMIT', entryPrice: 3610, stopLoss: 3600, takeProfit: 3625, lot: 2.0, signalTime: validUtcTs },
    });
    expect(sigRes.statusCode).toBe(201);

    // Same-price duplicate BUY_LIMIT (within $3.00 of 3610) MUST be rejected (409 Conflict)!
    const dupBuyRes = await app.inject({
      method: 'POST',
      url: `/api/v1/accounts/${mt5Id}/signals`,
      payload: { orderType: 'BUY_LIMIT', entryPrice: 3611, stopLoss: 3601, takeProfit: 3626, lot: 2.0, signalTime: validUtcTs },
    });
    expect(dupBuyRes.statusCode).toBe(409);

    // Toggle Global Kill-Switch ON -> poll MUST return empty signals!
    await app.inject({ method: 'POST', url: '/api/v1/system/kill-switch', payload: { paused: true } });
    const pollPaused = await app.inject({
      method: 'GET',
      url: `/api.php?action=mt5_poll_signals&apiKey=${legacyKey}`,
    });
    expect(pollPaused.json().signals).toHaveLength(0);

    // Resume Global Kill-Switch -> poll MUST return the queued signal with strictly FLAT JSON!
    await app.inject({ method: 'POST', url: '/api/v1/system/kill-switch', payload: { paused: false } });
    const pollLive = await app.inject({
      method: 'GET',
      url: `/api.php?action=mt5_poll_signals&apiKey=${legacyKey}`,
    });
    const sigs = pollLive.json().signals as Array<Record<string, unknown>>;
    expect(sigs).toHaveLength(1);
    expect(sigs[0].orderType).toBe('BUY_LIMIT');
    for (const v of Object.values(sigs[0])) {
      expect(typeof v).not.toBe('object');
    }

    // 8. Multi-account WA & Telegram routing matrix (strictly 6 order events only!) + formatted WA message verification
    const chTg = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications/channels',
      payload: { provider: 'TELEGRAM', label: 'Bot Sinyal MT5', target: '-100123456', credentials: { botToken: 'dummy' } },
    });
    const chWa = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications/channels',
      payload: { provider: 'WHATSAPP', label: 'WA Fonnte Iqbal', target: '6281234567890', credentials: { token: 'dummy' } },
    });
    const tgId = chTg.json().id as string;
    const waId = chWa.json().id as string;

    await app.inject({
      method: 'PUT',
      url: `/api/v1/accounts/${mt5Id}/notifications`,
      payload: { channelId: tgId, eventType: 'PENDING_ORDER', enabled: true },
    });
    await app.inject({
      method: 'PUT',
      url: `/api/v1/accounts/${mt5Id}/notifications`,
      payload: { channelId: waId, eventType: 'PENDING_ORDER', enabled: true },
    });
    const testDispatch = await app.inject({
      method: 'POST',
      url: `/api/v1/accounts/${mt5Id}/notifications/test`,
      payload: { dryRun: true, eventType: 'PENDING_ORDER' },
    });
    expect(testDispatch.json().dispatched).toBe(2);
    const preview = String(testDispatch.json().previewMessage || '');
    expect(preview).toContain('*TRADINGFORGE*');
    expect(preview).toContain('WIB');
    expect(preview).toContain('━━━━━━━━━━━━━━━━━━━━');
    expect(preview).toContain('PENDING ORDER');
    expect(preview).toContain('XAUUSD');
    expect(preview).toContain('BUY LIMIT');
    expect(preview).toMatch(/Entry\s+:\s+\*\d+\.\d{2}\*/);
    expect(preview).toMatch(/SL\s+:\s+\d+\.\d{2}/);
    expect(preview).toMatch(/TP\s+:\s+\d+\.\d{2}/);
    expect(preview).toContain('24 Jam');
    expect(preview).toContain('Lot');
    expect(preview).toContain('R:R');
    expect(preview).toContain('Risiko');
    expect(preview).toContain('Untung');
    expect(preview).toContain('Rugi');
    expect(preview).toContain('Equity');
    expect(preview).toContain('Broker : MetaQuotes Ltd.');
    expect(preview).toContain('Server : MetaQuotes-Demo');
    expect(preview).toContain('MT5 #5060669256');

    // Verify per-account isolation: MT4 account has 0 channels enabled -> dispatched = 0
    const testMt4 = await app.inject({
      method: 'POST',
      url: `/api/v1/accounts/${mt4Acc.id}/notifications/test`,
      payload: { dryRun: true, eventType: 'PENDING_ORDER' },
    });
    expect(testMt4.json().dispatched).toBe(0);

    // 9. EA Download endpoints (.mq5 & .mq4)
    const dl5 = await app.inject({ method: 'GET', url: '/api/v1/ea/download/mt5' });
    const dl4 = await app.inject({ method: 'GET', url: '/api/v1/ea/download/mt4' });
    expect(dl5.statusCode).toBe(200);
    expect(dl4.statusCode).toBe(200);

    // 10. Visual Backtest Commit (closed -> Jurnal Transaksi, pending -> live signal queue) + Reset Jurnal
    const commitRes = await app.inject({
      method: 'POST',
      url: `/api/v1/accounts/${mt5Id}/backtest/commit`,
      payload: {
        barsCount: 700,
        lotSize: 1.9,
        orders: [
          { type: 'BUY', status: 'CLOSED_TP', entryPrice: 3500, stopLoss: 3490, takeProfit: 3520, exitPrice: 3520, entryTime: 1760000000, exitTime: 1760010000, pips: 200, pnl: 3800, snrLevelName: 'S1' },
          { type: 'SELL', status: 'PENDING', entryPrice: 3650, stopLoss: 3665, takeProfit: 3620, entryTime: 1760020000, snrLevelName: 'R1' },
        ],
      },
    });
    expect(commitRes.statusCode).toBe(201);
    expect(commitRes.json().savedTrades).toBe(1);
    expect(commitRes.json().continuedSignals).toBe(1);

    // Committing the exact same closed trade + same SELL PENDING MUST skip duplicates (0 new trades, 1 queued SELL_LIMIT!)
    const commitRes2 = await app.inject({
      method: 'POST',
      url: `/api/v1/accounts/${mt5Id}/backtest/commit`,
      payload: {
        barsCount: 700,
        lotSize: 1.9,
        orders: [
          { type: 'BUY', status: 'CLOSED_TP', entryPrice: 3500, stopLoss: 3490, takeProfit: 3520, exitPrice: 3520, entryTime: 1760000000, exitTime: 1760010000, pips: 200, pnl: 3800, snrLevelName: 'S1' },
          { type: 'SELL', status: 'PENDING', entryPrice: 3650, stopLoss: 3665, takeProfit: 3620, entryTime: 1760025000, snrLevelName: 'R1' },
        ],
      },
    });
    expect(commitRes2.statusCode).toBe(201);
    expect(commitRes2.json().savedTrades).toBe(0);
    expect(commitRes2.json().skippedExistingTrades).toBe(1);
    expect(commitRes2.json().alreadySynced).toBe(true);
    const execAfter2 = await app.inject({ method: 'GET', url: `/api/v1/accounts/${mt5Id}/execution` });
    const queuedSell = (execAfter2.json().signalQueue as Array<Record<string, any>>).filter(
      (s) => s.status === 'QUEUED' && s.order_type === 'SELL_LIMIT'
    );
    expect(queuedSell).toHaveLength(1);

    const trAfterCommit = await app.inject({ method: 'GET', url: `/api/v1/accounts/${mt5Id}/trades` });
    expect(trAfterCommit.json().count).toBe(1);

    const resetRes = await app.inject({ method: 'DELETE', url: `/api/v1/accounts/${mt5Id}/trades` });
    expect(resetRes.statusCode).toBe(200);
    expect(resetRes.json().cleared).toBe(1);
    const trAfterReset = await app.inject({ method: 'GET', url: `/api/v1/accounts/${mt5Id}/trades` });
    expect(trAfterReset.json().count).toBe(0);

    // 11. Database Chart import + Clean Account Deletion (wipes broker_charts, preserves internal_charts & offline trading!)
    const dbImportRes = await app.inject({
      method: 'POST',
      url: '/api/v1/chart-db/import',
      payload: {
        symbol: 'XAUUSD',
        timeframe: '1h',
        sourceLabel: 'Test Historical XAUUSD H1',
        rawText: [
          'Date,Open,High,Low,Close,Volume',
          '2004.06.11 07:00,384.00,384.30,383.30,383.80,44',
          '2004.06.11 08:00,383.80,384.50,383.10,384.10,52',
          '2004.06.11 09:00,384.10,385.00,383.90,384.70,61',
        ].join('\n'),
      },
    });
    expect(dbImportRes.statusCode).toBe(201);
    expect(dbImportRes.json().totalBars).toBe(3);

    // Sync broker candles onto MT4 account -> auto-appends newer H1 bar to internal_charts too!
    // Then delete MT4 -> broker_charts MUST be 0, while internal_charts MUST remain intact (3 historical + 1 auto-appended = 4)!
    await app.inject({
      method: 'POST',
      url: '/api/v1/ea/candles',
      payload: {
        apiKey: mt4Key,
        symbol: 'XAUUSD',
        timeframe: '1h',
        candles: [{ time: 1760000000, open: 3600, high: 3610, low: 3595, close: 3605, volume: 100 }],
      },
    });
    const delMt4 = await app.inject({ method: 'DELETE', url: `/api/v1/accounts/${mt4Acc.id}` });
    expect(delMt4.statusCode).toBe(200);
    expect(delMt4.json().deletedBrokerCandles).toBe(1);
    const orphanBrokerBars = (db.prepare('SELECT COUNT(*) as c FROM broker_charts WHERE account_id = ?').get(mt4Acc.id) as { c: number }).c;
    expect(orphanBrokerBars).toBe(0);

    // Internal Database Chart workspace works seamlessly even without any broker account & preserves auto-appended bars!
    const intChart = await app.inject({ method: 'GET', url: '/api/v1/accounts/acc_internal_sim/chart?limit=100' });
    expect(intChart.statusCode).toBe(200);
    expect(intChart.json().chartSource).toBe('DATABASE');
    expect(intChart.json().candles).toHaveLength(4);
    expect(intChart.json().candles[3].time).toBe(1760000000);

    const intOrder = await app.inject({
      method: 'POST',
      url: '/api/v1/accounts/acc_internal_sim/signals',
      payload: { orderType: 'BUY_LIMIT', entryPrice: 384.0, stopLoss: 374.0, takeProfit: 404.0, lot: 2.0, signalTime: validUtcTs },
    });
    expect(intOrder.statusCode).toBe(201);

    await app.close();
    db.close();

    // 12. Restart Persistence Verification (reopen SQLite file from disk)
    const dbReopened = getDb(dbPath);
    const appReopened = await buildServer({ db: dbReopened, enableCron: false });
    const accsAfter = await appReopened.inject({ method: 'GET', url: '/api/v1/accounts' });
    expect(accsAfter.json().accounts).toHaveLength(1);
    expect(accsAfter.json().internalAccount).toBeTruthy();
    expect(accsAfter.json().chartDbPairs).toHaveLength(1);
    expect(hashApiKey(legacyKey)).toHaveLength(64);
    await appReopened.close();
    dbReopened.close();
  });

  it('guarantees 100% bit-for-bit parity between Backend Live Auto-Entry (Opsi F6-B) and Frontend Visual Backtest engine', async () => {
    // Load frontend browser engine (apps/web/snr-backtest-engine.js) in vm sandbox
    const webEnginePath = path.resolve(process.cwd(), '../web/snr-backtest-engine.js');
    const sandbox: { window: Record<string, any> } = { window: {} };
    vm.runInNewContext(fs.readFileSync(webEnginePath, 'utf8'), sandbox);
    const TF = sandbox.window.TFEngine;

    // Build deterministic 260-bar H1 uptrend dataset ending with a crisp F6-B Bullish Support Rejection candle
    const startTs = Math.floor(Date.UTC(2026, 4, 1, 0, 0, 0) / 1000);
    const candles: Candle[] = [];
    for (let i = 0; i < 260; i++) {
      const t = startTs + i * 3600;
      // Steady uptrend with clear swing lows & swing highs for SNR pivots + positive EMA200/EMA50 slope & RSI >= 50
      const wave = Math.sin(i / 6) * 8;
      const base = 3200 + i * 0.7 + wave;
      const o = Number(base.toFixed(2));
      const c = Number((base + (i % 2 === 0 ? 2.4 : -1.2)).toFixed(2));
      const h = Number((Math.max(o, c) + 3.0).toFixed(2));
      const l = Number((Math.min(o, c) - 3.0).toFixed(2));
      candles.push({ time: t, open: o, high: h, low: l, close: c, volume: 100 });
    }

    // Force bar 258 (closedIdx) to sit on Thursday 08:00 UTC (valid non-Friday, outside 12-15 UTC),
    // closing above EMA20/50/200 with Strong Close >= 65% and >35% lower rejection wick touching S1
    const closedIdx = 258;
    const preSnr = detectSnrLevels(candles.slice(0, closedIdx));
    const s1 = preSnr.filter((x) => x.type === 'SUPPORT').sort((a, b) => b.basePrice - a.basePrice)[0];
    expect(s1).toBeTruthy();
    const preEma20 = computeEma200Series(candles.slice(0, closedIdx), 20)[closedIdx - 1];
    const preEma50 = computeEma200Series(candles.slice(0, closedIdx), 50)[closedIdx - 1];
    const preEma200 = computeEma200Series(candles.slice(0, closedIdx), 200)[closedIdx - 1];
    const closeAbove = Math.max(s1.basePrice + 6.0, preEma20 + 4.5, preEma50 + 4.5, preEma200 + 4.5);
    const openBelowClose = closeAbove - 1.5;
    const lowTouch = s1.basePrice - 0.4;
    const highTop = closeAbove + 0.8;
    const validTs = Math.floor(Date.UTC(2026, 4, 14, 8, 0, 0) / 1000); // Thursday UTC
    candles[closedIdx] = {
      time: validTs,
      open: Number(openBelowClose.toFixed(2)),
      high: Number(highTop.toFixed(2)),
      low: Number(lowTouch.toFixed(2)),
      close: Number(closeAbove.toFixed(2)),
      volume: 250,
    };
    // Unclosed forming candle at index 259
    candles[259] = {
      time: validTs + 3600,
      open: candles[closedIdx].close,
      high: candles[closedIdx].close + 1,
      low: candles[closedIdx].close - 0.5,
      close: candles[closedIdx].close + 0.5,
      volume: 10,
    };

    const sliceClosed = candles.slice(0, closedIdx + 1);
    const beEma480Arr = computeEma200Series(sliceClosed, 480);
    const beEma200Arr = computeEma200Series(sliceClosed, 200);
    const beEma50Arr = computeEma200Series(sliceClosed, 50);
    const beEma20Arr = computeEma200Series(sliceClosed, 20);
    const beRsiArr = computeRsi14Series(sliceClosed, 14);
    const beEma480 = beEma480Arr[closedIdx];
    const beEma480Prev24 = beEma480Arr[Math.max(0, closedIdx - 24)];
    const beEma = beEma200Arr[closedIdx];
    const beEma200Prev24 = beEma200Arr[closedIdx - 24];
    const beEma50 = beEma50Arr[closedIdx];
    const beEma50Prev12 = beEma50Arr[closedIdx - 12];
    const beEma20 = beEma20Arr[closedIdx];
    const beRsi = beRsiArr[closedIdx];
    const beAtr = computeAtr14Series(sliceClosed)[closedIdx];
    const beAdr = computeAdr14Series(sliceClosed)[closedIdx];

    const feEma480Arr = TF.computeEma200Series(sliceClosed, 480);
    const feEma200Arr = TF.computeEma200Series(sliceClosed, 200);
    const feEma50Arr = TF.computeEma200Series(sliceClosed, 50);
    const feEma20Arr = TF.computeEma200Series(sliceClosed, 20);
    const feRsiArr = TF.computeRsi14Series(sliceClosed, 14);
    const feEma480 = feEma480Arr[closedIdx];
    const feEma480Prev24 = feEma480Arr[Math.max(0, closedIdx - 24)];
    const feEma = feEma200Arr[closedIdx];
    const feEma200Prev24 = feEma200Arr[closedIdx - 24];
    const feEma50 = feEma50Arr[closedIdx];
    const feEma50Prev12 = feEma50Arr[closedIdx - 12];
    const feEma20 = feEma20Arr[closedIdx];
    const feRsi = feRsiArr[closedIdx];
    const feAtr = TF.computeAtr14Series(sliceClosed)[closedIdx];
    const feAdr = TF.computeAdr14Series(sliceClosed)[closedIdx];

    expect(beEma480).toBeCloseTo(feEma480, 8);
    expect(beEma).toBeCloseTo(feEma, 8);
    expect(beEma50).toBeCloseTo(feEma50, 8);
    expect(beEma20).toBeCloseTo(feEma20, 8);
    expect(beRsi).toBeCloseTo(feRsi, 8);
    expect(beAtr).toBeCloseTo(feAtr, 8);
    expect(beAdr).toBeCloseTo(feAdr, 8);

    const beSnr = detectSnrLevels(sliceClosed);
    const feSnr = TF.calculateSNRLevels(sliceClosed);
    expect(beSnr.length).toBe(feSnr.length);

    const beSignals = evaluateOpsiE3OnClosedCandle({
      candles: sliceClosed,
      closedIdx,
      snrLevels: beSnr,
      ema480Val: beEma480,
      ema480Prev24: beEma480Prev24,
      ema200Val: beEma,
      ema200Prev24: beEma200Prev24,
      ema50Val: beEma50,
      ema50Prev12: beEma50Prev12,
      ema20Val: beEma20,
      rsi14Val: beRsi,
      atr14Val: beAtr,
      adr14Val: beAdr,
      hasBuy: false,
      hasSell: false,
      recentSl: [],
    });

    const feSignals = TF.evaluateOpsiE3OnClosedCandle({
      candle: sliceClosed[closedIdx],
      prevCandle: sliceClosed[closedIdx - 1],
      snrLevels: feSnr,
      ema480Val: feEma480,
      ema480Prev24: feEma480Prev24,
      ema200Val: feEma,
      ema200Prev24: feEma200Prev24,
      ema50Val: feEma50,
      ema50Prev12: feEma50Prev12,
      ema20Val: feEma20,
      rsi14Val: feRsi,
      atr14Val: feAtr,
      adr14Val: feAdr,
      hasBuy: false,
      hasSell: false,
      recentSl: [],
    });

    expect(beSignals.length).toBe(1);
    expect(feSignals.length).toBe(1);
    expect(beSignals[0].type).toBe(feSignals[0].type);
    expect(beSignals[0].entryPrice).toBe(feSignals[0].entryPrice);
    expect(beSignals[0].stopLoss).toBe(feSignals[0].stopLoss);
    expect(beSignals[0].takeProfit).toBe(feSignals[0].takeProfit);
    expect(beSignals[0].riskPips).toBe(feSignals[0].riskPips);
    expect(beSignals[0].rewardPips).toBe(feSignals[0].rewardPips);
    expect(beSignals[0].setupGrade).toBe(feSignals[0].setupGrade);
    expect(beSignals[0].riskPercent).toBe(feSignals[0].riskPercent);
    expect(beSignals[0].riskPercent).toBe(2.0);
    expect(beSignals[0].rrRatio).toBeGreaterThanOrEqual(1.0);
    expect(beSignals[0].rrRatio).toBeLessThanOrEqual(PATEN_RULES.maxDynamicRR + 0.02);
    expect(beSignals[0].riskPips).toBeLessThanOrEqual(500);
    expect(beSignals[0].rewardPips).toBeLessThanOrEqual(500);

    // Verify 1B-Plus B-MAX allows 2nd BUY at distinct SNR price (> 0.35 ADR away), but blocks same-price duplicate!
    const beSamePriceDup = evaluateOpsiE3OnClosedCandle({
      candles: sliceClosed,
      closedIdx,
      snrLevels: beSnr,
      ema480Val: beEma480,
      ema480Prev24: beEma480Prev24,
      ema200Val: beEma,
      ema200Prev24: beEma200Prev24,
      ema50Val: beEma50,
      ema50Prev12: beEma50Prev12,
      ema20Val: beEma20,
      rsi14Val: beRsi,
      atr14Val: beAtr,
      adr14Val: beAdr,
      hasBuy: false,
      hasSell: false,
      activeOrders: [{ type: 'BUY', entryPrice: beSignals[0].entryPrice }],
      recentSl: [],
    });
    expect(beSamePriceDup).toHaveLength(0);

    const beDistinct2nd = evaluateOpsiE3OnClosedCandle({
      candles: sliceClosed,
      closedIdx,
      snrLevels: beSnr,
      ema480Val: beEma480,
      ema480Prev24: beEma480Prev24,
      ema200Val: beEma,
      ema200Prev24: beEma200Prev24,
      ema50Val: beEma50,
      ema50Prev12: beEma50Prev12,
      ema20Val: beEma20,
      rsi14Val: beRsi,
      atr14Val: beAtr,
      adr14Val: beAdr,
      hasBuy: false,
      hasSell: false,
      activeOrders: [{ type: 'BUY', entryPrice: beSignals[0].entryPrice - 25.0 }],
      recentSl: [],
    });
    expect(beDistinct2nd).toHaveLength(1);

    // Verify Friday UTC (day === 5) is blocked in BOTH backend & frontend (Opsi F6-B)!
    const fridayTs = Math.floor(Date.UTC(2026, 4, 15, 8, 0, 0) / 1000);
    const fridaySlice = sliceClosed.slice();
    fridaySlice[closedIdx] = { ...sliceClosed[closedIdx], time: fridayTs };
    expect(
      evaluateOpsiE3OnClosedCandle({
        candles: fridaySlice,
        closedIdx,
        snrLevels: beSnr,
        ema200Val: beEma,
        ema200Prev24: beEma200Prev24,
        ema50Val: beEma50,
        ema50Prev12: beEma50Prev12,
        ema20Val: beEma20,
        rsi14Val: beRsi,
        atr14Val: beAtr,
        adr14Val: beAdr,
        hasBuy: false,
        hasSell: false,
        recentSl: [],
      })
    ).toHaveLength(0);
    expect(
      TF.evaluateOpsiE3OnClosedCandle({
        candle: fridaySlice[closedIdx],
        prevCandle: fridaySlice[closedIdx - 1],
        snrLevels: feSnr,
        ema200Val: feEma,
        ema200Prev24: feEma200Prev24,
        ema50Val: feEma50,
        ema50Prev12: feEma50Prev12,
        ema20Val: feEma20,
        rsi14Val: feRsi,
        atr14Val: feAtr,
        adr14Val: feAdr,
        hasBuy: false,
        hasSell: false,
        recentSl: [],
      })
    ).toHaveLength(0);

    // Verify S6-PRO Cap SL <= $30 (300p) and Global Streak Circuit-Breaker (2 SL -> 24h pause) in BOTH backend & frontend!
    expect(PATEN_RULES.maxSlDist).toBe(30.0);
    expect(PATEN_RULES.maxSlPips).toBe(300);
    expect(beSignals[0].riskPips).toBeLessThanOrEqual(300);
    expect(feSignals[0].riskPips).toBeLessThanOrEqual(300);
    const globalCdUntil = validTs + 12 * 3600;
    expect(
      evaluateOpsiE3OnClosedCandle({
        candles: sliceClosed,
        closedIdx,
        snrLevels: beSnr,
        ema200Val: beEma,
        ema200Prev24: beEma200Prev24,
        ema50Val: beEma50,
        ema50Prev12: beEma50Prev12,
        ema20Val: beEma20,
        rsi14Val: beRsi,
        atr14Val: beAtr,
        adr14Val: beAdr,
        hasBuy: false,
        hasSell: false,
        recentSl: [],
        globalCooldownUntil: globalCdUntil,
      })
    ).toHaveLength(0);
    expect(
      TF.evaluateOpsiE3OnClosedCandle({
        candle: sliceClosed[closedIdx],
        prevCandle: sliceClosed[closedIdx - 1],
        snrLevels: feSnr,
        ema200Val: feEma,
        ema200Prev24: feEma200Prev24,
        ema50Val: feEma50,
        ema50Prev12: feEma50Prev12,
        ema20Val: feEma20,
        rsi14Val: feRsi,
        atr14Val: feAtr,
        adr14Val: feAdr,
        hasBuy: false,
        hasSell: false,
        recentSl: [],
        globalCooldownUntil: globalCdUntil,
      })
    ).toHaveLength(0);

    // Verify 48h SL Cooldown blocks re-entry at the exact same level in BOTH backend & frontend!
    const recentSl = [{ type: 'BUY' as const, price: beSignals[0].entryPrice, time: validTs - 3600 * 6 }];
    const beBlocked = evaluateOpsiE3OnClosedCandle({
      candles: sliceClosed,
      closedIdx,
      snrLevels: beSnr,
      ema200Val: beEma,
      ema200Prev24: beEma200Prev24,
      ema50Val: beEma50,
      ema50Prev12: beEma50Prev12,
      ema20Val: beEma20,
      rsi14Val: beRsi,
      atr14Val: beAtr,
      adr14Val: beAdr,
      hasBuy: false,
      hasSell: false,
      recentSl,
    });
    const feBlocked = TF.evaluateOpsiE3OnClosedCandle({
      candle: sliceClosed[closedIdx],
      prevCandle: sliceClosed[closedIdx - 1],
      snrLevels: feSnr,
      ema200Val: feEma,
      ema200Prev24: feEma200Prev24,
      ema50Val: feEma50,
      ema50Prev12: feEma50Prev12,
      ema20Val: feEma20,
      rsi14Val: feRsi,
      atr14Val: feAtr,
      adr14Val: feAdr,
      hasBuy: false,
      hasSell: false,
      recentSl,
    });
    expect(beBlocked).toHaveLength(0);
    expect(feBlocked).toHaveLength(0);

    // Verify Live Auto-Entry queues the exact same signal once per closed H1 candle (never double-fires!)
    const dbPath = makeTempDbPath();
    const db = getDb(dbPath);
    const app = await buildServer({ db, enableCron: false });
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v1/accounts',
      payload: { label: 'MT5 Parity Test', platform: 'MT5', login: 999001, balance: 50000, equity: 50000, leverage: 100, executionEnabled: true },
    });
    const accId = createRes.json().account.id as string;
    const stmt = db.prepare(
      `INSERT OR REPLACE INTO broker_charts (account_id, symbol, timeframe, time, open, high, low, close, volume)
       VALUES (?, 'XAUUSD', '1h', ?, ?, ?, ?, ?, ?)`
    );
    db.exec('BEGIN');
    for (const c of candles) stmt.run(accId, c.time, c.open, c.high, c.low, c.close, c.volume || 0);
    db.exec('COMMIT');

    const run1 = await runLiveAutoEntryForAccount(db, accId);
    expect(run1.queued).toBe(1);
    expect(run1.evaluatedBarTime).toBe(validTs);

    // Calling again on the same closed bar MUST queue 0 (idempotent per H1 bar!)
    const run2 = await runLiveAutoEntryForAccount(db, accId);
    expect(run2.queued).toBe(0);

    const queuedRow = db.prepare('SELECT * FROM signals WHERE account_id = ?').get(accId) as Record<string, any>;
    expect(queuedRow.order_type).toBe('BUY_LIMIT');
    expect(Number(queuedRow.entry_price)).toBe(feSignals[0].entryPrice);
    expect(Number(queuedRow.stop_loss)).toBe(feSignals[0].stopLoss);
    expect(Number(queuedRow.take_profit)).toBe(feSignals[0].takeProfit);

    await app.close();
    db.close();
  });

  it('runs Internal Chart realtime live tick, F6-B auto-entry, virtual LIMIT fill -> TP lifecycle with ZERO MetaTrader accounts', async () => {
    const dbPath = makeTempDbPath();
    const db = getDb(dbPath);
    const app = await buildServer({ db, enableCron: false });

    // Confirm ZERO MetaTrader accounts exist (only built-in acc_internal_sim)
    const accRes = await app.inject({ method: 'GET', url: '/api/v1/accounts' });
    expect(accRes.json().accounts).toHaveLength(0);
    expect(accRes.json().internalAccount.id).toBe('acc_internal_sim');

    // Seed 260 H1 candles into internal_charts with a crisp F6-B BUY_LIMIT setup at closed bar 258
    const startTs = Math.floor(Date.UTC(2026, 4, 1, 0, 0, 0) / 1000);
    const candles: Candle[] = [];
    for (let i = 0; i < 260; i++) {
      const t = startTs + i * 3600;
      const wave = Math.sin(i / 6) * 8;
      const base = 3200 + i * 0.7 + wave;
      const o = Number(base.toFixed(2));
      const c = Number((base + (i % 2 === 0 ? 2.4 : -1.2)).toFixed(2));
      const h = Number((Math.max(o, c) + 3.0).toFixed(2));
      const l = Number((Math.min(o, c) - 3.0).toFixed(2));
      candles.push({ time: t, open: o, high: h, low: l, close: c, volume: 100 });
    }
    const closedIdx = 258;
    const preSnr = detectSnrLevels(candles.slice(0, closedIdx));
    const s1 = preSnr.filter((x) => x.type === 'SUPPORT').sort((a, b) => b.basePrice - a.basePrice)[0];
    const preEma20 = computeEma200Series(candles.slice(0, closedIdx), 20)[closedIdx - 1];
    const preEma50 = computeEma200Series(candles.slice(0, closedIdx), 50)[closedIdx - 1];
    const preEma200 = computeEma200Series(candles.slice(0, closedIdx), 200)[closedIdx - 1];
    const closeAbove = Math.max(s1.basePrice + 6.0, preEma20 + 4.5, preEma50 + 4.5, preEma200 + 4.5);
    const validTs = Math.floor(Date.UTC(2026, 4, 14, 8, 0, 0) / 1000); // Thursday 08:00 UTC
    candles[closedIdx] = {
      time: validTs,
      open: Number((closeAbove - 1.5).toFixed(2)),
      high: Number((closeAbove + 0.8).toFixed(2)),
      low: Number((s1.basePrice - 0.4).toFixed(2)),
      close: Number(closeAbove.toFixed(2)),
      volume: 250,
    };
    candles[259] = {
      time: validTs + 3600,
      open: candles[closedIdx].close,
      high: candles[closedIdx].close + 1,
      low: candles[closedIdx].close - 0.5,
      close: candles[closedIdx].close + 0.5,
      volume: 10,
    };

    const stmt = db.prepare(
      `INSERT OR REPLACE INTO internal_charts (symbol, timeframe, time, open, high, low, close, volume, source)
       VALUES ('XAUUSD', '1h', ?, ?, ?, ?, ?, ?, 'Test')`
    );
    db.exec('BEGIN');
    for (const c of candles) stmt.run(c.time, c.open, c.high, c.low, c.close, c.volume || 0);
    db.exec('COMMIT');
    db.prepare(
      `INSERT OR REPLACE INTO internal_chart_meta (symbol, timeframe, source_label, bars_count, first_time, last_time, updated_at)
       VALUES ('XAUUSD', '1h', 'Test', ?, ?, ?, ?)`
    ).run(candles.length, candles[0].time, candles[candles.length - 1].time, validTs + 3600);

    // 1. Live tick above entry -> updates live H1 bar, sets acc_internal_sim ONLINE, and queues F6-B BUY_LIMIT automatically!
    const tick1 = await processInternalAccountTick(
      db,
      { symbol: 'XAUUSD', bid: Number((closeAbove + 0.6).toFixed(2)), ask: Number((closeAbove + 0.85).toFixed(2)), source: 'Gold-API Spot Live', timestamp: validTs + 3700 },
      validTs + 3700
    );
    expect(tick1.updated).toBe(true);
    expect(tick1.queued).toBe(1);

    const sig = db.prepare("SELECT * FROM signals WHERE account_id = 'acc_internal_sim' ORDER BY created_at DESC LIMIT 1").get() as Record<string, any>;
    expect(sig.order_type).toBe('BUY_LIMIT');
    expect(sig.status).toBe('QUEUED');

    // Verify /live-tick endpoint reports acc_internal_sim ONLINE with real bid & live lastBar
    db.prepare("UPDATE mt_accounts SET last_heartbeat_at = ? WHERE id = 'acc_internal_sim'").run(Math.floor(Date.now() / 1000));
    const liveTickRes = await app.inject({ method: 'GET', url: '/api/v1/accounts/acc_internal_sim/live-tick' });
    expect(liveTickRes.json().status).toBe('ONLINE');
    expect(liveTickRes.json().bid).toBeCloseTo(closeAbove + 0.6, 2);

    // 2. Price drops to touch BUY_LIMIT entry -> fills into RUNNING virtual position!
    const entryP = Number(sig.entry_price);
    const tpP = Number(sig.take_profit);
    const tick2 = await processInternalAccountTick(
      db,
      { symbol: 'XAUUSD', bid: entryP, ask: Number((entryP + 0.25).toFixed(2)), source: 'Gold-API Spot Live', timestamp: validTs + 3760 },
      validTs + 3760
    );
    expect(tick2.filled).toBe(1);

    // 3. Price rallies to hit fixed TP -> closes trade, updates equity, records TP in trades journal!
    const tick3 = await processInternalAccountTick(
      db,
      { symbol: 'XAUUSD', bid: Number((tpP + 0.5).toFixed(2)), ask: Number((tpP + 0.75).toFixed(2)), source: 'Gold-API Spot Live', timestamp: validTs + 3820 },
      validTs + 3820
    );
    expect(tick3.closed).toBe(1);

    const closedTrade = db.prepare("SELECT * FROM trades WHERE account_id = 'acc_internal_sim' AND result = 'TP'").get() as Record<string, any>;
    expect(closedTrade).toBeTruthy();
    expect(Number(closedTrade.pnl)).toBeGreaterThan(0);

    const updatedAcc = db.prepare("SELECT balance, equity FROM mt_accounts WHERE id = 'acc_internal_sim'").get() as { balance: number; equity: number };
    expect(updatedAcc.balance).toBeGreaterThan(100000);
    expect(updatedAcc.equity).toBe(updatedAcc.balance);

    await app.close();
    db.close();
  });
});
