import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { getDb, hashApiKey, type SqliteDB } from '../src/db/index.js';
import { buildServer } from '../src/server.js';
import {
  calculateMarginUsedLot,
  computeFullAnalytics,
  evaluateOutcomeBlindFilter,
  evaluateSingleOrderOnCandle,
  type TradeRecord,
} from '../src/engine/snrEngine.js';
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
  it('enforces exact Margin Used 2% lot sizing formula and [0.01, 50.0] clamp', () => {
    // equity=10000, leverage=100 => floor(((10000 * 0.02 * 100)/100000)*100)/100 = 0.20
    expect(calculateMarginUsedLot(10000, 100)).toBe(0.2);
    // equity=100000, leverage=100 => 2.00
    expect(calculateMarginUsedLot(100000, 100)).toBe(2.0);
    // tiny equity clamps to 0.01
    expect(calculateMarginUsedLot(10, 100)).toBe(0.01);
    // huge equity clamps to 50.0
    expect(calculateMarginUsedLot(99999999, 500)).toBe(50.0);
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

    // Opsi 1 Guard: SL > 250p MUST be rejected (409)
    const jumboSlRes = await app.inject({
      method: 'POST',
      url: `/api/v1/accounts/${mt5Id}/signals`,
      payload: { orderType: 'BUY_LIMIT', entryPrice: 3610, stopLoss: 3570, takeProfit: 3650, lot: 2.0, signalTime: validUtcTs },
    });
    expect(jumboSlRes.statusCode).toBe(409);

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

    // Duplicate same-direction BUY_LIMIT MUST be rejected (409 Conflict) — only 1 BUY + 1 SELL allowed!
    const dupBuyRes = await app.inject({
      method: 'POST',
      url: `/api/v1/accounts/${mt5Id}/signals`,
      payload: { orderType: 'BUY_LIMIT', entryPrice: 3605, stopLoss: 3595, takeProfit: 3620, lot: 2.0, signalTime: validUtcTs },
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
});
