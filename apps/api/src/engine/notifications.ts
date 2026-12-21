import type { SqliteDB } from '../db/index.js';
import { ALL_NOTIFICATION_EVENTS, PATEN_RULES, type NotificationEventType } from '../config/patenRules.js';

export interface NotificationChannelRow {
  id: string;
  provider: 'WHATSAPP' | 'TELEGRAM';
  label: string;
  target: string;
  credentials_json: string;
  is_enabled: number;
}

export interface DispatchResult {
  channelId: string;
  provider: string;
  label: string;
  sent: boolean;
  error?: string;
}

export interface OrderNotificationPayload {
  eventType: NotificationEventType;
  symbol: string;
  orderType: string;
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  lot: number;
  equity: number;
  broker: string;
  server?: string;
  platform: string;
  login: number | string;
  ticket?: number;
  timestampSec?: number;
  expiredHours?: number;
  expiresAtSec?: number;
}

const DAYS_ID = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const MONTHS_ID = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

const STATUS_BADGE: Record<NotificationEventType, string> = {
  PENDING_ORDER: '⏳ PENDING ORDER',
  ORDER_ACTIVE: '🟢 ORDER AKTIF / RUNNING',
  ORDER_TP: '🎯 ORDER KENA TP',
  ORDER_SL: '🛡️ ORDER KENA SL',
  ORDER_EXPIRED: '⌛ ORDER EXPIRED',
  ORDER_CANCEL: '❌ ORDER CANCEL MANUAL',
};

/**
 * Format timestamp unix (detik) ke waktu WIB (UTC+7): "Senin, 22 Des 2026 • 01:15 WIB"
 */
export function formatWibDateTime(unixSec?: number): string {
  const sec = unixSec && Number.isFinite(unixSec) && unixSec > 0 ? unixSec : Math.floor(Date.now() / 1000);
  const wib = new Date((sec + 7 * 3600) * 1000);
  const day = DAYS_ID[wib.getUTCDay()] || 'Senin';
  const dd = String(wib.getUTCDate()).padStart(2, '0');
  const mo = MONTHS_ID[wib.getUTCMonth()] || 'Jan';
  const yyyy = wib.getUTCFullYear();
  const hh = String(wib.getUTCHours()).padStart(2, '0');
  const mm = String(wib.getUTCMinutes()).padStart(2, '0');
  return `${day}, ${dd} ${mo} ${yyyy} • ${hh}:${mm} WIB`;
}

/**
 * Harga XAUUSD wajib titik desimal dan TEPAT 2 angka setelah titik (contoh: 3641.39)
 */
export function fmtPriceDot2(val: number): string {
  const n = Number(val);
  return Number.isFinite(n) ? n.toFixed(2) : '0.00';
}

function fmtMoneyDot2(val: number): string {
  const n = Number(val);
  if (!Number.isFinite(n)) return '0.00';
  return Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function normalizeOrderLabel(rawType: string): string {
  const up = String(rawType || 'BUY_LIMIT').toUpperCase().replace(/_/g, ' ').trim();
  if (up.includes('SELL')) return up.includes('LIMIT') ? 'SELL LIMIT' : 'SELL';
  if (up.includes('BUY')) return up.includes('LIMIT') ? 'BUY LIMIT' : 'BUY';
  return up || 'BUY LIMIT';
}

/**
 * Format pesan notifikasi WhatsApp / Telegram ringkas, rapi, mudah dibaca di HP.
 * Memuat seluruh data wajib: nama aplikasi, hari/tanggal/waktu WIB, garis batas,
 * status order, pair, BUY/SELL LIMIT, harga Entry/SL/TP (titik + 2 desimal),
 * jam & tanggal expired, lot, RR, % risiko, proyeksi untung/rugi ($),
 * equity terupdate, broker, dan ID akun MetaTrader.
 */
export function formatOrderNotification(p: OrderNotificationPayload): string {
  const nowSec = p.timestampSec && p.timestampSec > 0 ? p.timestampSec : Math.floor(Date.now() / 1000);
  const entry = Number(p.entryPrice || 0);
  const sl = Number(p.stopLoss || 0);
  const tp = Number(p.takeProfit || 0);
  const lot = Math.max(0.01, Number(p.lot || 0.01));
  const equity = Math.max(0, Number(p.equity || 0));

  const riskDist = entry > 0 && sl > 0 ? Math.abs(entry - sl) : 0;
  const rewardDist = entry > 0 && tp > 0 ? Math.abs(tp - entry) : 0;
  const riskPips = Math.round(riskDist * 10);
  const rewardPips = Math.round(rewardDist * 10);

  // XAUUSD standard contract: 1.00 lot = $10 per pip ($100 per $1.00 price move)
  const riskUsd = riskPips * 10 * lot;
  const profitUsd = rewardPips * 10 * lot;
  const rrVal = riskDist > 0 && rewardDist > 0 ? rewardDist / riskDist : 0;
  const rrText = rrVal > 0 ? `1:${rrVal.toFixed(2)}` : '-';
  const riskPct = equity > 0 && riskUsd > 0 ? (riskUsd / equity) * 100 : 0;

  const expHours = Number(p.expiredHours ?? PATEN_RULES.staleLimitHours);
  const expAtSec = p.expiresAtSec && p.expiresAtSec > 0 ? p.expiresAtSec : nowSec + expHours * 3600;
  const statusLabel = STATUS_BADGE[p.eventType] || p.eventType;
  const orderLabel = normalizeOrderLabel(p.orderType);
  const ticketSuffix = p.ticket && Number(p.ticket) > 0 ? ` (#${p.ticket})` : '';

  const lines = [
    '*TRADINGFORGE*',
    formatWibDateTime(nowSec),
    '━━━━━━━━━━━━━━━━━━━━',
    `Status : *${statusLabel}*`,
    `Pair   : *${String(p.symbol || 'XAUUSD').toUpperCase()}*`,
    `Order  : *${orderLabel}*${ticketSuffix}`,
    '',
    `Entry  : *${fmtPriceDot2(entry)}*`,
    `SL     : ${fmtPriceDot2(sl)} (-${riskPips}p)`,
    `TP     : ${fmtPriceDot2(tp)} (+${rewardPips}p)`,
    `Exp    : ${expHours} Jam (${formatWibDateTime(expAtSec)})`,
    '',
    `Lot    : *${lot.toFixed(2)} Lot*`,
    `R:R    : *${rrText}*`,
    `Risiko : ${riskPct.toFixed(2)}%`,
    `Untung : *+$${fmtMoneyDot2(profitUsd)}*`,
    `Rugi   : -$${fmtMoneyDot2(riskUsd)}`,
    '━━━━━━━━━━━━━━━━━━━━',
    `Equity : *$${fmtMoneyDot2(equity)}*`,
    `Broker : ${String(p.broker || 'MetaQuotes Ltd.').trim()}`,
    `Server : ${String(p.server || '-').trim()}`,
    `Akun   : ${String(p.platform || 'MT5').toUpperCase()} #${p.login || '-'}`,
  ];

  return lines.join('\n');
}

function waToTelegramHtml(msg: string): string {
  const escaped = msg.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return escaped.replace(/\*([^*\n]+)\*/g, '<b>$1</b>');
}

/**
 * Migrasi otomatis aturan notifikasi lama -> 6 event baku order
 */
export function migrateLegacyNotificationRules(db: SqliteDB): void {
  try {
    const oldRows = db
      .prepare('SELECT account_id, channel_id, event_type, is_enabled FROM account_notification_rules')
      .all() as Array<{ account_id: string; channel_id: string; event_type: string; is_enabled: number }>;

    const upsert = db.prepare(
      `INSERT INTO account_notification_rules (account_id, channel_id, event_type, is_enabled)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(account_id, channel_id, event_type) DO UPDATE SET is_enabled = MAX(is_enabled, excluded.is_enabled)`
    );

    for (const r of oldRows) {
      if (r.event_type === 'OPEN_ORDER') {
        upsert.run(r.account_id, r.channel_id, 'PENDING_ORDER', r.is_enabled);
      } else if (r.event_type === 'FILLED') {
        upsert.run(r.account_id, r.channel_id, 'ORDER_ACTIVE', r.is_enabled);
      } else if (r.event_type === 'SL_TP_HIT') {
        upsert.run(r.account_id, r.channel_id, 'ORDER_TP', r.is_enabled);
        upsert.run(r.account_id, r.channel_id, 'ORDER_SL', r.is_enabled);
      }
    }

    db.prepare(
      `DELETE FROM account_notification_rules
       WHERE event_type NOT IN ('PENDING_ORDER','ORDER_ACTIVE','ORDER_TP','ORDER_SL','ORDER_EXPIRED','ORDER_CANCEL')`
    ).run();
  } catch {
    // ignore if table not ready
  }
}

export async function dispatchAccountNotification(
  db: SqliteDB,
  accountId: string,
  eventType: NotificationEventType,
  message: string,
  dryRun = false,
  onlyChannelId?: string
): Promise<DispatchResult[]> {
  // Whitelist keras: dilarang mengirim notifikasi apa pun ke WA / Telegram di luar 6 event order baku!
  if (!ALL_NOTIFICATION_EVENTS.includes(eventType)) {
    return [];
  }

  const rows = onlyChannelId
    ? (db
        .prepare(
          `SELECT id, provider, label, target, credentials_json, is_enabled
           FROM notification_channels
           WHERE id = ? AND is_enabled = 1`
        )
        .all(onlyChannelId) as unknown as NotificationChannelRow[])
    : (db
        .prepare(
          `SELECT c.id, c.provider, c.label, c.target, c.credentials_json, c.is_enabled
           FROM account_notification_rules r
           JOIN notification_channels c ON c.id = r.channel_id
           WHERE r.account_id = ? AND r.event_type = ? AND r.is_enabled = 1 AND c.is_enabled = 1`
        )
        .all(accountId, eventType) as unknown as NotificationChannelRow[]);

  const results: DispatchResult[] = [];

  for (const ch of rows) {
    let creds: Record<string, string> = {};
    try {
      creds = JSON.parse(ch.credentials_json || '{}');
    } catch {
      creds = {};
    }

    if (dryRun) {
      results.push({ channelId: ch.id, provider: ch.provider, label: ch.label, sent: true });
      continue;
    }

    try {
      if (ch.provider === 'TELEGRAM') {
        const botToken = String(creds.botToken || '').trim();
        const chatId = String(creds.chatId || ch.target || '').trim();
        if (!botToken || !chatId) {
          results.push({ channelId: ch.id, provider: ch.provider, label: ch.label, sent: false, error: 'Bot Token / Chat ID Telegram belum diisi' });
          continue;
        }
        const resp = await fetch(`https://api.telegram.org/bot${encodeURIComponent(botToken)}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: chatId, text: waToTelegramHtml(message), parse_mode: 'HTML' }),
        });
        let tgData: Record<string, any> = {};
        try { tgData = (await resp.json()) as Record<string, any>; } catch { tgData = {}; }
        const ok = resp.ok && tgData.ok === true;
        results.push({
          channelId: ch.id,
          provider: ch.provider,
          label: ch.label,
          sent: ok,
          error: ok ? undefined : String(tgData.description || `Telegram HTTP ${resp.status}`),
        });
      } else if (ch.provider === 'WHATSAPP') {
        const token = String(creds.token || '').trim();
        const target = String(creds.target || ch.target || '').replace(/[\s\-+]/g, '').trim();
        const countryCode = String(creds.countryCode || '62').replace(/\D/g, '') || '62';
        if (!token || !target) {
          results.push({ channelId: ch.id, provider: ch.provider, label: ch.label, sent: false, error: 'Token Fonnte / Nomor WA tujuan belum diisi' });
          continue;
        }
        const body = new URLSearchParams({ target, message, countryCode });
        const resp = await fetch('https://api.fonnte.com/send', {
          method: 'POST',
          headers: {
            Authorization: token,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body,
        });
        let waData: Record<string, any> = {};
        try { waData = (await resp.json()) as Record<string, any>; } catch { waData = {}; }
        // PENTING: Fonnte selalu mengembalikan HTTP 200 meski status=false (mis. device disconnected / token invalid)!
        const ok = resp.ok && waData.status === true;
        let reason = String(waData.reason || waData.detail || `Fonnte HTTP ${resp.status}`);
        if (reason.toLowerCase().includes('disconnected')) {
          reason = 'Perangkat WA terputus di Fonnte — scan ulang QR di md.fonnte.com atau ganti token via tombol Edit';
        } else if (reason.toLowerCase().includes('invalid token')) {
          reason = 'Token Fonnte tidak valid — perbaiki via tombol Edit';
        }
        results.push({
          channelId: ch.id,
          provider: ch.provider,
          label: ch.label,
          sent: ok,
          error: ok ? undefined : reason,
        });
      }
    } catch (err) {
      results.push({
        channelId: ch.id,
        provider: ch.provider,
        label: ch.label,
        sent: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return results;
}
