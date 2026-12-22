import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import cron from 'node-cron';
import { getDb, getSetting, type SqliteDB } from './db/index.js';
import { registerEaRoutes } from './routes/eaRoutes.js';
import { registerApiRoutes } from './routes/apiRoutes.js';
import {
  dispatchAccountNotification,
  formatOrderNotification,
  migrateLegacyNotificationRules,
} from './engine/notifications.js';
import { autoUpdateInternalChartsFromInternet } from './engine/chartAutoSync.js';
import { runLiveAutoEntryForAllOnlineAccounts } from './engine/liveStrategyRunner.js';
import { pollInternalRealtimeFeed } from './engine/internalLiveFeed.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface ServerOptions {
  db?: SqliteDB;
  enableCron?: boolean;
  webDir?: string;
}

export async function buildServer(opts: ServerOptions = {}): Promise<FastifyInstance> {
  const db = opts.db ?? getDb();
  const app = Fastify({ logger: false, bodyLimit: 30 * 1024 * 1024 });

  // Izinkan DELETE/POST dengan header application/json meski body kosong (mencegah HTTP 400 Bad Request)
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    const raw = typeof body === 'string' ? body.trim() : '';
    if (!raw) {
      done(null, {});
      return;
    }
    try {
      done(null, JSON.parse(raw));
    } catch (err) {
      done(err as Error, undefined);
    }
  });

  await app.register(cors, { origin: true, credentials: true });

  // Migrasi aturan notifikasi lama -> 6 event baku order
  migrateLegacyNotificationRules(db);

  // Register EA MT4/MT5 (v1 + legacy /api.php adapter) and Dashboard SPA APIs
  registerEaRoutes(app, db);
  registerApiRoutes(app, db);

  // Serve Standalone SPA Frontend from /apps/web
  const webDir = opts.webDir ?? path.resolve(__dirname, '../../web');
  if (fs.existsSync(webDir)) {
    await app.register(fastifyStatic, {
      root: webDir,
      prefix: '/',
      index: ['index.html'],
    });
  }

  // Background Cron Workers (independent of browser!)
  if (opts.enableCron !== false) {
    // 1. Stale Heartbeat Monitor & Pending Signal Auto-Expire (every 30s)
    const task = cron.schedule('*/30 * * * * *', () => {
      const now = Math.floor(Date.now() / 1000);
      const staleSec = getSetting<number>(db, 'stale_threshold_sec', 120);

      // Detect accounts transitioning ONLINE -> STALE (status diperbarui tanpa spam notifikasi non-order)
      const goingStale = db
        .prepare(`SELECT id FROM mt_accounts WHERE status = 'ONLINE' AND last_heartbeat_at > 0 AND (? - last_heartbeat_at) > ?`)
        .all(now, staleSec) as Array<{ id: string }>;

      for (const acc of goingStale) {
        db.prepare(`UPDATE mt_accounts SET status = 'STALE' WHERE id = ?`).run(acc.id);
      }

      // Auto-expire pending signals past expires_at (24h LIMIT stale filter) + kirim notifikasi ORDER_EXPIRED per akun
      const expiringSignals = db
        .prepare(
          `SELECT s.id, s.account_id, s.symbol, s.order_type, s.entry_price, s.stop_loss, s.take_profit,
                  s.lot, s.ticket, s.created_at, s.expires_at,
                  a.equity, a.balance, a.broker, a.server, a.platform, a.login
           FROM signals s
           JOIN mt_accounts a ON a.id = s.account_id
           WHERE s.action = 'ORDER_CREATE' AND s.status IN ('QUEUED', 'DISPATCHED')
             AND s.expires_at > 0 AND s.expires_at <= ?`
        )
        .all(now) as Array<Record<string, any>>;

      if (expiringSignals.length > 0) {
        db.prepare(
          `UPDATE signals SET status = 'EXPIRED', updated_at = ?
           WHERE status IN ('QUEUED', 'DISPATCHED') AND expires_at > 0 AND expires_at <= ?`
        ).run(now, now);

        for (const s of expiringSignals) {
          const expHrs = s.created_at && s.expires_at > s.created_at
            ? Math.max(1, Math.round((Number(s.expires_at) - Number(s.created_at)) / 3600))
            : 24;
          const msg = formatOrderNotification({
            eventType: 'ORDER_EXPIRED',
            symbol: String(s.symbol || 'XAUUSD'),
            orderType: String(s.order_type || 'BUY_LIMIT'),
            entryPrice: Number(s.entry_price || 0),
            stopLoss: Number(s.stop_loss || 0),
            takeProfit: Number(s.take_profit || 0),
            lot: Number(s.lot || 0.01),
            equity: Number(s.equity || s.balance || 0),
            broker: String(s.broker || 'MetaQuotes Ltd.'),
            server: String(s.server || '-'),
            platform: String(s.platform || 'MT5'),
            login: Number(s.login || 0),
            ticket: Number(s.ticket || 0),
            timestampSec: now,
            expiredHours: expHrs,
            expiresAtSec: Number(s.expires_at || now),
          });
          void dispatchAccountNotification(db, String(s.account_id), 'ORDER_EXPIRED', msg);
        }
      }

      // Prune old heartbeat logs (> 24h) to keep SQLite compact
      db.prepare('DELETE FROM heartbeats WHERE created_at < ?').run(now - 86400);

      // Evaluasi Live Auto-Entry Opsi E3 pada candle H1 baru tutup (100% independen dari browser!)
      void runLiveAutoEntryForAllOnlineAccounts(db).catch(() => {});
    });

    // 2. Auto-Update Database Chart Internal setiap jam (menit :02) agar candle H1 terus bertambah otomatis meski tanpa broker aktif
    const hourlyChartSyncTask = cron.schedule('2 * * * *', () => {
      void autoUpdateInternalChartsFromInternet(db).catch(() => {});
    });

    // 3. Realtime Live Spot Feed + Virtual Execution & F6-B Auto-Entry untuk Internal Chart (tiap 4 detik, aktif 24/7 meski 0 akun MT4/MT5!)
    void pollInternalRealtimeFeed(db).catch(() => {});
    const internalLiveInterval = setInterval(() => {
      void pollInternalRealtimeFeed(db).catch(() => {});
    }, 4000);

    app.addHook('onClose', async () => {
      task.stop();
      hourlyChartSyncTask.stop();
      clearInterval(internalLiveInterval);
    });
  }

  return app;
}

const isMain = process.argv[1] && (
  path.resolve(process.argv[1]).endsWith('server.ts') ||
  path.resolve(process.argv[1]).endsWith('server.js')
);

if (isMain) {
  const port = Number(process.env.PORT || 8000);
  const host = process.env.HOST || '0.0.0.0';
  const app = await buildServer();
  await app.listen({ port, host });
  console.log(`[TradingForge v4 Standalone] Listening on http://127.0.0.1:${port}`);
}
