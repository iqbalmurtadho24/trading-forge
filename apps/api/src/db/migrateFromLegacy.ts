import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  extractCleanYear,
  getDb,
  hashApiKey,
  hashPassword,
  type SqliteDB,
} from './index.js';
import { ALL_NOTIFICATION_EVENTS, PATEN_RULES } from '../config/patenRules.js';

function readJsonSafe<T>(filePath: string, fallback: T): T {
  try {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
    }
  } catch {
    // ignore malformed json
  }
  return fallback;
}

export function runLegacyMigration(
  db: SqliteDB,
  legacyDir = process.env.LEGACY_TRADING_DIR || 'D:\\laragon\\www\\trading'
) {
  const now = Math.floor(Date.now() / 1000);
  const dbDir = path.join(legacyDir, 'database');
  const legacyKey = process.env.DEFAULT_LEGACY_API_KEY || 'tf_live_3cf375561b08a7fa';

  const summary = {
    legacyDir,
    accountsImported: 0,
    apiKeysImported: 0,
    tradesImported: 0,
    candlesImported: 0,
    channelsImported: 0,
    acksImported: 0,
  };

  // 1. Auth + Notification Channels from legacy config.json
  const legacyConfig = readJsonSafe<Record<string, any>>(path.join(dbDir, 'config.json'), {});
  if (legacyConfig.auth?.username && legacyConfig.auth?.password) {
    db.prepare(
      `INSERT OR REPLACE INTO users (id, username, password_hash, name, email, role, created_at)
       VALUES ('usr_admin_1', ?, ?, 'Administrator TradingForge', 'admin@tradingforge.id', 'Administrator', ?)`
    ).run(legacyConfig.auth.username, hashPassword(String(legacyConfig.auth.password)), now);
  }

  // 2. Accounts + Legacy API Key from mt5_accounts.json & mt5_config.json
  const mt5AccountsMap = readJsonSafe<Record<string, any>>(path.join(dbDir, 'mt5_accounts.json'), {});
  const mt5Config = readJsonSafe<Record<string, any>>(path.join(dbDir, 'mt5_config.json'), {});

  let primaryAccountId = 'acc_mt5_5060669256';
  const liveAccEntries = Object.values(mt5AccountsMap);

  const upsertAccount = db.prepare(
    `INSERT OR IGNORE INTO mt_accounts
     (id, label, platform, login, broker, server, currency, balance, equity, leverage, magic_number,
      chart_symbol, timeframe, digits, bid, ask, execution_enabled, recovery_enabled, operation_mode,
      status, positions_json, orders_json, last_heartbeat_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'NORMAL', ?, ?, ?, ?, ?)`
  );

  const upsertApiKey = db.prepare(
    `INSERT OR IGNORE INTO api_keys
     (id, account_id, key_hash, key_prefix, raw_key, is_legacy, is_active, last_used_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`
  );

  if (liveAccEntries.length > 0) {
    for (const acc of liveAccEntries) {
      const login = Number(acc.login || 5060669256);
      const platform = String(acc.platform || 'MT5').toUpperCase() === 'MT4' ? 'MT4' : 'MT5';
      const accId = `acc_${platform.toLowerCase()}_${login}`;
      primaryAccountId = accId;
      const lastHb = Number(acc.lastHeartbeat || 0);
      const isOnline = now - lastHb <= 120;
      const rawKey = String(acc.apiKey || legacyKey);
      const res = upsertAccount.run(
        accId,
        `${platform} ${acc.server || 'MetaQuotes-Demo'}`,
        platform,
        login,
        String(acc.broker || 'MetaQuotes Ltd.'),
        String(acc.server || 'MetaQuotes-Demo'),
        String(acc.currency || 'USD'),
        Number(acc.balance || 100000),
        Number(acc.equity || acc.balance || 100000),
        Number(acc.leverage || 100),
        Number(acc.magicNumber || PATEN_RULES.defaultMagicNumber),
        String(acc.chartSymbol || 'XAUUSD'),
        '30m',
        Number(acc.digits || 2),
        Number(acc.bid || 0),
        Number(acc.ask || 0),
        mt5Config.enabled === false ? 0 : 1,
        mt5Config.recoveryBridgeEnabled === false ? 0 : 1,
        isOnline ? 'ONLINE' : 'STALE',
        JSON.stringify(Array.isArray(acc.positions) ? acc.positions : []),
        JSON.stringify(Array.isArray(acc.orders) ? acc.orders : []),
        lastHb,
        now
      );
      if (Number(res.changes) > 0) summary.accountsImported++;

      const keyPrefix = `${rawKey.slice(0, 10)}...${rawKey.slice(-4)}`;
      const kres = upsertApiKey.run(
        `key_${accId}`,
        accId,
        hashApiKey(rawKey),
        keyPrefix,
        rawKey,
        rawKey === legacyKey ? 1 : 0,
        lastHb,
        now
      );
      if (Number(kres.changes) > 0) summary.apiKeysImported++;
    }
  } else {
    // Fallback default account bound to legacy API key
    const res = upsertAccount.run(
      primaryAccountId,
      'MT5 MetaQuotes-Demo',
      'MT5',
      5060669256,
      'MetaQuotes Ltd.',
      'MetaQuotes-Demo',
      'USD',
      100000,
      100000,
      100,
      PATEN_RULES.defaultMagicNumber,
      'XAUUSD',
      '30m',
      2,
      3620,
      3620.3,
      1,
      1,
      'STALE',
      '[]',
      '[]',
      0,
      now
    );
    if (Number(res.changes) > 0) summary.accountsImported++;
    const kres = upsertApiKey.run(
      `key_${primaryAccountId}`,
      primaryAccountId,
      hashApiKey(legacyKey),
      `${legacyKey.slice(0, 10)}...${legacyKey.slice(-4)}`,
      legacyKey,
      1,
      0,
      now
    );
    if (Number(kres.changes) > 0) summary.apiKeysImported++;
  }

  // 3. Import Telegram & WhatsApp channels + default rules for primary account
  const upsertChannel = db.prepare(
    `INSERT OR IGNORE INTO notification_channels (id, provider, label, target, credentials_json, is_enabled, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  const upsertRule = db.prepare(
    `INSERT OR IGNORE INTO account_notification_rules (account_id, channel_id, event_type, is_enabled)
     VALUES (?, ?, ?, ?)`
  );

  const tgAccounts = Array.isArray(legacyConfig.telegram?.accounts) ? legacyConfig.telegram.accounts : [];
  for (const tg of tgAccounts) {
    const cid = String(tg.id || `tg_${tg.chatId}`);
    const r = upsertChannel.run(
      cid,
      'TELEGRAM',
      String(tg.label || `Telegram ${tg.chatId}`),
      String(tg.chatId || ''),
      JSON.stringify({ botToken: tg.botToken || '', chatId: tg.chatId || '' }),
      tg.enabled === false ? 0 : 1,
      now
    );
    if (Number(r.changes) > 0) summary.channelsImported++;
    for (const ev of ALL_NOTIFICATION_EVENTS) {
      upsertRule.run(primaryAccountId, cid, ev, 1);
    }
  }

  const waAccounts = Array.isArray(legacyConfig.whatsapp?.accounts) ? legacyConfig.whatsapp.accounts : [];
  for (const wa of waAccounts) {
    const cid = String(wa.id || `wa_${wa.target}`);
    const r = upsertChannel.run(
      cid,
      'WHATSAPP',
      String(wa.label || `WA ${wa.target}`),
      String(wa.target || ''),
      JSON.stringify({ token: wa.token || '', target: wa.target || '', countryCode: wa.countryCode || '62' }),
      wa.enabled === false ? 0 : 1,
      now
    );
    if (Number(r.changes) > 0) summary.channelsImported++;
    for (const ev of ALL_NOTIFICATION_EVENTS) {
      upsertRule.run(primaryAccountId, cid, ev, 1);
    }
  }

  // 4. Import Trades & Candles from legacy trading.sqlite (Primary) or trades.json (Fallback)
  const legacySqlitePath = path.join(dbDir, 'trading.sqlite');
  const insertTrade = db.prepare(
    `INSERT OR IGNORE INTO trades
     (id, account_id, trade_no, symbol, type, execution_type, entry_price, stop_loss, take_profit,
      entry_time, entry_date, exit_price, exit_time, exit_date, status, result, pips, pnl, lot,
      timeframe, snr_distance, snr_lookback_bars, snr_level_name, setup_name, duration_formatted,
      notes, year, data_json, is_deleted, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
  );

  const insertCandle = db.prepare(
    `INSERT OR REPLACE INTO broker_charts (account_id, symbol, timeframe, time, open, high, low, close, volume)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  if (fs.existsSync(legacySqlitePath)) {
    const src = new DatabaseSync(legacySqlitePath, { readOnly: true });
    try {
      const srcTrades = src.prepare('SELECT * FROM trades').all() as Array<Record<string, any>>;
      db.exec('BEGIN');
      for (const row of srcTrades) {
        let extra: Record<string, any> = {};
        try {
          extra = JSON.parse(String(row.data || '{}'));
        } catch {
          extra = {};
        }
        const entryDate = String(row.entry_date || extra.entryDate || '');
        const entryTime = Number(row.entry_time || extra.entryTime || now);
        const year = extractCleanYear(entryDate, entryTime);
        const r = insertTrade.run(
          String(row.id),
          primaryAccountId,
          Number(row.trade_no || extra.no || 0),
          String(row.symbol || extra.symbol || 'XAUUSD'),
          String(row.type || extra.type || 'BUY'),
          String(extra.executionType || 'LIMIT'),
          Number(row.entry_price || extra.entryPrice || 0),
          Number(extra.stopLoss || 0),
          Number(extra.takeProfit || 0),
          entryTime,
          entryDate,
          row.exit_price !== null && row.exit_price !== undefined ? Number(row.exit_price) : null,
          row.exit_time !== null && row.exit_time !== undefined ? Number(row.exit_time) : null,
          row.exit_date ? String(row.exit_date) : null,
          String(row.status || extra.status || 'CLOSED_TP'),
          String(row.result || extra.result || 'TP'),
          Number(row.pips || extra.pips || 0),
          Number(row.pnl || row.profit_usd || extra.pnl || 0),
          Number(extra.quantity || extra.lot || PATEN_RULES.defaultLotSize),
          '30m',
          Number(extra.snrDistance ?? 0),
          Number(extra.snrLookbackBars || PATEN_RULES.lookbackBars),
          String(extra.snrLevelName || ''),
          String(row.setup_name || extra.setupName || ''),
          String(extra.durationFormatted || ''),
          String(extra.notes || extra.note || ''),
          year,
          String(row.data || '{}'),
          now
        );
        if (Number(r.changes) > 0) summary.tradesImported++;
      }
      db.exec('COMMIT');

      const srcCandles = src.prepare('SELECT symbol, timeframe, time, open, high, low, close, volume FROM candles ORDER BY time ASC').all() as Array<Record<string, any>>;
      db.exec('BEGIN');
      for (const c of srcCandles) {
        insertCandle.run(
          primaryAccountId,
          String(c.symbol || 'XAUUSD'),
          '30m',
          Number(c.time),
          Number(c.open),
          Number(c.high),
          Number(c.low),
          Number(c.close),
          Number(c.volume || 0)
        );
        summary.candlesImported++;
      }
      db.exec('COMMIT');
    } finally {
      src.close();
    }
  }

  // 5. Import recent execution ACKs from mt5_executions.json
  const legacyAcks = readJsonSafe<Array<Record<string, any>>>(path.join(dbDir, 'mt5_executions.json'), []);
  const insertAck = db.prepare(
    `INSERT OR IGNORE INTO execution_acks
     (id, signal_id, account_id, trade_id, ticket, symbol, order_type, requested_price, executed_price,
      stop_loss, take_profit, lot, status, comment, executed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  if (Array.isArray(legacyAcks) && legacyAcks.length > 0) {
    db.exec('BEGIN');
    for (const [idx, a] of legacyAcks.slice(-100).entries()) {
      const id = String(a.id || `ack_leg_${a.timestamp || now}_${idx}`);
      const r = insertAck.run(
        id,
        String(a.signalId || ''),
        primaryAccountId,
        String(a.tradeId || ''),
        Number(a.ticket || 0),
        String(a.symbol || 'XAUUSD'),
        String(a.orderType || ''),
        Number(a.requestedPrice || 0),
        Number(a.executedPrice || 0),
        Number(a.stopLoss || 0),
        Number(a.takeProfit || 0),
        Number(a.lot || 0),
        String(a.status || 'EXECUTED'),
        String(a.comment || ''),
        Number(a.timestamp || now)
      );
      if (Number(r.changes) > 0) summary.acksImported++;
    }
    db.exec('COMMIT');
  }

  return summary;
}

// Run directly via `npm run migrate`
const isMain = process.argv[1] && path.resolve(process.argv[1]).endsWith('migrateFromLegacy.ts');
if (isMain) {
  const db = getDb();
  const res = runLegacyMigration(db);
  console.log('[MIGRATION COMPLETE]', JSON.stringify(res, null, 2));
}
