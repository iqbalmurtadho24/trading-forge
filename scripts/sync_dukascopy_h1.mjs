#!/usr/bin/env node
/**
 * TradingForge v4 — Dukascopy Swiss Bank H1 Historical Importer (dukascopy-node)
 * Mengunduh data resmi https://www.dukascopy-node.app/instrument/xauusd (mulai 5 Mei 2003)
 * langsung ke SQLite internal_charts (data/trading-forge.sqlite).
 *
 * Contoh pemakaian (terbaik dijalankan di VPS / jaringan tanpa blokir ISP):
 *   node scripts/sync_dukascopy_h1.mjs xauusd 2003-05-05
 *   node scripts/sync_dukascopy_h1.mjs eurusd 2010-01-01 2026-12-31
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { getHistoricalRates } = require(path.resolve(__dirname, '../apps/api/node_modules/dukascopy-node'));

const instrument = String(process.argv[2] || 'xauusd').toLowerCase();
const symbol = instrument.toUpperCase();
const fromStr = process.argv[3] || '2003-05-05';
const toStr = process.argv[4] || new Date().toISOString().slice(0, 10);
const dbPath = process.env.DB_PATH || path.resolve(__dirname, '../data/trading-forge.sqlite');

console.log(`[Dukascopy H1] Mengunduh ${symbol} (${instrument}) H1: ${fromStr} -> ${toStr}`);
console.log(`[Dukascopy H1] Target SQLite: ${dbPath}`);

const data = await getHistoricalRates({
  instrument,
  dates: { from: new Date(fromStr), to: new Date(toStr) },
  timeframe: 'h1',
  format: 'json',
  volumes: true,
  batchSize: 10,
  pauseBetweenBatchesMs: 500,
  retryCount: 3,
});

const db = new DatabaseSync(dbPath);
db.exec('PRAGMA busy_timeout = 10000;');
const sourceLabel = `Dukascopy Swiss Bank H1 (${instrument})`;
const stmt = db.prepare(`
  INSERT OR REPLACE INTO internal_charts (symbol, timeframe, time, open, high, low, close, volume, source)
  VALUES (?, '1h', ?, ?, ?, ?, ?, ?, ?)
`);

let inserted = 0;
db.exec('BEGIN');
for (const r of data || []) {
  const ts = Number(r.timestamp) > 1e11 ? Math.floor(Number(r.timestamp) / 1000) : Math.floor(Number(r.timestamp));
  const o = Number(r.open), h = Number(r.high), l = Number(r.low), c = Number(r.close);
  if (!ts || o <= 0 || c <= 0) continue;
  stmt.run(symbol, ts, Number(o.toFixed(4)), Number(Math.max(h, o, c).toFixed(4)), Number(Math.min(l, o, c).toFixed(4)), Number(c.toFixed(4)), Number(r.volume || 0), sourceLabel);
  inserted++;
}
const stat = db.prepare("SELECT COUNT(*) as c, MIN(time) as mn, MAX(time) as mx FROM internal_charts WHERE symbol = ? AND timeframe = '1h'").get(symbol);
db.prepare(`
  INSERT INTO internal_chart_meta (symbol, timeframe, source_label, bars_count, first_time, last_time, updated_at)
  VALUES (?, '1h', ?, ?, ?, ?, ?)
  ON CONFLICT(symbol, timeframe) DO UPDATE SET
    source_label = excluded.source_label,
    bars_count = excluded.bars_count,
    first_time = excluded.first_time,
    last_time = excluded.last_time,
    updated_at = excluded.updated_at
`).run(symbol, sourceLabel, stat.c, stat.mn, stat.mx, Math.floor(Date.now() / 1000));
db.exec('COMMIT');

console.log(`[OK] ${inserted} bar Dukascopy H1 disimpan! Total ${symbol} di DB: ${stat.c} bar (${new Date(stat.mn * 1000).toISOString()} -> ${new Date(stat.mx * 1000).toISOString()})`);
