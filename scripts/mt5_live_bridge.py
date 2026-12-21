"""
TradingForge v4 — Local MetaTrader 5 Realtime Bridge (1-Second Live Tick + H1 Candle Sync)
Menghubungkan MetaTrader 5 Desktop langsung ke TradingForge v4 Standalone (http://127.0.0.1:8000/api.php)
Timeframe Baku: H1 (1h) — 100% sinkron dengan TradingForge Online!
"""
import json
import os
import sys
import time
import urllib.request

try:
    import MetaTrader5 as mt5
except ImportError:
    print("[MT5 Bridge] ERROR: Paket Python MetaTrader5 belum terpasang.", flush=True)
    sys.exit(1)

API_URL = os.environ.get("TF_API_URL", "http://127.0.0.1:8000/api.php")
API_KEY = os.environ.get("TF_API_KEY", "tf_live_3cf375561b08a7fa")
SYMBOL = os.environ.get("TF_SYMBOL", "XAUUSD")
TICK_INTERVAL = float(os.environ.get("TF_TICK_INTERVAL", "1.0"))
CANDLE_SYNC_INTERVAL = 30.0
INITIAL_H1_BARS = 3000


def post_json(action: str, payload: dict):
    url = f"{API_URL}?action={action}"
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json"}, method="POST")
    with urllib.request.urlopen(req, timeout=15) as resp:
        return json.loads(resp.read().decode("utf-8"))


def resolve_symbol(preferred: str) -> str:
    if mt5.symbol_select(preferred, True):
        return preferred
    for cand in ["XAUUSDm", "XAUUSD.a", "XAUUSD.pro", "GOLD", "GOLDm"]:
        if mt5.symbol_select(cand, True):
            return cand
    return preferred


def sync_h1_candles(sym: str, count: int):
    rates = mt5.copy_rates_from_pos(sym, mt5.TIMEFRAME_H1, 0, count)
    if rates is None or len(rates) == 0:
        return 0
    candles = [
        {
            "time": int(x["time"]),
            "open": float(x["open"]),
            "high": float(x["high"]),
            "low": float(x["low"]),
            "close": float(x["close"]),
            "volume": int(x["tick_volume"]),
        }
        for x in rates
    ]
    total = 0
    for i in range(0, len(candles), 1000):
        chunk = candles[i : i + 1000]
        post_json("mt5_sync_candles", {"apiKey": API_KEY, "symbol": sym, "timeframe": "1h", "candles": chunk})
        total += len(chunk)
    return total


def main():
    if not mt5.initialize():
        print(f"[MT5 Bridge] Gagal inisialisasi MT5: {mt5.last_error()}", flush=True)
        sys.exit(1)

    sym = resolve_symbol(SYMBOL)
    print(f"[MT5 Bridge v4 H1] Terhubung ke MT5 ({sym} H1) -> {API_URL} (interval {TICK_INTERVAL}s)", flush=True)

    # Sinkronisasi awal 3.000 candle H1 penuh agar data terlama -> terbaru langsung lengkap!
    try:
        synced = sync_h1_candles(sym, INITIAL_H1_BARS)
        print(f"[MT5 Bridge v4 H1] Sync awal selesai: {synced} candle H1 terkirim.", flush=True)
    except Exception as exc:
        print(f"[MT5 Bridge v4 H1] Sync awal retry nanti: {exc}", flush=True)

    last_candle_sync = time.time()

    while True:
        try:
            info = mt5.account_info()
            tick = mt5.symbol_info_tick(sym)
            if info and tick:
                rates_now = mt5.copy_rates_from_pos(sym, mt5.TIMEFRAME_H1, 0, 1)
                live_bar = None
                if rates_now is not None and len(rates_now) > 0:
                    r = rates_now[0]
                    live_bar = {
                        "time": int(r["time"]),
                        "open": float(r["open"]),
                        "high": float(r["high"]),
                        "low": float(r["low"]),
                        "close": float(tick.bid if tick.bid > 0 else r["close"]),
                        "volume": int(r["tick_volume"]),
                    }

                raw_pos = mt5.positions_get() or []
                positions = [
                    {
                        "ticket": int(p.ticket),
                        "symbol": str(p.symbol),
                        "type": "BUY" if p.type == 0 else "SELL",
                        "volume": float(p.volume),
                        "openPrice": float(p.price_open),
                        "currentPrice": float(p.price_current),
                        "sl": float(p.sl),
                        "tp": float(p.tp),
                        "profit": float(p.profit),
                        "magic": int(p.magic),
                        "comment": str(p.comment or ""),
                        "openTime": int(p.time),
                    }
                    for p in raw_pos
                ]

                raw_ord = mt5.orders_get() or []
                orders = [
                    {
                        "ticket": int(o.ticket),
                        "symbol": str(o.symbol),
                        "type": int(o.type),
                        "volume": float(o.volume_current),
                        "openPrice": float(o.price_open),
                        "sl": float(o.sl),
                        "tp": float(o.tp),
                        "magic": int(o.magic),
                        "comment": str(o.comment or ""),
                    }
                    for o in raw_ord
                ]

                post_json(
                    "mt5_heartbeat",
                    {
                        "apiKey": API_KEY,
                        "platform": "MT5",
                        "broker": str(info.company),
                        "server": str(info.server),
                        "login": int(info.login),
                        "currency": str(info.currency or "USD"),
                        "balance": float(info.balance),
                        "equity": float(info.equity),
                        "leverage": int(info.leverage or 100),
                        "chartSymbol": sym,
                        "timeframe": "1h",
                        "digits": int(mt5.symbol_info(sym).digits if mt5.symbol_info(sym) else 2),
                        "bid": float(tick.bid),
                        "ask": float(tick.ask),
                        "liveBar": live_bar,
                        "positions": positions,
                        "orders": orders,
                    },
                )

                now = time.time()
                if now - last_candle_sync >= CANDLE_SYNC_INTERVAL:
                    sync_h1_candles(sym, 60)
                    last_candle_sync = now
        except Exception as exc:
            print(f"[MT5 Bridge v4 H1] Retry: {exc}", flush=True)

        time.sleep(TICK_INTERVAL)


if __name__ == "__main__":
    main()
