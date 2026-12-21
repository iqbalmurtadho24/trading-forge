import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { PATEN_RULES } from '../config/patenRules.js';

const __dbDir = path.dirname(fileURLToPath(import.meta.url));

export type SqliteDB = DatabaseSync;

let dbInstance: SqliteDB | null = null;

export function hashPassword(password: string, salt?: string): string {
  const s = salt ?? crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, s, 32).toString('hex');
  return `${s}:${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  if (!stored.includes(':')) return password === stored;
  const [salt, hashHex] = stored.split(':');
  const derived = crypto.scryptSync(password, salt, 32).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(hashHex, 'hex'), Buffer.from(derived, 'hex'));
}

export function hashApiKey(rawKey: string): string {
  return crypto.createHash('sha256').update(rawKey.trim()).digest('hex');
}

export function extractCleanYear(entryDate?: string | null, entryTime?: number | null): number {
  if (entryDate) {
    const match = String(entryDate).match(/\b(20\d{2})\b/);
    if (match) return Number(match[1]);
  }
  if (entryTime && Number.isFinite(entryTime) && entryTime > 946684800) {
    const sec = entryTime > 1e11 ? Math.floor(entryTime / 1000) : entryTime;
    const y = new Date(sec * 1000).getUTCFullYear();
    if (y >= 2000 && y <= 2100) return y;
  }
  return new Date().getUTCFullYear();
}

export function resolveDbPath(): string {
  const envPath = process.env.DB_PATH;
  if (envPath) {
    return path.isAbsolute(envPath)
      ? envPath
      : path.resolve(process.cwd(), envPath);
  }
  return path.resolve(__dbDir, '../../../../data/trading-forge.sqlite');
}

export function initSchema(db: SqliteDB): void {
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      name TEXT NOT NULL,
      email TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL DEFAULT 'Administrator',
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mt_accounts (
      id TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      platform TEXT NOT NULL DEFAULT 'MT5',
      login INTEGER NOT NULL DEFAULT 0,
      broker TEXT NOT NULL DEFAULT 'MetaQuotes Ltd.',
      server TEXT NOT NULL DEFAULT 'MetaQuotes-Demo',
      currency TEXT NOT NULL DEFAULT 'USD',
      balance REAL NOT NULL DEFAULT 0,
      equity REAL NOT NULL DEFAULT 0,
      leverage INTEGER NOT NULL DEFAULT 100,
      magic_number INTEGER NOT NULL DEFAULT 777888,
      chart_symbol TEXT NOT NULL DEFAULT 'XAUUSD',
      timeframe TEXT NOT NULL DEFAULT '30m',
      digits INTEGER NOT NULL DEFAULT 2,
      bid REAL NOT NULL DEFAULT 0,
      ask REAL NOT NULL DEFAULT 0,
      execution_enabled INTEGER NOT NULL DEFAULT 1,
      recovery_enabled INTEGER NOT NULL DEFAULT 1,
      operation_mode TEXT NOT NULL DEFAULT 'NORMAL',
      status TEXT NOT NULL DEFAULT 'OFFLINE',
      positions_json TEXT NOT NULL DEFAULT '[]',
      orders_json TEXT NOT NULL DEFAULT '[]',
      last_heartbeat_at INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_mt_accounts_login_srv ON mt_accounts(login, server);

    CREATE TABLE IF NOT EXISTS api_keys (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES mt_accounts(id) ON DELETE CASCADE,
      key_hash TEXT UNIQUE NOT NULL,
      key_prefix TEXT NOT NULL,
      raw_key TEXT NOT NULL,
      is_legacy INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      last_used_at INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_api_keys_account ON api_keys(account_id);

    CREATE TABLE IF NOT EXISTS heartbeats (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id TEXT NOT NULL REFERENCES mt_accounts(id) ON DELETE CASCADE,
      bid REAL NOT NULL DEFAULT 0,
      ask REAL NOT NULL DEFAULT 0,
      balance REAL NOT NULL DEFAULT 0,
      equity REAL NOT NULL DEFAULT 0,
      positions_count INTEGER NOT NULL DEFAULT 0,
      orders_count INTEGER NOT NULL DEFAULT 0,
      terminal_build INTEGER NOT NULL DEFAULT 0,
      client_ip TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_heartbeats_acc_time ON heartbeats(account_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS broker_charts (
      account_id TEXT NOT NULL REFERENCES mt_accounts(id) ON DELETE CASCADE,
      symbol TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      time INTEGER NOT NULL,
      open REAL NOT NULL,
      high REAL NOT NULL,
      low REAL NOT NULL,
      close REAL NOT NULL,
      volume REAL NOT NULL DEFAULT 0,
      PRIMARY KEY (account_id, symbol, timeframe, time)
    );
    CREATE INDEX IF NOT EXISTS idx_broker_charts_lookup ON broker_charts(account_id, symbol, timeframe, time DESC);

    CREATE TABLE IF NOT EXISTS signals (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES mt_accounts(id) ON DELETE CASCADE,
      trade_id TEXT NOT NULL DEFAULT '',
      action TEXT NOT NULL DEFAULT 'ORDER_CREATE',
      order_type TEXT NOT NULL DEFAULT 'BUY_LIMIT',
      symbol TEXT NOT NULL DEFAULT 'XAUUSD',
      entry_price REAL NOT NULL DEFAULT 0,
      stop_loss REAL NOT NULL DEFAULT 0,
      take_profit REAL NOT NULL DEFAULT 0,
      lot REAL NOT NULL DEFAULT 0.01,
      ticket INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'QUEUED',
      is_recovery_helper INTEGER NOT NULL DEFAULT 0,
      expires_at INTEGER NOT NULL DEFAULT 0,
      note TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_signals_acc_status ON signals(account_id, status, created_at DESC);

    CREATE TABLE IF NOT EXISTS execution_acks (
      id TEXT PRIMARY KEY,
      signal_id TEXT NOT NULL DEFAULT '',
      account_id TEXT NOT NULL REFERENCES mt_accounts(id) ON DELETE CASCADE,
      trade_id TEXT NOT NULL DEFAULT '',
      ticket INTEGER NOT NULL DEFAULT 0,
      symbol TEXT NOT NULL DEFAULT 'XAUUSD',
      order_type TEXT NOT NULL DEFAULT '',
      requested_price REAL NOT NULL DEFAULT 0,
      executed_price REAL NOT NULL DEFAULT 0,
      stop_loss REAL NOT NULL DEFAULT 0,
      take_profit REAL NOT NULL DEFAULT 0,
      lot REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT '',
      comment TEXT NOT NULL DEFAULT '',
      executed_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_acks_acc_time ON execution_acks(account_id, executed_at DESC);

    CREATE TABLE IF NOT EXISTS trades (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES mt_accounts(id) ON DELETE CASCADE,
      trade_no INTEGER NOT NULL DEFAULT 0,
      symbol TEXT NOT NULL DEFAULT 'XAUUSD',
      type TEXT NOT NULL DEFAULT 'BUY',
      execution_type TEXT NOT NULL DEFAULT 'LIMIT',
      entry_price REAL NOT NULL DEFAULT 0,
      stop_loss REAL NOT NULL DEFAULT 0,
      take_profit REAL NOT NULL DEFAULT 0,
      entry_time INTEGER NOT NULL DEFAULT 0,
      entry_date TEXT NOT NULL DEFAULT '',
      exit_price REAL,
      exit_time INTEGER,
      exit_date TEXT,
      status TEXT NOT NULL DEFAULT 'OPEN',
      result TEXT NOT NULL DEFAULT 'OPEN',
      pips REAL NOT NULL DEFAULT 0,
      pnl REAL NOT NULL DEFAULT 0,
      lot REAL NOT NULL DEFAULT 1.9,
      timeframe TEXT NOT NULL DEFAULT '30m',
      snr_distance INTEGER NOT NULL DEFAULT 0,
      snr_lookback_bars INTEGER NOT NULL DEFAULT 1500,
      snr_level_name TEXT NOT NULL DEFAULT '',
      setup_name TEXT NOT NULL DEFAULT '',
      duration_formatted TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      year INTEGER NOT NULL DEFAULT 2026,
      data_json TEXT NOT NULL DEFAULT '{}',
      is_deleted INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_trades_acc_year ON trades(account_id, year, is_deleted);
    CREATE INDEX IF NOT EXISTS idx_trades_acc_time ON trades(account_id, entry_time DESC);

    CREATE TABLE IF NOT EXISTS backtest_runs (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES mt_accounts(id) ON DELETE CASCADE,
      symbol TEXT NOT NULL DEFAULT 'XAUUSD',
      timeframe TEXT NOT NULL DEFAULT '30m',
      mode TEXT NOT NULL DEFAULT 'VISUAL_CHART',
      bars_count INTEGER NOT NULL DEFAULT 0,
      initial_capital REAL NOT NULL DEFAULT 5000,
      lot_size REAL NOT NULL DEFAULT 1.9,
      params_json TEXT NOT NULL DEFAULT '{}',
      metrics_json TEXT NOT NULL DEFAULT '{}',
      equity_curve_json TEXT NOT NULL DEFAULT '[]',
      duration_ms INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notification_channels (
      id TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      label TEXT NOT NULL,
      target TEXT NOT NULL DEFAULT '',
      credentials_json TEXT NOT NULL DEFAULT '{}',
      is_enabled INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS account_notification_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id TEXT NOT NULL REFERENCES mt_accounts(id) ON DELETE CASCADE,
      channel_id TEXT NOT NULL REFERENCES notification_channels(id) ON DELETE CASCADE,
      event_type TEXT NOT NULL,
      is_enabled INTEGER NOT NULL DEFAULT 1,
      UNIQUE (account_id, channel_id, event_type)
    );

    CREATE TABLE IF NOT EXISTS system_settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS internal_charts (
      symbol TEXT NOT NULL,
      timeframe TEXT NOT NULL DEFAULT '1h',
      time INTEGER NOT NULL,
      open REAL NOT NULL,
      high REAL NOT NULL,
      low REAL NOT NULL,
      close REAL NOT NULL,
      volume REAL NOT NULL DEFAULT 0,
      source TEXT NOT NULL DEFAULT 'INTERNET_IMPORT',
      PRIMARY KEY (symbol, timeframe, time)
    );
    CREATE INDEX IF NOT EXISTS idx_internal_charts_lookup ON internal_charts(symbol, timeframe, time DESC);

    CREATE TABLE IF NOT EXISTS internal_chart_meta (
      symbol TEXT NOT NULL,
      timeframe TEXT NOT NULL DEFAULT '1h',
      source_label TEXT NOT NULL DEFAULT '',
      bars_count INTEGER NOT NULL DEFAULT 0,
      first_time INTEGER NOT NULL DEFAULT 0,
      last_time INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (symbol, timeframe)
    );
  `);

  // Safe migration: tambahkan kolom chart_source pada mt_accounts jika belum ada
  const accCols = db.prepare("PRAGMA table_info('mt_accounts')").all() as Array<{ name: string }>;
  if (!accCols.some((c) => c.name === 'chart_source')) {
    db.exec("ALTER TABLE mt_accounts ADD COLUMN chart_source TEXT NOT NULL DEFAULT 'BROKER';");
  }

  const now = Math.floor(Date.now() / 1000);

  // Seed akun workspace internal (selalu siap dipakai backtest & open posisi meski 0 akun MT4/MT5 terkoneksi!)
  db.prepare(
    `INSERT OR IGNORE INTO mt_accounts
     (id, label, platform, login, broker, server, currency, balance, equity, leverage, magic_number,
      chart_symbol, timeframe, digits, bid, ask, execution_enabled, recovery_enabled, operation_mode,
      status, positions_json, orders_json, last_heartbeat_at, created_at, chart_source)
     VALUES ('acc_internal_sim', 'Mode Internal (Database Chart)', 'INTERNAL', 0, 'TradingForge Internal DB', 'Internal-History-H1', 'USD',
             100000, 100000, 100, 777888, 'XAUUSD', '1h', 2, 0, 0, 1, 0, 'NORMAL', 'INTERNAL', '[]', '[]', 0, ?, 'DATABASE')`
  ).run(now);

  // Seed default admin user if empty
  const userCount = (db.prepare('SELECT COUNT(*) as c FROM users').get() as { c: number }).c;
  if (userCount === 0) {
    db.prepare(
      'INSERT INTO users (id, username, password_hash, name, email, role, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run('usr_admin_1', 'admintf', hashPassword('admin1234'), 'Administrator TradingForge', 'admin@tradingforge.id', 'Administrator', now);
  }

  // Seed default global system settings
  const upsertSetting = db.prepare(
    'INSERT OR IGNORE INTO system_settings (key, value_json, updated_at) VALUES (?, ?, ?)'
  );
  upsertSetting.run('global_kill_switch', JSON.stringify({ paused: false, reason: '' }), now);
  upsertSetting.run('paten_rules', JSON.stringify(PATEN_RULES), now);
  upsertSetting.run('stale_threshold_sec', JSON.stringify(Number(process.env.STALE_HEARTBEAT_SEC || 120)), now);
}

export function getDb(customPath?: string): SqliteDB {
  if (customPath) {
    if (customPath !== ':memory:') {
      fs.mkdirSync(path.dirname(customPath), { recursive: true });
    }
    const isolated = new DatabaseSync(customPath);
    initSchema(isolated);
    return isolated;
  }
  if (!dbInstance) {
    const file = resolveDbPath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    dbInstance = new DatabaseSync(file);
    initSchema(dbInstance);
  }
  return dbInstance;
}

export function getSetting<T>(db: SqliteDB, key: string, fallback: T): T {
  const row = db.prepare('SELECT value_json FROM system_settings WHERE key = ?').get(key) as
    | { value_json: string }
    | undefined;
  if (!row) return fallback;
  try {
    return JSON.parse(row.value_json) as T;
  } catch {
    return fallback;
  }
}

export function setSetting(db: SqliteDB, key: string, value: unknown): void {
  const now = Math.floor(Date.now() / 1000);
  db.prepare(
    'INSERT OR REPLACE INTO system_settings (key, value_json, updated_at) VALUES (?, ?, ?)'
  ).run(key, JSON.stringify(value), now);
}
