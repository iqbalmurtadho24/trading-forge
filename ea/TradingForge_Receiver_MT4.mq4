//+------------------------------------------------------------------+
//|                                 TradingForge_Receiver_MT4.mq4    |
//|                                  Copyright 2026, TradingForge AI |
//|                     https://trading-forge.srv1125423.hstgr.cloud |
//+------------------------------------------------------------------+
#property copyright   "Copyright 2026, TradingForge AI"
#property link        "https://trading-forge.srv1125423.hstgr.cloud/"
#property version     "2.00"
#property strict
#property description "Auto-Trade Bridge MetaTrader 4 (MQL4), Pure Broker Candlestick Feed & TradingForge Governed Margin Used Lot Engine EA."
#property description "Mendukung sinkronisasi posisi floating MT4 <-> TradingForge Smart Recovery, eksekusi Buy/Sell Limit/Market, penutupan posisi tiket, dan 100% download candle broker."

//--- Input Parameters
input string   InpSection1          = "=== [TRADINGFORGE SERVER SETTINGS] ==="; // -----------------------------------------
input string   InpServerUrl         = "https://trading-forge.srv1125423.hstgr.cloud"; // URL Server TradingForge (VPS atau http://localhost/trading)
input string   InpApiKey            = "tf_live_3cf375561b08a7fa";                     // API Key / Connection Token (dari Dashboard TradingForge)
input int      InpPollIntervalSec   = 2;                                               // Frekuensi Polling Sinyal (detik)
input int      InpHeartbeatSec      = 10;                                              // Frekuensi Heartbeat Akun (detik)

input string   InpSection2          = "=== [SINKRONISASI CANDLESTICK BROKER] ==="; // -----------------------------------------
input bool     InpSyncCandles       = true;                                            // Otomatis Kirim Candlestick Broker ke TradingForge
input int      InpSyncCandleBars    = 0;                                               // Jumlah Bar Candlestick yang Dikirim (0 = Semua Bar Terdeteksi)
input int      InpCandleSyncSec     = 15;                                              // Interval Sinkronisasi Candlestick Berkala (detik)

input string   InpSection3          = "=== [MANAJEMEN TRANSAKSI & RISK] ==="; // -----------------------------------------
input int      InpMagicNumber       = 777888;                                          // Magic Number Unik EA
input int      InpMaxSlippagePoints = 30;                                              // Toleransi Slippage (Points)
input string   InpTradeComment      = "TradingForge_Live";                             // Komentar Order MT4

input string   InpSection4          = "=== [SIMBOL & FILTER] ==="; // -----------------------------------------
input bool     InpAutoSymbolMapping = true;                                            // Otomatis Deteksi Prefix/Suffix Simbol Broker (cth: XAUUSDm, GOLD)
input string   InpCustomSymbolMap   = "";                                              // Manual Simbol Mapping (kosongkan jika otomatis)
input bool     InpAllowPendingOrder = true;                                            // Izinkan Eksekusi Pending Order (Buy/Sell Limit/Stop)
input bool     InpAllowMarketOrder  = true;                                            // Izinkan Eksekusi Market Order Langsung

//--- Global Variables
datetime       m_lastHeartbeat      = 0;
datetime       m_lastPoll           = 0;
datetime       m_lastCandleSync     = 0;
datetime       m_lastBarTime        = 0;
bool           m_webRequestAllowed  = true;
int            m_consecutiveErrors  = 0;
int            m_totalExecuted      = 0;
string         m_lastSignalInfo     = "Belum ada sinyal";
string         m_lastExecStatus     = "Standby";
string         g_activeUrl          = "";
int            m_lastHttpStatus     = 0;
int            m_lastErrorCode      = 0;

//+------------------------------------------------------------------+
//| Bersihkan URL Server dari spasi, slash di akhir, atau /api.php   |
//+------------------------------------------------------------------+
string GetCleanServerUrl(string rawUrl = "")
{
   string url = (StringLen(rawUrl) > 0) ? rawUrl : InpServerUrl;
   url = StringTrimLeft(url);
   url = StringTrimRight(url);
   while (StringLen(url) > 0 && StringSubstr(url, StringLen(url) - 1, 1) == "/")
   {
      url = StringSubstr(url, 0, StringLen(url) - 1);
   }
   int pos = StringFind(url, "/api.php");
   if (pos >= 0)
   {
      url = StringSubstr(url, 0, pos);
   }
   return url;
}

//+------------------------------------------------------------------+
//| Dapatkan URL aktif yang terbukti bekerja                         |
//+------------------------------------------------------------------+
string GetActiveUrl()
{
   if (StringLen(g_activeUrl) > 0) return g_activeUrl;
   return GetCleanServerUrl(InpServerUrl);
}

//+------------------------------------------------------------------+
//| Dapatkan API Key aktif dengan fallback default aman              |
//+------------------------------------------------------------------+
string GetActiveApiKey()
{
   string k = InpApiKey;
   k = StringTrimLeft(k);
   k = StringTrimRight(k);
   if (StringLen(k) == 0)
   {
      return "tf_live_3cf375561b08a7fa";
   }
   return k;
}

//+------------------------------------------------------------------+
//| Forward Declarations                                             |
//+------------------------------------------------------------------+
void   UpdateChartDashboard();
string ResolveBrokerSymbol(string standardSymbol);
string BuildOpenPositionsJson();
string BuildPendingOrdersJson();
string BuildHeartbeatJson();
bool   ProbeCandidateUrl(string candidateUrl);
void   AutoDetectWorkingUrl();
void   SendHeartbeat();
void   PollSignals();
void   ProcessSignalResponse(string json);
void   ExecuteSingleSignal(string objJson);
bool   IsOrderAlreadyPlaced(string signalId, string tradeId);
void   CloseOrCancelBySignal(string signalId, string tradeId, string symbol);
void   CancelAllPendingOrders();
void   ReportExecution(string signalId, string tradeId, int ticket, string symbol, string orderType,
                       double reqPrice, double execPrice, double sl, double tp, double lot,
                       string status, string comment);
double NormalizeLot(string symbol, double lot);
string ExtractJsonValue(string json, string key);
string EscapeJson(string str);
string GetTimeframeString(int period);
string BuildCandlesJson(int count, int startPos = 0);
bool   SendCandlesBatch(int startPos, int count);
void   SendCandles(int requestedBars = 0);

//+------------------------------------------------------------------+
//| Uji coba koneksi ke satu kandidat URL                            |
//+------------------------------------------------------------------+
bool ProbeCandidateUrl(string candidateUrl)
{
   string clean = GetCleanServerUrl(candidateUrl);
   string testUrl = clean + "/api.php?action=mt5_heartbeat";
   char postData[];
   char resultData[];
   string resultHeaders;
   string jsonPayload = BuildHeartbeatJson();
   StringToCharArray(jsonPayload, postData, 0, WHOLE_ARRAY, CP_UTF8);
   if (ArraySize(postData) > 0)
      ArrayResize(postData, ArraySize(postData) - 1);

   ResetLastError();
   int res = WebRequest("POST", testUrl, "Content-Type: application/json\r\n", 4000, postData, resultData, resultHeaders);
   m_lastHttpStatus = res;
   m_lastErrorCode = GetLastError();

   if (res == 200)
   {
      g_activeUrl = clean;
      m_webRequestAllowed = true;
      m_consecutiveErrors = 0;
      m_lastExecStatus = "Terhubung Live (" + clean + ")";
      Print("✅ [TradingForge MT4 EA] Handshake BERHASIL melalui: ", clean, " (HTTP 200)");
      return true;
   }
   return false;
}

//+------------------------------------------------------------------+
//| Auto-deteksi URL server yang dapat dijangkau (Fleksibel VPS/PC)  |
//+------------------------------------------------------------------+
void AutoDetectWorkingUrl()
{
   string primary = GetCleanServerUrl(InpServerUrl);

   // 1. Coba Primary URL dari Input Parameter
   if (ProbeCandidateUrl(primary)) return;

   if (m_lastErrorCode == 4014 || m_lastErrorCode == 4060)
   {
      m_webRequestAllowed = false;
      m_lastExecStatus = "Tunggu Izin WebRequest (Error " + IntegerToString(m_lastErrorCode) + ")";
      return;
   }

   // 2. Jika primary adalah HTTPS, coba versi HTTP
   if (StringFind(primary, "https://") == 0)
   {
      string httpAlt = "http://" + StringSubstr(primary, 8);
      if (ProbeCandidateUrl(httpAlt)) return;
   }

   // 3. Coba internal Docker network hostname jika berada di VPS yang sama
   if (ProbeCandidateUrl("http://tradingforge-web")) return;

   // 4. Coba localhost Laragon & XAMPP (Localhost PC)
   if (ProbeCandidateUrl("http://localhost/trading")) return;
   if (ProbeCandidateUrl("http://127.0.0.1/trading")) return;
   if (ProbeCandidateUrl("http://127.0.0.1:8000")) return;
   if (ProbeCandidateUrl("http://localhost:5173")) return;
   if (ProbeCandidateUrl("http://localhost")) return;
   if (ProbeCandidateUrl("http://127.0.0.1")) return;

   // 5. Coba VPS Cloud Production
   if (ProbeCandidateUrl("https://trading-forge.srv1125423.hstgr.cloud")) return;
   if (ProbeCandidateUrl("http://trading-forge.srv1125423.hstgr.cloud")) return;
}

//+------------------------------------------------------------------+
//| Expert initialization function                                   |
//+------------------------------------------------------------------+
int OnInit()
{
   string cleanUrl = GetCleanServerUrl(InpServerUrl);
   Print("═══════════════════════════════════════════════════════════════════");
   Print("🚀 [TradingForge Receiver MT4 EA v2.00] Inisialisasi Terminal MT4...");
   Print("• Server URL Target: ", cleanUrl);
   Print("• Akun Login       : ", AccountNumber(), " | Broker: ", AccountCompany());
   Print("• Saldo Akun       : ", AccountBalance(), " ", AccountCurrency());
   Print("• API Key Aktif    : ", GetActiveApiKey());
   Print("═══════════════════════════════════════════════════════════════════");

   string activeKey = GetActiveApiKey();
   if (StringLen(activeKey) == 0)
   {
      Alert("⚠️ [TradingForge MT4 EA] API Key belum diisi!\nSilakan masukkan API Key dari Dashboard TradingForge di input parameter EA.");
      return(INIT_PARAMETERS_INCORRECT);
   }

   AutoDetectWorkingUrl();

   if (m_lastErrorCode == 4014 || m_lastErrorCode == 4060)
   {
      m_webRequestAllowed = false;
      m_lastExecStatus = "Tunggu Izin WebRequest (Error " + IntegerToString(m_lastErrorCode) + ")";
      string msg = "⚠️ [TradingForge MT4 EA] WebRequest diblokir oleh MT4 (Error " + IntegerToString(m_lastErrorCode) + ")!\n\n" +
                   "Langkah Mengaktifkan WebRequest di MT4:\n" +
                   "1. Buka menu Tools -> Options -> Expert Advisors di MT4.\n" +
                   "2. Centang 'Allow WebRequest for listed URL'.\n" +
                   "3. Tambahkan: " + cleanUrl + "\n" +
                   "4. Pastikan tombol 'AutoTrading' di toolbar MT4 berwarna HIJAU.";
      Print(msg);
   }

   EventSetTimer(1);
   m_lastHeartbeat = 0;
   m_lastPoll = 0;
   m_lastCandleSync = 0;

   SendHeartbeat();
   m_lastHeartbeat = TimeLocal();

   UpdateChartDashboard();
   if (InpSyncCandles)
   {
      SendCandles(0);
      m_lastCandleSync = TimeLocal();
      m_lastBarTime = iTime(Symbol(), Period(), 0);
   }
   return(INIT_SUCCEEDED);
}

//+------------------------------------------------------------------+
//| Expert deinitialization function                                 |
//+------------------------------------------------------------------+
void OnDeinit(const int reason)
{
   EventKillTimer();
   Comment("");
   Print("🛑 [TradingForge Receiver MT4 EA] Dihentikan. Alasan: ", reason);
}

//+------------------------------------------------------------------+
//| Expert timer function                                            |
//+------------------------------------------------------------------+
void OnTimer()
{
   datetime now = TimeLocal();
   if (now <= 0) now = TimeCurrent();

   if (now - m_lastHeartbeat >= InpHeartbeatSec || m_lastHeartbeat == 0 || StringLen(g_activeUrl) == 0)
   {
      SendHeartbeat();
      m_lastHeartbeat = now;
   }

   if (now - m_lastPoll >= InpPollIntervalSec || m_lastPoll == 0)
   {
      PollSignals();
      m_lastPoll = now;
   }

   static datetime lastFullSyncTime = 0;
   if (InpSyncCandles)
   {
      bool needFullSync = (lastFullSyncTime == 0 || (now - lastFullSyncTime >= 120));
      bool needFastSync = (now - m_lastCandleSync >= InpCandleSyncSec || m_lastCandleSync == 0);

      if (needFullSync)
      {
         SendCandles(0);
         lastFullSyncTime = now;
         m_lastCandleSync = now;
      }
      else if (needFastSync)
      {
         SendCandles(50);
         m_lastCandleSync = now;
      }
   }

   UpdateChartDashboard();
}

//+------------------------------------------------------------------+
//| Expert tick function                                             |
//+------------------------------------------------------------------+
void OnTick()
{
   if (!InpSyncCandles) return;

   datetime currentBarTime = iTime(Symbol(), Period(), 0);
   if (currentBarTime != m_lastBarTime)
   {
      m_lastBarTime = currentBarTime;
      SendCandles(0);
   }
}

//+------------------------------------------------------------------+
//| Perbarui Tampilan Dashboard di Chart (HUD)                       |
//+------------------------------------------------------------------+
void UpdateChartDashboard()
{
   string maskedKey = GetActiveApiKey();
   if (StringLen(maskedKey) > 12)
   {
      maskedKey = StringSubstr(maskedKey, 0, 8) + "..." + StringSubstr(maskedKey, StringLen(maskedKey) - 4);
   }

   string statusStr = "ONLINE (Terhubung Live)";
   if (!m_webRequestAllowed)
   {
      statusStr = "BLOCKED (Err " + IntegerToString(m_lastErrorCode) + ": Izinkan URL di Tools->Options->Expert Advisors)";
   }
   else if (m_consecutiveErrors > 0)
   {
      statusStr = "RETRYING (HTTP " + IntegerToString(m_lastHttpStatus) + " | Err " + IntegerToString(m_lastErrorCode) + " | Coba " + IntegerToString(m_consecutiveErrors) + "x)";
   }

   string currentUrl = GetActiveUrl();
   double bal = AccountBalance();
   double eq  = AccountEquity();
   string cur = AccountCurrency();

   string hud = "";
   hud += "╔════════════════════════════════════════════════════════════════════╗\n";
   hud += "║           TRADINGFORGE AI — METATRADER 4 LIVE BRIDGE EA            ║\n";
   hud += "╚════════════════════════════════════════════════════════════════════╝\n";
   hud += "  🟢 Status Server   : " + statusStr + "\n";
   hud += "  🌐 URL Server      : " + currentUrl + "\n";
   hud += "  🔑 API Key         : " + maskedKey + "\n";
   hud += "  🏦 Broker & Server : " + AccountCompany() + " (" + AccountServer() + ")\n";
   hud += "  👤 Akun Login      : #" + IntegerToString(AccountNumber()) + " [" + cur + "]\n";
   hud += "  💰 Saldo / Equity  : $" + DoubleToString(bal, 2) + " / $" + DoubleToString(eq, 2) + "\n";
   hud += "  🎯 Simbol / Magic  : " + Symbol() + " | #" + IntegerToString(InpMagicNumber) + "\n";
   hud += "  ⚡ Total Eksekusi  : " + IntegerToString(m_totalExecuted) + " Order Sukses\n";
   hud += "  📊 Sinyal Terakhir : " + m_lastSignalInfo + "\n";
   hud += "  📡 Status Terakhir : " + m_lastExecStatus + "\n";
   hud += "  🛡️ Manajemen Lot   : Margin Used Protocol (Ditentukan TradingForge)\n";
   hud += "  ⏱️ Waktu Terminal  : " + TimeToString(TimeCurrent(), TIME_DATE | TIME_SECONDS) + "\n";
   hud += "══════════════════════════════════════════════════════════════════════\n";
   hud += "  💡 Smart Recovery Floating Sync • Lot Margin Used • Pure Candle Feed\n";

   Comment(hud);
}

//+------------------------------------------------------------------+
//| Cari nama simbol yang cocok di broker lokal                      |
//+------------------------------------------------------------------+
string ResolveBrokerSymbol(string standardSymbol)
{
   if (StringLen(InpCustomSymbolMap) > 0)
   {
      return InpCustomSymbolMap;
   }

   if (!InpAutoSymbolMapping)
   {
      return standardSymbol;
   }

   if (StringFind(Symbol(), standardSymbol) >= 0 || (standardSymbol == "XAUUSD" && StringFind(Symbol(), "GOLD") >= 0))
   {
      return Symbol();
   }

   if (MarketInfo(standardSymbol, MODE_BID) > 0)
   {
      return standardSymbol;
   }

   int total = SymbolsTotal(false);
   for (int i = 0; i < total; i++)
   {
      string sym = SymbolName(i, false);
      if (StringFind(sym, standardSymbol) >= 0)
      {
         return sym;
      }
      if (standardSymbol == "XAUUSD" && StringFind(sym, "GOLD") >= 0)
      {
         return sym;
      }
   }

   return Symbol();
}

//+------------------------------------------------------------------+
//| Format seluruh posisi FLOATING (OP_BUY / OP_SELL) di MT4         |
//+------------------------------------------------------------------+
string BuildOpenPositionsJson()
{
   string json = "[";
   int total = OrdersTotal();
   bool first = true;
   for (int i = 0; i < total; i++)
   {
      if (OrderSelect(i, SELECT_BY_POS, MODE_TRADES))
      {
         int oType = OrderType();
         if (oType == OP_BUY || oType == OP_SELL)
         {
            if (!first) json += ",";
            first = false;
            string pTypeStr = (oType == OP_BUY) ? "BUY" : "SELL";
            string pSym = OrderSymbol();
            double pVol = OrderLots();
            double pOpen = OrderOpenPrice();
            double pCurr = (oType == OP_BUY) ? MarketInfo(pSym, MODE_BID) : MarketInfo(pSym, MODE_ASK);
            if (pCurr <= 0) pCurr = OrderClosePrice();
            double pSl = OrderStopLoss();
            double pTp = OrderTakeProfit();
            double pProfit = OrderProfit() + OrderCommission() + OrderSwap();
            double pSwap = OrderSwap();
            int pMagic = OrderMagicNumber();
            long pTime = (long)OrderOpenTime();
            string pComm = EscapeJson(OrderComment());
            int symDigits = (int)MarketInfo(pSym, MODE_DIGITS);
            if (symDigits <= 0) symDigits = Digits;

            json += StringFormat(
               "{\"ticket\":%d,\"time\":%I64d,\"symbol\":\"%s\",\"type\":\"%s\",\"volume\":%.2f,\"openPrice\":%s,\"currentPrice\":%s,\"sl\":%s,\"tp\":%s,\"profit\":%.2f,\"swap\":%.2f,\"magic\":%d,\"comment\":\"%s\"}",
               OrderTicket(),
               pTime,
               pSym,
               pTypeStr,
               pVol,
               DoubleToString(pOpen, symDigits),
               DoubleToString(pCurr, symDigits),
               DoubleToString(pSl, symDigits),
               DoubleToString(pTp, symDigits),
               pProfit,
               pSwap,
               pMagic,
               pComm
            );
         }
      }
   }
   json += "]";
   return json;
}

//+------------------------------------------------------------------+
//| Format seluruh PENDING ORDER di MT4                              |
//+------------------------------------------------------------------+
string BuildPendingOrdersJson()
{
   string json = "[";
   int total = OrdersTotal();
   bool first = true;
   for (int i = 0; i < total; i++)
   {
      if (OrderSelect(i, SELECT_BY_POS, MODE_TRADES))
      {
         int oType = OrderType();
         if (oType == OP_BUYLIMIT || oType == OP_SELLLIMIT || oType == OP_BUYSTOP || oType == OP_SELLSTOP)
         {
            if (!first) json += ",";
            first = false;
            string oTypeStr = "PENDING";
            if (oType == OP_BUYLIMIT) oTypeStr = "BUY_LIMIT";
            else if (oType == OP_SELLLIMIT) oTypeStr = "SELL_LIMIT";
            else if (oType == OP_BUYSTOP) oTypeStr = "BUY_STOP";
            else if (oType == OP_SELLSTOP) oTypeStr = "SELL_STOP";

            string oSym = OrderSymbol();
            double oVol = OrderLots();
            double oOpen = OrderOpenPrice();
            double oSl = OrderStopLoss();
            double oTp = OrderTakeProfit();
            int oMagic = OrderMagicNumber();
            long oTime = (long)OrderOpenTime();
            string oComm = EscapeJson(OrderComment());
            int symDigits = (int)MarketInfo(oSym, MODE_DIGITS);
            if (symDigits <= 0) symDigits = Digits;

            json += StringFormat(
               "{\"ticket\":%d,\"time\":%I64d,\"symbol\":\"%s\",\"type\":\"%s\",\"volume\":%.2f,\"openPrice\":%s,\"sl\":%s,\"tp\":%s,\"magic\":%d,\"comment\":\"%s\"}",
               OrderTicket(),
               oTime,
               oSym,
               oTypeStr,
               oVol,
               DoubleToString(oOpen, symDigits),
               DoubleToString(oSl, symDigits),
               DoubleToString(oTp, symDigits),
               oMagic,
               oComm
            );
         }
      }
   }
   json += "]";
   return json;
}

//+------------------------------------------------------------------+
//| Siapkan JSON Heartbeat                                           |
//+------------------------------------------------------------------+
string BuildHeartbeatJson()
{
   string json = "{";
   json += "\"apiKey\":\"" + GetActiveApiKey() + "\",";
   json += "\"platform\":\"MT4\",";
   json += "\"login\":" + IntegerToString(AccountNumber()) + ",";
   json += "\"broker\":\"" + EscapeJson(AccountCompany()) + "\",";
   json += "\"server\":\"" + EscapeJson(AccountServer()) + "\",";
   json += "\"currency\":\"" + EscapeJson(AccountCurrency()) + "\",";
   json += "\"balance\":" + DoubleToString(AccountBalance(), 2) + ",";
   json += "\"equity\":" + DoubleToString(AccountEquity(), 2) + ",";
   json += "\"leverage\":" + IntegerToString(AccountLeverage()) + ",";
   json += "\"terminalBuild\":" + IntegerToString(TerminalInfoInteger(TERMINAL_BUILD)) + ",";
   json += "\"magicNumber\":" + IntegerToString(InpMagicNumber) + ",";
   json += "\"bid\":" + DoubleToString(Bid, Digits) + ",";
   json += "\"ask\":" + DoubleToString(Ask, Digits) + ",";
   json += "\"chartSymbol\":\"" + EscapeJson(Symbol()) + "\",";
   json += "\"timeframe\":\"" + GetTimeframeString(Period()) + "\",";
   json += "\"digits\":" + IntegerToString(Digits) + ",";
   json += "\"positions\":" + BuildOpenPositionsJson() + ",";
   json += "\"orders\":" + BuildPendingOrdersJson() + ",";
   json += "\"timestamp\":" + IntegerToString((long)TimeLocal());
   json += "}";
   return json;
}

//+------------------------------------------------------------------+
//| Kirim Heartbeat ke Server                                        |
//+------------------------------------------------------------------+
void SendHeartbeat()
{
   string activeUrl = GetActiveUrl();
   string url = activeUrl + "/api.php?action=mt5_heartbeat";
   char postData[];
   char resultData[];
   string resultHeaders;
   string jsonPayload = BuildHeartbeatJson();
   StringToCharArray(jsonPayload, postData, 0, WHOLE_ARRAY, CP_UTF8);
   if (ArraySize(postData) > 0)
      ArrayResize(postData, ArraySize(postData) - 1);

   ResetLastError();
   int res = WebRequest("POST", url, "Content-Type: application/json\r\n", 4000, postData, resultData, resultHeaders);
   m_lastHttpStatus = res;
   m_lastErrorCode = GetLastError();

   if (res == 200)
   {
      m_webRequestAllowed = true;
      m_consecutiveErrors = 0;
      g_activeUrl = activeUrl;
      m_lastExecStatus = "Terhubung Live (" + activeUrl + ")";

      static datetime lastServerFullSync = 0;
      string hbResp = CharArrayToString(resultData, 0, WHOLE_ARRAY, CP_UTF8);
      if (InpSyncCandles && (StringFind(hbResp, "\"requireFullSync\":true") >= 0 || StringFind(hbResp, "\"requireFullSync\": true") >= 0))
      {
         datetime nowLocal = TimeLocal();
         if (nowLocal - lastServerFullSync >= 60 || lastServerFullSync == 0)
         {
            Print("🔄 [TradingForge MT4 EA] Server meminta full sync candlestick! Mengunduh riwayat bar broker...");
            SendCandles(0);
            lastServerFullSync = nowLocal;
         }
      }
   }
   else
   {
      if (m_lastErrorCode == 4014 || m_lastErrorCode == 4060)
      {
         m_webRequestAllowed = false;
         m_lastExecStatus = "Tunggu Izin WebRequest (Error " + IntegerToString(m_lastErrorCode) + ")";
      }
      else
      {
         AutoDetectWorkingUrl();
         if (StringLen(g_activeUrl) > 0 && g_activeUrl != activeUrl)
         {
            m_consecutiveErrors = 0;
            return;
         }
      }

      m_consecutiveErrors++;
      if (m_consecutiveErrors <= 5)
      {
         Print("⚠️ [TradingForge MT4 EA] Gagal kirim heartbeat (HTTP ", res, ", Error: ", m_lastErrorCode, ") ke: ", url);
      }
   }
}

//+------------------------------------------------------------------+
//| Konversi Period() ke string kode timeframe                       |
//+------------------------------------------------------------------+
string GetTimeframeString(int period)
{
   switch(period)
   {
      case PERIOD_M1:  return "1m";
      case PERIOD_M5:  return "5m";
      case PERIOD_M15: return "15m";
      case PERIOD_M30: return "30m";
      case PERIOD_H1:  return "1h";
      case PERIOD_H4:  return "4h";
      case PERIOD_D1:  return "1d";
      default:         return "30m";
   }
}

//+------------------------------------------------------------------+
//| Format data candlestick broker menjadi array JSON                |
//+------------------------------------------------------------------+
string BuildCandlesJson(int count, int startPos = 0)
{
   MqlRates rates[];
   ArraySetAsSeries(rates, false);
   int copied = CopyRates(Symbol(), Period(), startPos, count, rates);
   if (copied <= 0)
   {
      return "[]";
   }

   string json = "[";
   for (int i = 0; i < copied; i++)
   {
      if (i > 0) json += ",";
      json += StringFormat("{\"time\":%I64d,\"open\":%s,\"high\":%s,\"low\":%s,\"close\":%s,\"volume\":%I64d}",
         (long)rates[i].time,
         DoubleToString(rates[i].open, Digits),
         DoubleToString(rates[i].high, Digits),
         DoubleToString(rates[i].low, Digits),
         DoubleToString(rates[i].close, Digits),
         (long)rates[i].tick_volume
      );
   }
   json += "]";
   return json;
}

//+------------------------------------------------------------------+
//| Kirim 1 Batch Candlestick Broker ke Server TradingForge          |
//+------------------------------------------------------------------+
bool SendCandlesBatch(int startPos, int count)
{
   string activeUrl = GetActiveUrl();
   if (StringLen(activeUrl) == 0) return false;
   string url = activeUrl + "/api.php?action=mt5_sync_candles";

   string candlesArrayJson = BuildCandlesJson(count, startPos);
   if (candlesArrayJson == "[]") return false;

   string jsonPayload = "{";
   jsonPayload += "\"apiKey\":\"" + GetActiveApiKey() + "\",";
   jsonPayload += "\"platform\":\"MT4\",";
   jsonPayload += "\"login\":" + IntegerToString(AccountNumber()) + ",";
   jsonPayload += "\"broker\":\"" + EscapeJson(AccountCompany()) + "\",";
   jsonPayload += "\"server\":\"" + EscapeJson(AccountServer()) + "\",";
   jsonPayload += "\"symbol\":\"" + EscapeJson(Symbol()) + "\",";
   jsonPayload += "\"timeframe\":\"" + GetTimeframeString(Period()) + "\",";
   jsonPayload += "\"digits\":" + IntegerToString(Digits) + ",";
   jsonPayload += "\"bid\":" + DoubleToString(Bid, Digits) + ",";
   jsonPayload += "\"ask\":" + DoubleToString(Ask, Digits) + ",";
   jsonPayload += "\"candles\":" + candlesArrayJson;
   jsonPayload += "}";

   char postData[];
   char resultData[];
   string resultHeaders;
   StringToCharArray(jsonPayload, postData, 0, WHOLE_ARRAY, CP_UTF8);
   if (ArraySize(postData) > 0)
      ArrayResize(postData, ArraySize(postData) - 1);

   ResetLastError();
   int res = WebRequest("POST", url, "Content-Type: application/json\r\n", 8000, postData, resultData, resultHeaders);
   if (res == 200)
   {
      m_consecutiveErrors = 0;
      return true;
   }
   return false;
}

//+------------------------------------------------------------------+
//| Kirim Candlestick Broker ke Server TradingForge                  |
//+------------------------------------------------------------------+
void SendCandles(int requestedBars = 0)
{
   if (requestedBars > 0)
   {
      SendCandlesBatch(0, requestedBars);
      return;
   }

   int totalAvailableBars = Bars;
   if (totalAvailableBars <= 0) totalAvailableBars = 2000;

   if (InpSyncCandleBars > 0 && InpSyncCandleBars < totalAvailableBars)
   {
      totalAvailableBars = InpSyncCandleBars;
   }

   int batchSize = 3000;
   for (int start = totalAvailableBars; start > 0; start -= batchSize)
   {
      int currentCount = MathMin(batchSize, start);
      int currentStart = start - currentCount;
      SendCandlesBatch(currentStart, currentCount);
   }
}

//+------------------------------------------------------------------+
//| Polling Sinyal Pending dari TradingForge                         |
//+------------------------------------------------------------------+
void PollSignals()
{
   string activeUrl = GetActiveUrl();
   string url = activeUrl + "/api.php?action=mt5_poll_signals&api_key=" + GetActiveApiKey()
              + "&symbol=" + Symbol()
              + "&bid=" + DoubleToString(Bid, Digits)
              + "&ask=" + DoubleToString(Ask, Digits);
   char postData[];
   char resultData[];
   string resultHeaders;

   ResetLastError();
   int res = WebRequest("GET", url, "Accept: application/json\r\n", 4000, postData, resultData, resultHeaders);
   m_lastHttpStatus = res;
   m_lastErrorCode = GetLastError();

   if (res != 200)
   {
      if (m_lastErrorCode == 4014 || m_lastErrorCode == 4060)
      {
         m_webRequestAllowed = false;
         m_lastExecStatus = "Tunggu Izin WebRequest (Error " + IntegerToString(m_lastErrorCode) + ")";
      }
      return;
   }

   m_webRequestAllowed = true;
   m_consecutiveErrors = 0;
   g_activeUrl = activeUrl;

   string response = CharArrayToString(resultData, 0, WHOLE_ARRAY, CP_UTF8);
   if (StringLen(response) == 0 || response == "[]" || response == "{\"signals\":[]}")
   {
      return;
   }

   ProcessSignalResponse(response);
}

//+------------------------------------------------------------------+
//| Parse dan Eksekusi Respon Sinyal                                 |
//+------------------------------------------------------------------+
void ProcessSignalResponse(string json)
{
   int searchPos = 0;
   while (true)
   {
      int objStart = StringFind(json, "{", searchPos);
      if (objStart < 0) break;
      int objEnd = StringFind(json, "}", objStart);
      if (objEnd < 0) break;

      string objStr = StringSubstr(json, objStart, objEnd - objStart + 1);
      ExecuteSingleSignal(objStr);

      searchPos = objEnd + 1;
   }
}

//+------------------------------------------------------------------+
//| Eksekusi 1 Sinyal Tunggal di MT4                                 |
//+------------------------------------------------------------------+
void ExecuteSingleSignal(string objJson)
{
   string signalId   = ExtractJsonValue(objJson, "signalId");
   if (StringLen(signalId) == 0) signalId = ExtractJsonValue(objJson, "id");
   string tradeId    = ExtractJsonValue(objJson, "tradeId");
   string rawSymbol  = ExtractJsonValue(objJson, "symbol");
   string orderType  = ExtractJsonValue(objJson, "orderType");
   string actionType = ExtractJsonValue(objJson, "action");
   if (StringLen(actionType) == 0) actionType = "ORDER_CREATE";

   long remainingSec = (long)StringToInteger(ExtractJsonValue(objJson, "remainingSec"));
   if (remainingSec <= 0) remainingSec = (long)StringToInteger(ExtractJsonValue(objJson, "expirationSec"));

   double entryPrice = StringToDouble(ExtractJsonValue(objJson, "entryPrice"));
   double stopLoss   = StringToDouble(ExtractJsonValue(objJson, "stopLoss"));
   double takeProfit = StringToDouble(ExtractJsonValue(objJson, "takeProfit"));
   double sigLot     = StringToDouble(ExtractJsonValue(objJson, "lot"));

   if (StringLen(rawSymbol) == 0) rawSymbol = "XAUUSD";
   string brokerSymbol = ResolveBrokerSymbol(rawSymbol);

   double lot = sigLot;
   if (lot <= 0)
   {
      lot = MarketInfo(brokerSymbol, MODE_MINLOT);
      if (lot <= 0) lot = 0.01;
   }
   lot = NormalizeLot(brokerSymbol, lot);

   // 1. Handle Pembatalan Global (RESET)
   if (actionType == "ORDER_CANCEL_ALL" || tradeId == "ALL")
   {
      CancelAllPendingOrders();
      ReportExecution(signalId, tradeId, 0, brokerSymbol, "CANCEL_ALL", 0, 0, 0, 0, 0, "EXECUTED", "Semua pending order MT4 magic berhasil dibatalkan");
      UpdateChartDashboard();
      return;
   }

   string ticketStr = ExtractJsonValue(objJson, "ticket");
   int signalTicket = (int)StringToInteger(ticketStr);
   if (signalTicket <= 0 && StringLen(tradeId) > 0 && StringToInteger(tradeId) > 0 && StringLen(tradeId) <= 12)
   {
      signalTicket = (int)StringToInteger(tradeId);
   }

   // 2. Handle Penutupan Langsung Berdasarkan Tiket (Smart Recovery Offset / Direct Close)
   if (actionType == "ORDER_CLOSE_BY_TICKET" || (actionType == "ORDER_CLOSE" && signalTicket > 0))
   {
      if (signalTicket > 0)
      {
         if (OrderSelect(signalTicket, SELECT_BY_TICKET, MODE_TRADES) && OrderCloseTime() == 0)
         {
            int oType = OrderType();
            if (oType == OP_BUY || oType == OP_SELL)
            {
               double closePrice = (oType == OP_BUY) ? MarketInfo(OrderSymbol(), MODE_BID) : MarketInfo(OrderSymbol(), MODE_ASK);
               bool closedOk = OrderClose(signalTicket, OrderLots(), closePrice, InpMaxSlippagePoints, clrGold);
               if (closedOk)
               {
                  Print("🔒 [TradingForge MT4 EA] Sukses menutup posisi MT4 #", signalTicket, " (Smart Recovery Offset)");
                  ReportExecution(signalId, tradeId, signalTicket, brokerSymbol, "CLOSE", 0, closePrice, 0, 0, OrderLots(), "SUCCESS", "Position closed by ticket on MT4");
               }
               else
               {
                  int err = GetLastError();
                  ReportExecution(signalId, tradeId, signalTicket, brokerSymbol, "CLOSE", 0, 0, 0, 0, OrderLots(), "FAILED", "MT4 OrderClose Error " + IntegerToString(err));
               }
            }
            else
            {
               bool delOk = OrderDelete(signalTicket);
               ReportExecution(signalId, tradeId, signalTicket, brokerSymbol, "CANCEL", 0, 0, 0, 0, OrderLots(), delOk ? "SUCCESS" : "FAILED", "Pending order deleted by ticket on MT4");
            }
         }
         else
         {
            ReportExecution(signalId, tradeId, signalTicket, brokerSymbol, "CLOSE", 0, 0, 0, 0, 0, "SUCCESS_ALREADY_EXISTS", "Order already closed on MT4");
         }
         UpdateChartDashboard();
         return;
      }
   }

   // 3. Handle Pembatalan atau Penutupan Berdasarkan Signal / Trade ID
   if (actionType == "ORDER_CLOSE" || actionType == "ORDER_CANCEL")
   {
      CloseOrCancelBySignal(signalId, tradeId, brokerSymbol);
      UpdateChartDashboard();
      return;
   }

   // 4. Handle Test Koneksi (TEST_PING)
   if (actionType == "TEST_PING" || tradeId == "TEST_PING" || orderType == "TEST_PING")
   {
      Alert("🔔 [TradingForge MT4 v2.00] KONEKSI BERHASIL!\nWeb TradingForge terhubung aktif dengan EA MT4.");
      PlaySound("alert.wav");
      double bid = MarketInfo(brokerSymbol, MODE_BID);
      if (bid <= 0) bid = Bid;
      m_lastExecStatus = "Test Koneksi Berhasil (" + TimeToString(TimeCurrent(), TIME_SECONDS) + ")";
      UpdateChartDashboard();
      ReportExecution(signalId, tradeId, 0, brokerSymbol, "TEST_PING", bid, bid, 0, 0, 0.01, "EXECUTED", "Handshake koneksi MT4 EA berhasil diverifikasi");
      return;
   }

   // 5. Cek Duplikasi Order
   if (actionType == "ORDER_CREATE" && IsOrderAlreadyPlaced(signalId, tradeId))
   {
      ReportExecution(signalId, tradeId, 0, brokerSymbol, orderType, entryPrice, entryPrice, stopLoss, takeProfit, lot, "SUCCESS_ALREADY_EXISTS", "Order already active in MT4");
      return;
   }

   if (remainingSec > 0 && remainingSec < 60)
   {
      ReportExecution(signalId, tradeId, 0, brokerSymbol, orderType, entryPrice, entryPrice, stopLoss, takeProfit, lot, "REJECTED_EXPIRED", "Order signal already expired");
      return;
   }

   int digits = (int)MarketInfo(brokerSymbol, MODE_DIGITS);
   if (digits <= 0) digits = Digits;
   entryPrice = NormalizeDouble(entryPrice, digits);
   stopLoss   = NormalizeDouble(stopLoss, digits);
   takeProfit = NormalizeDouble(takeProfit, digits);

   double stopsLevel = MarketInfo(brokerSymbol, MODE_STOPLEVEL);
   double point = MarketInfo(brokerSymbol, MODE_POINT);
   if (point <= 0) point = Point;
   double minDistance = MathMax(stopsLevel * point, 20 * point);
   double maxDrift = MathMax(InpMaxSlippagePoints * point, 30 * point);

   double currentBid = MarketInfo(brokerSymbol, MODE_BID);
   double currentAsk = MarketInfo(brokerSymbol, MODE_ASK);
   if (currentBid <= 0) currentBid = Bid;
   if (currentAsk <= 0) currentAsk = Ask;

   if (orderType == "BUY_LIMIT" && currentAsk > 0 && entryPrice >= currentAsk)
   {
      double diff = entryPrice - currentAsk;
      if (diff > maxDrift)
      {
         ReportExecution(signalId, tradeId, 0, brokerSymbol, orderType, entryPrice, currentAsk, stopLoss, takeProfit, lot, "REJECTED_STALE_PRICE", "Limit price deviated too far");
         return;
      }
      if (!InpAllowMarketOrder) return;
      orderType = "BUY";
   }
   else if (orderType == "SELL_LIMIT" && currentBid > 0 && entryPrice <= currentBid)
   {
      double diff = currentBid - entryPrice;
      if (diff > maxDrift)
      {
         ReportExecution(signalId, tradeId, 0, brokerSymbol, orderType, entryPrice, currentBid, stopLoss, takeProfit, lot, "REJECTED_STALE_PRICE", "Limit price deviated too far");
         return;
      }
      if (!InpAllowMarketOrder) return;
      orderType = "SELL";
   }

   // Validasi Stops Level Pending Order
   if (orderType == "BUY_LIMIT" || orderType == "BUY_STOP")
   {
      if (stopLoss > 0 && (entryPrice - stopLoss) < minDistance)
         stopLoss = NormalizeDouble(entryPrice - minDistance - (10 * point), digits);
      if (takeProfit > 0 && (takeProfit - entryPrice) < minDistance)
         takeProfit = NormalizeDouble(entryPrice + minDistance + (10 * point), digits);
   }
   else if (orderType == "SELL_LIMIT" || orderType == "SELL_STOP")
   {
      if (stopLoss > 0 && (stopLoss - entryPrice) < minDistance)
         stopLoss = NormalizeDouble(entryPrice + minDistance + (10 * point), digits);
      if (takeProfit > 0 && (entryPrice - takeProfit) < minDistance)
         takeProfit = NormalizeDouble(entryPrice - minDistance - (10 * point), digits);
   }

   datetime expBrokerTime = 0;
   if (remainingSec >= 900)
   {
      expBrokerTime = (datetime)(TimeCurrent() + remainingSec);
   }

   string shortId = (StringLen(tradeId) > 0) ? StringSubstr(tradeId, 0, 22) : StringSubstr(signalId, 0, 22);
   string comment = "TF_" + shortId;

   int cmd = -1;
   double sendPrice = entryPrice;
   if (orderType == "BUY_LIMIT")
   {
      if (!InpAllowPendingOrder) return;
      cmd = OP_BUYLIMIT;
   }
   else if (orderType == "SELL_LIMIT")
   {
      if (!InpAllowPendingOrder) return;
      cmd = OP_SELLLIMIT;
   }
   else if (orderType == "BUY_STOP")
   {
      if (!InpAllowPendingOrder) return;
      cmd = OP_BUYSTOP;
   }
   else if (orderType == "SELL_STOP")
   {
      if (!InpAllowPendingOrder) return;
      cmd = OP_SELLSTOP;
   }
   else if (orderType == "BUY")
   {
      if (!InpAllowMarketOrder) return;
      cmd = OP_BUY;
      sendPrice = currentAsk;
      expBrokerTime = 0;
   }
   else if (orderType == "SELL")
   {
      if (!InpAllowMarketOrder) return;
      cmd = OP_SELL;
      sendPrice = currentBid;
      expBrokerTime = 0;
   }

   if (cmd < 0) return;

   ResetLastError();
   int ticket = OrderSend(brokerSymbol, cmd, lot, sendPrice, InpMaxSlippagePoints, stopLoss, takeProfit, comment, InpMagicNumber, expBrokerTime, (cmd == OP_BUY || cmd == OP_BUYLIMIT || cmd == OP_BUYSTOP) ? clrDodgerBlue : clrCrimson);
   if (ticket < 0 && expBrokerTime > 0)
   {
      // Retry tanpa expiration jika broker MT4 menolak expiration pada pending order
      ticket = OrderSend(brokerSymbol, cmd, lot, sendPrice, InpMaxSlippagePoints, stopLoss, takeProfit, comment, InpMagicNumber, 0, (cmd == OP_BUY || cmd == OP_BUYLIMIT || cmd == OP_BUYSTOP) ? clrDodgerBlue : clrCrimson);
   }

   if (ticket > 0)
   {
      m_totalExecuted++;
      m_lastSignalInfo = orderType + " " + brokerSymbol + " @" + DoubleToString(sendPrice, digits) + " (#" + IntegerToString(ticket) + ")";
      m_lastExecStatus = "Sukses Eksekusi Tiket #" + IntegerToString(ticket);
      Print("✅ [TradingForge MT4 EA] BERHASIL EKSEKUSI MT4! Tiket: #", ticket, " @ ", sendPrice);
      ReportExecution(signalId, tradeId, ticket, brokerSymbol, orderType, entryPrice, sendPrice, stopLoss, takeProfit, lot, "EXECUTED", "Order successfully executed on MT4 live");
   }
   else
   {
      int errCode = GetLastError();
      string errMsg = "MT4 OrderSend Error " + IntegerToString(errCode);
      m_lastExecStatus = "Gagal: " + errMsg;
      Print("❌ [TradingForge MT4 EA] GAGAL Eksekusi MT4: ", errMsg);
      ReportExecution(signalId, tradeId, 0, brokerSymbol, orderType, entryPrice, 0, stopLoss, takeProfit, lot, "FAILED", errMsg);
   }

   UpdateChartDashboard();
}

//+------------------------------------------------------------------+
//| Cek apakah order dengan ID sinyal ini sudah ada di MT4          |
//+------------------------------------------------------------------+
bool IsOrderAlreadyPlaced(string signalId, string tradeId)
{
   string shortSig = StringSubstr(signalId, 0, 16);
   string shortTrade = (StringLen(tradeId) > 0) ? StringSubstr(tradeId, 0, 20) : "";

   int total = OrdersTotal();
   for (int i = 0; i < total; i++)
   {
      if (OrderSelect(i, SELECT_BY_POS, MODE_TRADES))
      {
         if (OrderMagicNumber() == InpMagicNumber)
         {
            string comm = OrderComment();
            if ((StringLen(shortSig) > 0 && StringFind(comm, shortSig) >= 0) ||
                (StringLen(shortTrade) > 0 && StringFind(comm, shortTrade) >= 0))
            {
               return true;
            }
         }
      }
   }
   return false;
}

//+------------------------------------------------------------------+
//| Tutup Posisi atau Batalkan Pending Order berdasarkan Sinyal     |
//+------------------------------------------------------------------+
void CloseOrCancelBySignal(string signalId, string tradeId, string symbol)
{
   string shortSig = StringSubstr(signalId, 0, 16);
   string shortTrade = (StringLen(tradeId) > 0) ? StringSubstr(tradeId, 0, 20) : "";

   for (int i = OrdersTotal() - 1; i >= 0; i--)
   {
      if (OrderSelect(i, SELECT_BY_POS, MODE_TRADES))
      {
         if (OrderMagicNumber() == InpMagicNumber)
         {
            string comm = OrderComment();
            if ((StringLen(shortSig) > 0 && StringFind(comm, shortSig) >= 0) ||
                (StringLen(shortTrade) > 0 && StringFind(comm, shortTrade) >= 0))
            {
               int oType = OrderType();
               int tkt = OrderTicket();
               if (oType == OP_BUY || oType == OP_SELL)
               {
                  double cp = (oType == OP_BUY) ? MarketInfo(OrderSymbol(), MODE_BID) : MarketInfo(OrderSymbol(), MODE_ASK);
                  bool ok = OrderClose(tkt, OrderLots(), cp, InpMaxSlippagePoints, clrYellow);
                  if (ok) Print("🔒 [TradingForge MT4 EA] Posisi #", tkt, " ditutup sesuai sinyal.");
               }
               else
               {
                  bool ok = OrderDelete(tkt);
                  if (ok) Print("🗑️ [TradingForge MT4 EA] Pending Order #", tkt, " dibatalkan sesuai sinyal.");
               }
            }
         }
      }
   }
}

//+------------------------------------------------------------------+
//| Batalkan Semua Pending Order Magic Ini (Global Reset)            |
//+------------------------------------------------------------------+
void CancelAllPendingOrders()
{
   int deleted = 0;
   for (int i = OrdersTotal() - 1; i >= 0; i--)
   {
      if (OrderSelect(i, SELECT_BY_POS, MODE_TRADES))
      {
         int oType = OrderType();
         if (OrderMagicNumber() == InpMagicNumber && oType > OP_SELL)
         {
            if (OrderDelete(OrderTicket()))
            {
               deleted++;
            }
         }
      }
   }
   Print("ℹ️ [TradingForge MT4 EA] Total pending order dibatalkan: ", deleted);
}

//+------------------------------------------------------------------+
//| Lapor Hasil Eksekusi Balik ke TradingForge Server               |
//+------------------------------------------------------------------+
void ReportExecution(string signalId, string tradeId, int ticket, string symbol, string orderType,
                     double reqPrice, double execPrice, double sl, double tp, double lot,
                     string status, string comment)
{
   string url = GetActiveUrl() + "/api.php?action=mt5_report_execution";

   string json = "{";
   json += "\"apiKey\":\"" + GetActiveApiKey() + "\",";
   json += "\"platform\":\"MT4\",";
   json += "\"signalId\":\"" + EscapeJson(signalId) + "\",";
   json += "\"tradeId\":\"" + EscapeJson(tradeId) + "\",";
   json += "\"ticket\":" + IntegerToString(ticket) + ",";
   json += "\"symbol\":\"" + EscapeJson(symbol) + "\",";
   json += "\"orderType\":\"" + EscapeJson(orderType) + "\",";
   json += "\"requestedPrice\":" + DoubleToString(reqPrice, 2) + ",";
   json += "\"executedPrice\":" + DoubleToString(execPrice, 2) + ",";
   json += "\"stopLoss\":" + DoubleToString(sl, 2) + ",";
   json += "\"takeProfit\":" + DoubleToString(tp, 2) + ",";
   json += "\"lot\":" + DoubleToString(lot, 2) + ",";
   json += "\"status\":\"" + EscapeJson(status) + "\",";
   json += "\"account\":" + IntegerToString(AccountNumber()) + ",";
   json += "\"broker\":\"" + EscapeJson(AccountCompany()) + "\",";
   json += "\"comment\":\"" + EscapeJson(comment) + "\",";
   json += "\"timestamp\":" + IntegerToString((long)TimeCurrent());
   json += "}";

   char postData[];
   char resultData[];
   string resultHeaders;
   StringToCharArray(json, postData, 0, WHOLE_ARRAY, CP_UTF8);
   if (ArraySize(postData) > 0)
      ArrayResize(postData, ArraySize(postData) - 1);

   WebRequest("POST", url, "Content-Type: application/json\r\n", 5000, postData, resultData, resultHeaders);
}

//+------------------------------------------------------------------+
//| Helper Normalisasi Lot sesuai spesifikasi simbol broker          |
//+------------------------------------------------------------------+
double NormalizeLot(string symbol, double lot)
{
   double minLot  = MarketInfo(symbol, MODE_MINLOT);
   double maxLot  = MarketInfo(symbol, MODE_MAXLOT);
   double stepLot = MarketInfo(symbol, MODE_LOTSTEP);

   if (minLot <= 0) minLot = 0.01;
   if (maxLot <= 0) maxLot = 100.0;
   if (stepLot <= 0) stepLot = 0.01;

   lot = MathMax(minLot, MathMin(maxLot, lot));
   lot = MathFloor(lot / stepLot) * stepLot;

   int stepDecimals = 2;
   if (stepLot == 0.1) stepDecimals = 1;
   else if (stepLot == 1.0) stepDecimals = 0;

   return NormalizeDouble(lot, stepDecimals);
}

//+------------------------------------------------------------------+
//| Helper Ekstraksi Nilai dari String JSON Sederhana                |
//+------------------------------------------------------------------+
string ExtractJsonValue(string json, string key)
{
   string needle = "\"" + key + "\":";
   int pos = StringFind(json, needle);
   if (pos < 0) return "";

   int valStart = pos + StringLen(needle);
   while (valStart < StringLen(json) && (StringGetCharacter(json, valStart) == ' ' || StringGetCharacter(json, valStart) == '\t'))
   {
      valStart++;
   }

   ushort firstChar = StringGetCharacter(json, valStart);
   if (firstChar == '\"')
   {
      valStart++;
      int valEnd = StringFind(json, "\"", valStart);
      if (valEnd < 0) return "";
      return StringSubstr(json, valStart, valEnd - valStart);
   }
   else
   {
      int valEnd = valStart;
      while (valEnd < StringLen(json))
      {
         ushort c = StringGetCharacter(json, valEnd);
         if (c == ',' || c == '}' || c == ']' || c == '\r' || c == '\n') break;
         valEnd++;
      }
      string res = StringSubstr(json, valStart, valEnd - valStart);
      res = StringTrimLeft(res);
      res = StringTrimRight(res);
      return res;
   }
}

//+------------------------------------------------------------------+
//| Escape Karakter untuk String JSON                                |
//+------------------------------------------------------------------+
string EscapeJson(string str)
{
   StringReplace(str, "\\", "\\\\");
   StringReplace(str, "\"", "\\\"");
   StringReplace(str, "\r", "");
   StringReplace(str, "\n", " ");
   return str;
}
