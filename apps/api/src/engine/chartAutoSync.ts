import type { SqliteDB } from '../db/index.js';

export interface LiveCandleInput {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

/**
 * Normalisasi simbol broker (mis. XAUUSDm, XAUUSD.c, XAUUSD.i, GOLD) -> XAUUSD
 */
export function normalizeChartSymbol(rawSymbol: string): string {
  const s = String(rawSymbol || 'XAUUSD').toUpperCase().trim();
  if (s === 'GOLD' || s.startsWith('GOLD.') || s.startsWith('XAUUSD')) return 'XAUUSD';
  if (s === 'SILVER' || s.startsWith('XAGUSD')) return 'XAGUSD';
  const cleaned = s.replace(/[._-](M|C|I|PRO|ECN|RAW|STD|MICRO|CENT)$/i, '').replace(/[^A-Z0-9]/g, '');
  if (cleaned.length >= 6 && /^[A-Z]{6}/.test(cleaned)) {
    return cleaned.slice(0, 6);
  }
  return cleaned || 'XAUUSD';
}

function refreshInternalMeta(db: SqliteDB, symbol: string, timeframe: string, defaultSourceLabel: string) {
  const stat = db
    .prepare(
      'SELECT COUNT(*) as c, COALESCE(MIN(time), 0) as mn, COALESCE(MAX(time), 0) as mx FROM internal_charts WHERE symbol = ? AND timeframe = ?'
    )
    .get(symbol, timeframe) as { c: number; mn: number; mx: number };
  if (stat.c <= 0) return;

  const existing = db
    .prepare('SELECT source_label FROM internal_chart_meta WHERE symbol = ? AND timeframe = ?')
    .get(symbol, timeframe) as { source_label: string } | undefined;

  const now = Math.floor(Date.now() / 1000);
  db.prepare(
    `INSERT INTO internal_chart_meta (symbol, timeframe, source_label, bars_count, first_time, last_time, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(symbol, timeframe) DO UPDATE SET
       bars_count = excluded.bars_count,
       first_time = excluded.first_time,
       last_time = excluded.last_time,
       updated_at = excluded.updated_at`
  ).run(
    symbol,
    timeframe,
    existing?.source_label || defaultSourceLabel,
    stat.c,
    stat.mn,
    stat.mx,
    now
  );
}

/**
 * Sinkronisasi otomatis candle live H1 dari feed broker ke Database Chart Internal (internal_charts).
 * Data candle internal akan selalu ikut bertambah & terupdate secara real-time mengikuti pergerakan market.
 */
export function appendLiveCandleToInternalChart(
  db: SqliteDB,
  rawSymbol: string,
  timeframe: string,
  candle: LiveCandleInput,
  sourceTag = 'Live Auto-Update'
): boolean {
  if (timeframe !== '1h') return false;
  const t = Number(candle.time);
  const o = Number(candle.open);
  const c = Number(candle.close);
  if (!Number.isFinite(t) || t <= 0 || !Number.isFinite(o) || !Number.isFinite(c) || o <= 0 || c <= 0) {
    return false;
  }

  const symbol = normalizeChartSymbol(rawSymbol);
  const h = Math.max(Number(candle.high) || o, o, c);
  const l = Math.min(Number(candle.low) || o, o, c);
  if (l <= 0) return false;

  const lastMeta = db
    .prepare('SELECT last_time, bars_count FROM internal_chart_meta WHERE symbol = ? AND timeframe = ?')
    .get(symbol, timeframe) as { last_time: number; bars_count: number } | undefined;

  // Hanya update jika bar baru (>= last_time) atau pair belum ada meta-nya
  if (lastMeta && t < lastMeta.last_time) return false;

  const isNewBar = !lastMeta || t > lastMeta.last_time;
  db.prepare(
    `INSERT OR REPLACE INTO internal_charts (symbol, timeframe, time, open, high, low, close, volume, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    symbol,
    timeframe,
    t,
    Number(o.toFixed(4)),
    Number(h.toFixed(4)),
    Number(l.toFixed(4)),
    Number(c.toFixed(4)),
    Number(candle.volume || 0),
    sourceTag
  );

  // Update metadata ringkas O(1) tanpa COUNT(*) penuh setiap tick
  const now = Math.floor(Date.now() / 1000);
  if (lastMeta) {
    db.prepare(
      `UPDATE internal_chart_meta
       SET bars_count = ?, last_time = ?, updated_at = ?
       WHERE symbol = ? AND timeframe = ?`
    ).run(isNewBar ? lastMeta.bars_count + 1 : lastMeta.bars_count, t, now, symbol, timeframe);
  } else {
    refreshInternalMeta(db, symbol, timeframe, sourceTag);
  }

  return true;
}

/**
 * Update tick bid terakhir ke bar H1 berjalan pada internal_charts (ketika heartbeat hanya mengirim bid/barTime).
 */
export function updateInternalChartWithBid(
  db: SqliteDB,
  rawSymbol: string,
  timeframe: string,
  bid: number,
  barTime?: number
): boolean {
  if (timeframe !== '1h' || !Number.isFinite(bid) || bid <= 0) return false;
  const symbol = normalizeChartSymbol(rawSymbol);
  const lastBar = db
    .prepare('SELECT time, open, high, low, close, volume FROM internal_charts WHERE symbol = ? AND timeframe = ? ORDER BY time DESC LIMIT 1')
    .get(symbol, timeframe) as { time: number; open: number; high: number; low: number; close: number; volume: number } | undefined;

  if (!lastBar) return false;

  const bt = Number(barTime || 0);
  if (bt > lastBar.time) {
    return appendLiveCandleToInternalChart(
      db,
      symbol,
      timeframe,
      { time: bt, open: bid, high: bid, low: bid, close: bid, volume: 1 },
      'Live Auto-Update'
    );
  }

  const nextHigh = Math.max(Number(lastBar.high), bid);
  const nextLow = Math.min(Number(lastBar.low), bid);
  db.prepare(
    `UPDATE internal_charts SET high = ?, low = ?, close = ? WHERE symbol = ? AND timeframe = ? AND time = ?`
  ).run(Number(nextHigh.toFixed(4)), Number(nextLow.toFixed(4)), Number(bid.toFixed(4)), symbol, timeframe, lastBar.time);
  return true;
}

/**
 * Append batch candle terbaru (mis. dari sync MT4/MT5) ke internal_charts hanya untuk bar >= last_time agar history lama tetap murni.
 */
export function appendBatchCandlesToInternalChart(
  db: SqliteDB,
  rawSymbol: string,
  timeframe: string,
  candles: LiveCandleInput[],
  sourceTag = 'Live Broker Auto-Sync'
): number {
  if (timeframe !== '1h' || !Array.isArray(candles) || candles.length === 0) return 0;
  const symbol = normalizeChartSymbol(rawSymbol);
  const lastMeta = db
    .prepare('SELECT last_time FROM internal_chart_meta WHERE symbol = ? AND timeframe = ?')
    .get(symbol, timeframe) as { last_time: number } | undefined;

  const minTime = lastMeta?.last_time ?? 0;
  const fresh = candles.filter((c) => Number(c.time) >= minTime && Number(c.open) > 0 && Number(c.close) > 0);
  if (fresh.length === 0) return 0;

  const stmt = db.prepare(
    `INSERT OR REPLACE INTO internal_charts (symbol, timeframe, time, open, high, low, close, volume, source)
     VALUES (?, '1h', ?, ?, ?, ?, ?, ?, ?)`
  );

  db.exec('BEGIN');
  let added = 0;
  try {
    for (const c of fresh) {
      const o = Number(c.open);
      const cl = Number(c.close);
      const hi = Math.max(Number(c.high) || o, o, cl);
      const lo = Math.min(Number(c.low) || o, o, cl);
      if (lo <= 0) continue;
      stmt.run(symbol, Number(c.time), Number(o.toFixed(4)), Number(hi.toFixed(4)), Number(lo.toFixed(4)), Number(cl.toFixed(4)), Number(c.volume || 0), sourceTag);
      added++;
    }
    db.exec('COMMIT');
  } catch {
    db.exec('ROLLBACK');
    return 0;
  }

  if (added > 0) {
    refreshInternalMeta(db, symbol, timeframe, sourceTag);
  }
  return added;
}

const DUKA_MAP: Record<string, string> = {
  XAUUSD: 'xauusd',
  XAGUSD: 'xagusd',
  EURUSD: 'eurusd',
  GBPUSD: 'gbpusd',
  USDJPY: 'usdjpy',
  AUDUSD: 'audusd',
  USDCAD: 'usdcad',
  USDCHF: 'usdchf',
  BTCUSD: 'btcusd',
  ETHUSD: 'ethusd',
};

const YAHOO_MAP: Record<string, string> = {
  XAUUSD: 'GC=F',
  XAGUSD: 'SI=F',
  EURUSD: 'EURUSD=X',
  GBPUSD: 'GBPUSD=X',
  USDJPY: 'JPY=X',
  AUDUSD: 'AUDUSD=X',
  USDCAD: 'CAD=X',
  BTCUSD: 'BTC-USD',
  ETHUSD: 'ETH-USD',
};

/**
 * Worker latar belakang setiap jam: mengambil bar H1 terbaru dari Dukascopy (atau fallback Yahoo Finance)
 * sehingga Database Chart Internal selalu bertambah otomatis meskipun tidak ada akun MT4/MT5 yang aktif.
 */
export async function autoUpdateInternalChartsFromInternet(db: SqliteDB): Promise<{ updatedPairs: number; appendedBars: number }> {
  const pairs = db
    .prepare("SELECT symbol, last_time FROM internal_chart_meta WHERE timeframe = '1h'")
    .all() as Array<{ symbol: string; last_time: number }>;

  let updatedPairs = 0;
  let appendedBars = 0;

  for (const p of pairs) {
    const symbol = String(p.symbol).toUpperCase();
    const minTime = Number(p.last_time || 0);
    let fetched: LiveCandleInput[] = [];
    let srcLabel = 'Auto-Sync Internet';

    // 1. Coba Dukascopy (tick-exact spot feed, 3 hari terakhir)
    const instrument = DUKA_MAP[symbol];
    if (instrument) {
      try {
        const dukaMod = (await import('dukascopy-node')) as any;
        const getHistoricalRates = dukaMod.getHistoricalRates || dukaMod.default?.getHistoricalRates;
        const toDate = new Date();
        const fromDate = new Date(toDate.getTime() - 4 * 24 * 3600 * 1000);
        const data = await getHistoricalRates({
          instrument,
          dates: { from: fromDate, to: toDate },
          timeframe: 'h1',
          format: 'json',
          volumes: true,
          batchSize: 4,
          pauseBetweenBatchesMs: 300,
          retryCount: 1,
        });
        if (Array.isArray(data) && data.length > 0) {
          fetched = data.map((r: any) => ({
            time: Number(r.timestamp ?? r.time) > 1e11 ? Math.floor(Number(r.timestamp ?? r.time) / 1000) : Math.floor(Number(r.timestamp ?? r.time)),
            open: Number(r.open),
            high: Number(r.high),
            low: Number(r.low),
            close: Number(r.close),
            volume: Number(r.volume || 0),
          }));
          srcLabel = `Dukascopy Auto-Sync (${instrument})`;
        }
      } catch {
        // Fallback senyap ke Yahoo Finance jika ISP lokal memblokir datafeed.dukascopy.com
      }
    }

    // 2. Fallback Yahoo Finance (5 hari terakhir, sangat ringan)
    if (fetched.length === 0) {
      const yTicker = YAHOO_MAP[symbol] || `${symbol}=X`;
      try {
        const resp = await fetch(
          `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yTicker)}?interval=1h&range=5d`,
          { headers: { 'User-Agent': 'Mozilla/5.0 TradingForge/4.0' } }
        );
        if (resp.ok) {
          const data = (await resp.json()) as Record<string, any>;
          const res = data?.chart?.result?.[0];
          const tsArr: number[] = res?.timestamp || [];
          const q = res?.indicators?.quote?.[0] || {};
          for (let i = 0; i < tsArr.length; i++) {
            const o = Number(q.open?.[i]);
            const cl = Number(q.close?.[i]);
            if (!tsArr[i] || !Number.isFinite(o) || !Number.isFinite(cl) || o <= 0 || cl <= 0) continue;
            fetched.push({
              time: Number(tsArr[i]),
              open: o,
              high: Number(q.high?.[i] ?? o),
              low: Number(q.low?.[i] ?? o),
              close: cl,
              volume: Number(q.volume?.[i] ?? 0),
            });
          }
          srcLabel = `Yahoo Finance Auto-Sync (${yTicker})`;
        }
      } catch {
        // Abaikan jika offline sementara; akan dicoba lagi di jam berikutnya
      }
    }

    const newer = fetched.filter((c) => c.time >= minTime && c.open > 0 && c.close > 0);
    if (newer.length > 0) {
      const n = appendBatchCandlesToInternalChart(db, symbol, '1h', newer, srcLabel);
      if (n > 0) {
        updatedPairs++;
        appendedBars += n;
      }
    }
  }

  return { updatedPairs, appendedBars };
}
