//+------------------------------------------------------------------+
//|                                     TradingForge_Receiver.mq5    |
//|                                  Copyright 2026, TradingForge AI |
//|                                https://trading-forge.srv1125423.hstgr.cloud/ |
//+------------------------------------------------------------------+
#property copyright   "Copyright 2026, TradingForge AI"
#property link        "https://trading-forge.srv1125423.hstgr.cloud/"
#property version     "2.00"
#property description "Auto-Trade Bridge, Pure Broker Candlestick Feed & TradingForge Governed Margin Used Lot Engine EA."
#property description "Mendukung sinkronisasi posisi running dua arah MT5 <-> TradingForge, penyelamatan posisi minus (Smart Recovery Offset), adaptasi otomatis pair & timeframe, penentuan lot 100% dari Margin Used TradingForge, dan 100% download candle broker."

#include <Trade\Trade.mqh>
#include <Trade\SymbolInfo.mqh>

//--- Input Parameters
input group "=== [TRADINGFORGE SERVER SETTINGS] ==="
input string   InpServerUrl         = "https://trading-forge.srv1125423.hstgr.cloud"; // URL Server TradingForge (Hosting atau http://localhost/trading)
input string   InpApiKey            = "tf_live_3cf375561b08a7fa";                     // API Key / Connection Token (dari Dashboard TradingForge)
input int      InpPollIntervalSec   = 2;                                               // Frekuensi Polling Sinyal (detik)
input int      InpHeartbeatSec      = 10;                                              // Frekuensi Heartbeat Akun (detik)

input group "=== [SINKRONISASI CANDLESTICK BROKER KE TRADINGFORGE] ==="
input bool     InpSyncCandles       = true;                                            // Otomatis Kirim Candlestick Broker ke TradingForge
input int      InpSyncCandleBars    = 0;                                               // Jumlah Bar Candlestick yang Dikirim (0 = Download Semua Bar Terdeteksi di Broker)
input int      InpCandleSyncSec     = 15;                                              // Interval Sinkronisasi Candlestick Berkala (detik)

input group "=== [MANAJEMEN TRANSAKSI & RISK] ==="
input ulong    InpMagicNumber       = 777888;                                          // Magic Number Unik EA
input int      InpMaxSlippagePoints = 30;                                              // Toleransi Slippage (Points)
input string   InpTradeComment      = "TradingForge_Live";                             // Komentar Order MT5

input group "=== [SIMBOL & FILTER] ==="
input bool     InpAutoSymbolMapping = true;                                            // Otomatis Deteksi Prefix/Suffix Simbol Broker (cth: XAUUSDm, GOLD)
input string   InpCustomSymbolMap   = "";                                              // Manual Simbol Mapping (kosongkan jika otomatis)
input bool     InpAllowPendingOrder = true;                                            // Izinkan Eksekusi Pending Order (Buy/Sell Limit/Stop)
input bool     InpAllowMarketOrder  = true;                                            // Izinkan Eksekusi Market Order Langsung

//--- Global Variables
CTrade         m_trade;
CSymbolInfo    m_symInfo;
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
   StringTrimLeft(url);
   StringTrimRight(url);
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
   StringTrimLeft(k);
   StringTrimRight(k);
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
void   ConfigureTradeFilling(string symbol);
string ResolveBrokerSymbol(string standardSymbol);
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
void   ReportExecution(string signalId, string tradeId, ulong ticket, string symbol, string orderType,
                       double reqPrice, double execPrice, double sl, double tp, double lot,
                       string status, string comment);
double NormalizeLot(string symbol, double lot);
string ExtractJsonValue(string json, string key);
string EscapeJson(string str);
string GetTimeframeString(ENUM_TIMEFRAMES period);
string BuildCandlesJson(int count);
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
      Print("✅ [TradingForge EA] Handshake BERHASIL melalui: ", clean, " (HTTP 200)");
      return true;
   }
   return false;
}

//+------------------------------------------------------------------+
//| Auto-deteksi URL server yang dapat dijangkau                     |
//+------------------------------------------------------------------+
void AutoDetectWorkingUrl()
{
   string primary = GetCleanServerUrl(InpServerUrl);

   // 1. Coba Primary URL dari Input Parameter
   if (ProbeCandidateUrl(primary)) return;

   // Jika diblokir oleh MT5 (Error 4014 atau 4060), tandai izin belum diberikan
   if (m_lastErrorCode == 4014 || m_lastErrorCode == 4060)
   {
      m_webRequestAllowed = false;
      m_lastExecStatus = "Tunggu Izin WebRequest (Error " + IntegerToString(m_lastErrorCode) + ")";
      return;
   }

   // 2. Jika primary adalah HTTPS, coba versi HTTP (solusi ampuh untuk Wine TLS/SSL)
   if (StringFind(primary, "https://") == 0)
   {
      string httpAlt = "http://" + StringSubstr(primary, 8);
      if (ProbeCandidateUrl(httpAlt)) return;
   }

   // 3. Coba internal Docker network hostname jika berada di VPS yang sama
   if (ProbeCandidateUrl("http://tradingforge-web")) return;

   // 4. Coba localhost Laragon & XAMPP (Localhost development)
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
   Print("🚀 [TradingForge Receiver EA v1.31] Inisialisasi Terminal MT5...");
   Print("• Server URL Target: ", cleanUrl);
   Print("• Akun Login       : ", AccountInfoInteger(ACCOUNT_LOGIN), " | Broker: ", AccountInfoString(ACCOUNT_COMPANY));
   Print("• Saldo Akun       : ", AccountInfoDouble(ACCOUNT_BALANCE), " ", AccountInfoString(ACCOUNT_CURRENCY));
   Print("• API Key Aktif    : ", GetActiveApiKey());
   Print("═══════════════════════════════════════════════════════════════════");

   string activeKey = GetActiveApiKey();
   if (StringLen(activeKey) == 0)
   {
      Alert("⚠️ [TradingForge EA] API Key belum diisi!\nSilakan masukkan API Key dari Dashboard TradingForge di input parameter EA.");
      Print("❌ [TradingForge EA] Gagal start: InpApiKey kosong.");
      return(INIT_PARAMETERS_INCORRECT);
   }

   // Konfigurasi CTrade
   m_trade.SetExpertMagicNumber(InpMagicNumber);
   m_trade.SetDeviationInPoints(InpMaxSlippagePoints);
   ConfigureTradeFilling(_Symbol);

   // Uji koneksi awal & auto-deteksi jalur terbaik
   AutoDetectWorkingUrl();

   if (m_lastErrorCode == 4014 || m_lastErrorCode == 4060)
   {
      m_webRequestAllowed = false;
      m_lastExecStatus = "Tunggu Izin WebRequest (Error " + IntegerToString(m_lastErrorCode) + ")";
      string msg = "⚠️ [TradingForge EA] WebRequest diblokir oleh MT5 (Error " + IntegerToString(m_lastErrorCode) + ")!\n\n" +
                   "Langkah Mengaktifkan WebRequest:\n" +
                   "1. Buka menu Tools -> Options -> Expert Advisors di MT5.\n" +
                   "2. Centang 'Allow WebRequest for listed URL'.\n" +
                   "3. Tambahkan: " + cleanUrl + "\n" +
                   "4. Klik OK. EA akan otomatis terhubung!";
      Print(msg);
   }

   // Set Timer setiap 1 detik
   EventSetTimer(1);
   m_lastHeartbeat = 0;
   m_lastPoll = 0;
   m_lastCandleSync = 0;

   // Kirim heartbeat awal langsung saat OnInit
   SendHeartbeat();
   m_lastHeartbeat = TimeLocal();

   UpdateChartDashboard();
   if (InpSyncCandles)
   {
      SendCandles(0); // 0 = Full initial sync semua bar
      m_lastCandleSync = TimeLocal();
      m_lastBarTime = iTime(_Symbol, _Period, 0);
   }
   return(INIT_SUCCEEDED);
}

//+------------------------------------------------------------------+
//| Expert deinitialization function                                 |
//+------------------------------------------------------------------+
void OnDeinit(const int reason)
{
   EventKillTimer();
   Comment(""); // Bersihkan on-chart comment HUD
   Print("🛑 [TradingForge Receiver EA] Dihentikan. Alasan: ", reason);
}

//+------------------------------------------------------------------+
//| Expert timer function                                            |
//+------------------------------------------------------------------+
void OnTimer()
{
   datetime now = TimeLocal();
   if (now <= 0) now = TimeCurrent();

   // 1. Kirim Heartbeat berkala (setiap InpHeartbeatSec detik)
   if (now - m_lastHeartbeat >= InpHeartbeatSec || m_lastHeartbeat == 0 || StringLen(g_activeUrl) == 0)
   {
      SendHeartbeat();
      m_lastHeartbeat = now;
   }

   // 2. Poll Sinyal Baru
   if (now - m_lastPoll >= InpPollIntervalSec || m_lastPoll == 0)
   {
      PollSignals();
      m_lastPoll = now;
   }

   // 2b. Sinkronisasi Candlestick Broker ke TradingForge
   static datetime lastFullSyncTime = 0;
   if (InpSyncCandles)
   {
      bool needFullSync = (lastFullSyncTime == 0 || (now - lastFullSyncTime >= 120));
      bool needFastSync = (now - m_lastCandleSync >= InpCandleSyncSec || m_lastCandleSync == 0);

      if (needFullSync)
      {
         SendCandles(0); // 0 = Full sync semua bar yang terdeteksi di broker
         lastFullSyncTime = now;
         m_lastCandleSync = now;
      }
      else if (needFastSync)
      {
         SendCandles(50); // Incremental update 50 bar terkini
         m_lastCandleSync = now;
      }
   }

   // 3. Perbarui On-Chart Dashboard HUD
   UpdateChartDashboard();
}

//+------------------------------------------------------------------+
//| Expert tick function                                             |
//+------------------------------------------------------------------+
void OnTick()
{
   if (!InpSyncCandles) return;

   datetime currentBarTime = iTime(_Symbol, _Period, 0);
   if (currentBarTime != m_lastBarTime)
   {
      m_lastBarTime = currentBarTime;
      SendCandles(0); // Bar baru terbentuk! Kirim full history bar ke TradingForge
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

   double bal = AccountInfoDouble(ACCOUNT_BALANCE);
   double eq  = AccountInfoDouble(ACCOUNT_EQUITY);
   string cur = AccountInfoString(ACCOUNT_CURRENCY);

   string hud = "";
   hud += "╔════════════════════════════════════════════════════════════════════╗\n";
   hud += "║           TRADINGFORGE AI — METATRADER 5 LIVE BRIDGE EA            ║\n";
   hud += "╚════════════════════════════════════════════════════════════════════╝\n";
   hud += "  🟢 Status Server   : " + statusStr + "\n";
   hud += "  🌐 URL Server MT5  : " + currentUrl + "\n";
   hud += "  🔑 API Key VPS     : " + maskedKey + "\n";
   hud += "  🏦 Broker & Server : " + AccountInfoString(ACCOUNT_COMPANY) + " (" + AccountInfoString(ACCOUNT_SERVER) + ")\n";
   hud += "  👤 Akun Login      : #" + IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN)) + " [" + cur + "]\n";
   hud += "  💰 Saldo / Equity  : $" + DoubleToString(bal, 2) + " / $" + DoubleToString(eq, 2) + "\n";
   hud += "  🎯 Simbol / Magic  : " + _Symbol + " | #" + IntegerToString(InpMagicNumber) + "\n";
   hud += "  ⚡ Total Eksekusi  : " + IntegerToString(m_totalExecuted) + " Order Sukses\n";
   hud += "  📊 Sinyal Terakhir : " + m_lastSignalInfo + "\n";
   hud += "  📡 Status Terakhir : " + m_lastExecStatus + "\n";
   int detectedBars = iBars(_Symbol, _Period);
   string barStr = (InpSyncCandleBars <= 0) ? (IntegerToString(detectedBars) + " Bar (Semua Terdeteksi)") : (IntegerToString(InpSyncCandleBars) + " Bar");
   hud += "  🛡️ Manajemen Lot   : Margin Used Protocol (Ditentukan TradingForge)\n";
   hud += "  ⏱️ Waktu Terminal  : " + TimeToString(TimeCurrent(), TIME_DATE | TIME_SECONDS) + "\n";
   hud += "══════════════════════════════════════════════════════════════════════\n";
   hud += "  💡 Auto-Trading Aktif • Lot Margin Used Video 10 • Pure Candlestick Feed\n";

   Comment(hud);
}

//+------------------------------------------------------------------+
//| Deteksi Tipe Filling Order Broker Secara Dinamis                 |
//+------------------------------------------------------------------+
void ConfigureTradeFilling(string symbol)
{
   uint filling = (uint)SymbolInfoInteger(symbol, SYMBOL_FILLING_MODE);
   if ((filling & SYMBOL_FILLING_FOK) != 0)
   {
      m_trade.SetTypeFilling(ORDER_FILLING_FOK);
   }
   else if ((filling & SYMBOL_FILLING_IOC) != 0)
   {
      m_trade.SetTypeFilling(ORDER_FILLING_IOC);
   }
   else
   {
      m_trade.SetTypeFilling(ORDER_FILLING_RETURN);
   }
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

   // Cek simbol saat ini pada chart
   if (StringFind(_Symbol, standardSymbol) >= 0 || (standardSymbol == "XAUUSD" && StringFind(_Symbol, "GOLD") >= 0))
   {
      return _Symbol;
   }

   // Cek exact match
   if (SymbolInfoDouble(standardSymbol, SYMBOL_BID) > 0)
   {
      return standardSymbol;
   }

   // Cari variasi simbol di Market Watch (XAUUSDm, XAUUSD.raw, GOLD, XAUUSDe, etc.)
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

   return standardSymbol;
}

//+------------------------------------------------------------------+
//| Format seluruh posisi running di MT5 menjadi array JSON          |
//+------------------------------------------------------------------+
string BuildOpenPositionsJson()
{
   string json = "[";
   int total = PositionsTotal();
   bool first = true;
   for (int i = 0; i < total; i++)
   {
      ulong ticket = PositionGetTicket(i);
      if (ticket > 0)
      {
         if (!first) StringAdd(json, ",");
         first = false;
         ENUM_POSITION_TYPE pType = (ENUM_POSITION_TYPE)PositionGetInteger(POSITION_TYPE);
         string pTypeStr = (pType == POSITION_TYPE_BUY) ? "BUY" : "SELL";
         string pSym = PositionGetString(POSITION_SYMBOL);
         double pVol = PositionGetDouble(POSITION_VOLUME);
         double pOpen = PositionGetDouble(POSITION_PRICE_OPEN);
         double pCurr = PositionGetDouble(POSITION_PRICE_CURRENT);
         double pSl = PositionGetDouble(POSITION_SL);
         double pTp = PositionGetDouble(POSITION_TP);
         double pProfit = PositionGetDouble(POSITION_PROFIT);
         double pSwap = PositionGetDouble(POSITION_SWAP);
         long pMagic = PositionGetInteger(POSITION_MAGIC);
         long pTime = PositionGetInteger(POSITION_TIME);
         string pComm = EscapeJson(PositionGetString(POSITION_COMMENT));

         StringAdd(json, StringFormat(
            "{\"ticket\":%I64d,\"time\":%I64d,\"symbol\":\"%s\",\"type\":\"%s\",\"volume\":%.2f,\"openPrice\":%.*f,\"currentPrice\":%.*f,\"sl\":%.*f,\"tp\":%.*f,\"profit\":%.2f,\"swap\":%.2f,\"magic\":%I64d,\"comment\":\"%s\"}",
            (long)ticket, pTime, pSym, pTypeStr, pVol, _Digits, pOpen, _Digits, pCurr, _Digits, pSl, _Digits, pTp, pProfit, pSwap, pMagic, pComm
         ));
      }
   }
   StringAdd(json, "]");
   return json;
}

//+------------------------------------------------------------------+
//| Format seluruh pending order di MT5 menjadi array JSON           |
//+------------------------------------------------------------------+
string BuildPendingOrdersJson()
{
   string json = "[";
   int total = OrdersTotal();
   bool first = true;
   for (int i = 0; i < total; i++)
   {
      ulong ticket = OrderGetTicket(i);
      if (ticket > 0)
      {
         if (!first) StringAdd(json, ",");
         first = false;
         ENUM_ORDER_TYPE oType = (ENUM_ORDER_TYPE)OrderGetInteger(ORDER_TYPE);
         string oTypeStr = "PENDING";
         if (oType == ORDER_TYPE_BUY_LIMIT) oTypeStr = "BUY_LIMIT";
         else if (oType == ORDER_TYPE_SELL_LIMIT) oTypeStr = "SELL_LIMIT";
         else if (oType == ORDER_TYPE_BUY_STOP) oTypeStr = "BUY_STOP";
         else if (oType == ORDER_TYPE_SELL_STOP) oTypeStr = "SELL_STOP";

         string oSym = OrderGetString(ORDER_SYMBOL);
         double oVol = OrderGetDouble(ORDER_VOLUME_INITIAL);
         double oOpen = OrderGetDouble(ORDER_PRICE_OPEN);
         double oSl = OrderGetDouble(ORDER_SL);
         double oTp = OrderGetDouble(ORDER_TP);
         long oMagic = OrderGetInteger(ORDER_MAGIC);
         long oTime = OrderGetInteger(ORDER_TIME_SETUP);
         string oComm = EscapeJson(OrderGetString(ORDER_COMMENT));

         StringAdd(json, StringFormat(
            "{\"ticket\":%I64d,\"time\":%I64d,\"symbol\":\"%s\",\"type\":\"%s\",\"volume\":%.2f,\"openPrice\":%.*f,\"sl\":%.*f,\"tp\":%.*f,\"magic\":%I64d,\"comment\":\"%s\"}",
            (long)ticket, oTime, oSym, oTypeStr, oVol, _Digits, oOpen, _Digits, oSl, _Digits, oTp, oMagic, oComm
         ));
      }
   }
   StringAdd(json, "]");
   return json;
}

//+------------------------------------------------------------------+
//| Siapkan JSON Heartbeat                                           |
//+------------------------------------------------------------------+
string BuildHeartbeatJson()
{
   string json = "{";
   json += "\"apiKey\":\"" + GetActiveApiKey() + "\",";
   json += "\"login\":" + IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN)) + ",";
   json += "\"broker\":\"" + EscapeJson(AccountInfoString(ACCOUNT_COMPANY)) + "\",";
   json += "\"server\":\"" + EscapeJson(AccountInfoString(ACCOUNT_SERVER)) + "\",";
   json += "\"currency\":\"" + EscapeJson(AccountInfoString(ACCOUNT_CURRENCY)) + "\",";
   json += "\"balance\":" + DoubleToString(AccountInfoDouble(ACCOUNT_BALANCE), 2) + ",";
   json += "\"equity\":" + DoubleToString(AccountInfoDouble(ACCOUNT_EQUITY), 2) + ",";
   json += "\"leverage\":" + IntegerToString(AccountInfoInteger(ACCOUNT_LEVERAGE)) + ",";
   json += "\"terminalBuild\":" + IntegerToString(TerminalInfoInteger(TERMINAL_BUILD)) + ",";
   json += "\"magicNumber\":" + IntegerToString(InpMagicNumber) + ",";
   json += "\"bid\":" + DoubleToString(SymbolInfoDouble(_Symbol, SYMBOL_BID), _Digits) + ",";
   json += "\"ask\":" + DoubleToString(SymbolInfoDouble(_Symbol, SYMBOL_ASK), _Digits) + ",";
   json += "\"chartSymbol\":\"" + EscapeJson(_Symbol) + "\",";
   json += "\"timeframe\":\"" + GetTimeframeString(_Period) + "\",";
   json += "\"digits\":" + IntegerToString(_Digits) + ",";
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

      // Cek jika server meminta full sync candlestick (misal data di server < 500 bar)
      static datetime lastServerFullSync = 0;
      string hbResp = CharArrayToString(resultData, 0, WHOLE_ARRAY, CP_UTF8);
      if (InpSyncCandles && (StringFind(hbResp, "\"requireFullSync\":true") >= 0 || StringFind(hbResp, "\"requireFullSync\": true") >= 0))
      {
         datetime nowLocal = TimeLocal();
         if (nowLocal - lastServerFullSync >= 60 || lastServerFullSync == 0)
         {
            Print("🔄 [TradingForge EA] Server meminta full sync candlestick! Mengunduh riwayat bar broker...");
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
         // Coba auto-fallback ke jalur lain jika jalur saat ini bermasalah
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
         Print("⚠️ [TradingForge EA] Gagal kirim heartbeat (HTTP ", res, ", Error: ", m_lastErrorCode, ") ke: ", url);
      }
   }
}

//+------------------------------------------------------------------+
//| Konversi ENUM_TIMEFRAMES ke string kode timeframe                |
//+------------------------------------------------------------------+
string GetTimeframeString(ENUM_TIMEFRAMES period)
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
   ArraySetAsSeries(rates, false); // Index 0 adalah bar tertua, index copied-1 adalah bar terkini
   int copied = CopyRates(_Symbol, _Period, startPos, count, rates);
   if (copied <= 0)
   {
      return "[]";
   }

   // Pre-allocate buffer memori untuk transmisi super cepat (0ms) & cegah lag Wine
   string json = "";
   StringReserve(json, copied * 95 + 10);
   StringAdd(json, "[");

   for (int i = 0; i < copied; i++)
   {
      if (i > 0) StringAdd(json, ",");
      StringAdd(json, StringFormat("{\"time\":%I64d,\"open\":%.*f,\"high\":%.*f,\"low\":%.*f,\"close\":%.*f,\"volume\":%I64d}",
         (long)rates[i].time,
         _Digits, rates[i].open,
         _Digits, rates[i].high,
         _Digits, rates[i].low,
         _Digits, rates[i].close,
         (long)rates[i].tick_volume
      ));
   }
   StringAdd(json, "]");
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
   jsonPayload += "\"login\":" + IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN)) + ",";
   jsonPayload += "\"broker\":\"" + EscapeJson(AccountInfoString(ACCOUNT_COMPANY)) + "\",";
   jsonPayload += "\"server\":\"" + EscapeJson(AccountInfoString(ACCOUNT_SERVER)) + "\",";
   jsonPayload += "\"symbol\":\"" + EscapeJson(_Symbol) + "\",";
   jsonPayload += "\"timeframe\":\"" + GetTimeframeString(_Period) + "\",";
   jsonPayload += "\"digits\":" + IntegerToString(_Digits) + ",";
   jsonPayload += "\"bid\":" + DoubleToString(SymbolInfoDouble(_Symbol, SYMBOL_BID), _Digits) + ",";
   jsonPayload += "\"ask\":" + DoubleToString(SymbolInfoDouble(_Symbol, SYMBOL_ASK), _Digits) + ",";
   jsonPayload += "\"candles\":" + candlesArrayJson;
   jsonPayload += "}";

   char postData[];
   char resultData[];
   string resultHeaders;
   StringToCharArray(jsonPayload, postData, 0, WHOLE_ARRAY, CP_UTF8);
   ArrayResize(postData, ArraySize(postData) - 1);

   ResetLastError();
   int res = WebRequest("POST", url, "Content-Type: application/json\r\n", 8000, postData, resultData, resultHeaders);
   if (res == 200)
   {
      m_consecutiveErrors = 0;
      Print("✅ [TradingForge EA] Candlestick berhasil disinkronkan ke TradingForge (Offset: ", IntegerToString(startPos), ", Count: ", IntegerToString(count), " bar)");
      return true;
   }
   else
   {
      Print("⚠️ [TradingForge EA] Gagal kirim candlestick. HTTP: ", res, ", Err: ", GetLastError());
      return false;
   }
}

//+------------------------------------------------------------------+
//| Kirim Candlestick Broker ke Server TradingForge (100% Download)  |
//+------------------------------------------------------------------+
void SendCandles(int requestedBars = 0)
{
   if (requestedBars > 0)
   {
      SendCandlesBatch(0, requestedBars);
      return;
   }

   // Deteksi total seluruh bar yang tersedia di broker untuk symbol & timeframe aktif
   int totalAvailableBars = iBars(_Symbol, _Period);
   if (totalAvailableBars <= 0)
   {
      totalAvailableBars = (int)SeriesInfoInteger(_Symbol, _Period, SERIES_BARS_COUNT);
   }
   if (totalAvailableBars <= 0) totalAvailableBars = 2000; // Fallback jika history terminal sedang dimuat

   if (InpSyncCandleBars > 0 && InpSyncCandleBars < totalAvailableBars)
   {
      totalAvailableBars = InpSyncCandleBars;
   }

   int batchSize = 5000;
   // Kirim dari bar tertua ke bar terkini agar SQLite dan file JSON terisi 100%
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
   double curBid = SymbolInfoDouble(_Symbol, SYMBOL_BID);
   double curAsk = SymbolInfoDouble(_Symbol, SYMBOL_ASK);
   string url = activeUrl + "/api.php?action=mt5_poll_signals&api_key=" + GetActiveApiKey()
              + "&symbol=" + _Symbol
              + "&bid=" + DoubleToString(curBid, _Digits)
              + "&ask=" + DoubleToString(curAsk, _Digits);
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

   // Eksekusi tiap sinyal dalam response JSON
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
//| Eksekusi 1 Sinyal Tunggal                                        |
//+------------------------------------------------------------------+
void ExecuteSingleSignal(string objJson)
{
   string signalId   = ExtractJsonValue(objJson, "signalId");
   if (StringLen(signalId) == 0) signalId = ExtractJsonValue(objJson, "id");
   string tradeId    = ExtractJsonValue(objJson, "tradeId");
   string rawSymbol  = ExtractJsonValue(objJson, "symbol");
   string orderType  = ExtractJsonValue(objJson, "orderType");
   string actionType = ExtractJsonValue(objJson, "action"); // ORDER_CREATE, ORDER_CLOSE, ORDER_CANCEL, ORDER_CANCEL_ALL
   if (StringLen(actionType) == 0) actionType = "ORDER_CREATE";

   long remainingSec = (long)StringToInteger(ExtractJsonValue(objJson, "remainingSec"));
   if (remainingSec <= 0) remainingSec = (long)StringToInteger(ExtractJsonValue(objJson, "expirationSec"));

   double entryPrice = StringToDouble(ExtractJsonValue(objJson, "entryPrice"));
   double stopLoss   = StringToDouble(ExtractJsonValue(objJson, "stopLoss"));
   double takeProfit = StringToDouble(ExtractJsonValue(objJson, "takeProfit"));
   double sigLot     = StringToDouble(ExtractJsonValue(objJson, "lot"));

   if (StringLen(rawSymbol) == 0) rawSymbol = "XAUUSD";
   string brokerSymbol = ResolveBrokerSymbol(rawSymbol);

   // Tentukan Lot Size: 100% Ditentukan oleh TradingForge via Teori Margin Used (Johnpaul77 Video 10)
   double lot = sigLot;
   if (lot <= 0)
   {
      lot = SymbolInfoDouble(brokerSymbol, SYMBOL_VOLUME_MIN);
      if (lot <= 0) lot = 0.01;
   }

   // Validasi Lot sesuai batasan & step broker
   lot = NormalizeLot(brokerSymbol, lot);

   // Handle Pembatalan Global (RESET)
   if (actionType == "ORDER_CANCEL_ALL" || tradeId == "ALL")
   {
      Print("🧹 [TradingForge EA] Menerima instruksi RESET: Membatalkan semua pending order magic #", InpMagicNumber);
      CancelAllPendingOrders();
      ReportExecution(signalId, tradeId, 0, brokerSymbol, "CANCEL_ALL", 0, 0, 0, 0, 0, "EXECUTED", "Semua pending order magic berhasil dibatalkan");
      UpdateChartDashboard();
      return;
   }

   string ticketStr = ExtractJsonValue(objJson, "ticket");
   ulong signalTicket = (ulong)StringToInteger(ticketStr);
   if (signalTicket <= 0 && StringLen(tradeId) > 0 && StringToInteger(tradeId) > 0 && StringLen(tradeId) <= 15)
   {
      signalTicket = (ulong)StringToInteger(tradeId);
   }

   // Handle Penutupan Langsung Berdasarkan Tiket (Smart Recovery Offset / Direct Close)
   if (actionType == "ORDER_CLOSE_BY_TICKET" || (actionType == "ORDER_CLOSE" && signalTicket > 0))
   {
      if (signalTicket > 0)
      {
         bool closedOk = false;
         if (PositionSelectByTicket(signalTicket))
         {
            closedOk = m_trade.PositionClose(signalTicket);
            if (closedOk)
            {
               Print("🔒 [TradingForge EA] Sukses menutup posisi MT5 #", signalTicket, " (Smart Recovery Offset / Close by Ticket)");
               ReportExecution(signalId, tradeId, signalTicket, brokerSymbol, "CLOSE", 0, 0, 0, 0, 0, "SUCCESS", "Position closed by ticket");
            }
            else
            {
               Print("❌ [TradingForge EA] Gagal menutup posisi MT5 #", signalTicket, ": ", m_trade.ResultRetcodeDescription());
               ReportExecution(signalId, tradeId, signalTicket, brokerSymbol, "CLOSE", 0, 0, 0, 0, 0, "FAILED", m_trade.ResultRetcodeDescription());
            }
         }
         else if (OrderSelect(signalTicket))
         {
            closedOk = m_trade.OrderDelete(signalTicket);
            if (closedOk)
            {
               Print("🗑️ [TradingForge EA] Sukses membatalkan pending order #", signalTicket);
               ReportExecution(signalId, tradeId, signalTicket, brokerSymbol, "CANCEL", 0, 0, 0, 0, 0, "SUCCESS", "Pending order deleted by ticket");
            }
            else
            {
               ReportExecution(signalId, tradeId, signalTicket, brokerSymbol, "CANCEL", 0, 0, 0, 0, 0, "FAILED", m_trade.ResultRetcodeDescription());
            }
         }
         else
         {
            Print("ℹ️ [TradingForge EA] Posisi/Order #", signalTicket, " sudah tidak aktif di broker.");
            ReportExecution(signalId, tradeId, signalTicket, brokerSymbol, "CLOSE", 0, 0, 0, 0, 0, "SUCCESS_ALREADY_EXISTS", "Order already closed or not found");
         }
         UpdateChartDashboard();
         return;
      }
   }

   // Handle Pembatalan atau Penutupan Spesifik Berdasarkan Signal / Trade ID
   if (actionType == "ORDER_CLOSE" || actionType == "ORDER_CANCEL")
   {
      CloseOrCancelBySignal(signalId, tradeId, brokerSymbol);
      UpdateChartDashboard();
      return;
   }

   // Handle Test Koneksi (TEST_PING) dari Dashboard Web
   if (actionType == "TEST_PING" || tradeId == "TEST_PING" || orderType == "TEST_PING")
   {
      Print("🧪 [TradingForge EA] Menerima instruksi TEST KONEKSI dari Web TradingForge! ID: ", signalId);
      
      // 1. Munculkan Native Alert Jendela Pop-up dengan Suara di MT5
      Alert("🔔 [TradingForge v1.31] KONEKSI BERHASIL!\nWeb TradingForge terhubung aktif dengan EA MT5.");
      PlaySound("alert.wav");
      
      // 2. Ambil harga Bid terkini
      double bid = SymbolInfoDouble(brokerSymbol, SYMBOL_BID);
      int digits = (int)SymbolInfoInteger(brokerSymbol, SYMBOL_DIGITS);
      if (bid <= 0) bid = 4000.0;
      
      m_lastExecStatus = "Test Koneksi Berhasil (" + TimeToString(TimeCurrent(), TIME_SECONDS) + ")";
      UpdateChartDashboard();
      
      // 3. Laporkan kembali ke server TradingForge tanpa memasang order dummy yang langsung dihapus
      ReportExecution(signalId, tradeId, 0, brokerSymbol, "TEST_PING", bid, bid, 0, 0, 0.01, "EXECUTED", "Handshake koneksi MT5 EA berhasil diverifikasi");
      return;
   }

   Print("⚡ [TradingForge EA] Menerima Sinyal: ", orderType, " ", brokerSymbol, " @ ", entryPrice,
         " | SL: ", stopLoss, " | TP: ", takeProfit, " | Lot: ", lot, " (ID: ", signalId, ")");

   // Cek apakah order ini sudah pernah diproses di terminal MT5 ini (berdasarkan Magic & Comment)
   if (actionType == "ORDER_CREATE" && IsOrderAlreadyPlaced(signalId, tradeId))
   {
      Print("ℹ️ [TradingForge EA] Order dengan Signal ID ", signalId, " sudah aktif di MT5. Skip duplikasi.");
      ReportExecution(signalId, tradeId, 0, brokerSymbol, orderType, entryPrice, entryPrice, stopLoss, takeProfit, lot, "SUCCESS_ALREADY_EXISTS", "Order already active in MT5");
      return;
   }

   // Cek masa berlaku sinyal (Expired Safeguard)
   if (remainingSec > 0 && remainingSec < 60)
   {
      Print("⚠️ [TradingForge EA] Sinyal (ID: ", signalId, ") sudah expired (sisa ", remainingSec, " detik). Order DIBATALKAN.");
      ReportExecution(signalId, tradeId, 0, brokerSymbol, orderType, entryPrice, entryPrice, stopLoss, takeProfit, lot, "REJECTED_EXPIRED", "Order signal already expired");
      return;
   }

   // Konfigurasi Filling mode broker untuk simbol ini
   ConfigureTradeFilling(brokerSymbol);

   int digits = (int)SymbolInfoInteger(brokerSymbol, SYMBOL_DIGITS);
   entryPrice = NormalizeDouble(entryPrice, digits);
   stopLoss   = NormalizeDouble(stopLoss, digits);
   takeProfit = NormalizeDouble(takeProfit, digits);

   // Validasi Stops Level agar tidak ditolak broker (Error 10016 / INVALID_STOPS)
   long stopsLevel = SymbolInfoInteger(brokerSymbol, SYMBOL_TRADE_STOPS_LEVEL);
   double point = SymbolInfoDouble(brokerSymbol, SYMBOL_POINT);
   double minDistance = MathMax(stopsLevel * point, 20 * point);
   double maxDrift = MathMax(InpMaxSlippagePoints * point, 30 * point);

   double currentBid = SymbolInfoDouble(brokerSymbol, SYMBOL_BID);
   double currentAsk = SymbolInfoDouble(brokerSymbol, SYMBOL_ASK);

   // Perlindungan KETAT terhadap Stale Order (Harga Lampau / Usang):
   if (orderType == "BUY_LIMIT")
   {
      if (currentAsk > 0 && entryPrice >= currentAsk)
      {
         double diff = entryPrice - currentAsk;
         if (diff > maxDrift)
         {
            Print("❌ [TradingForge EA] BUY LIMIT DITOLAK: Harga pasar saat ini (Ask: ", currentAsk, 
                  ") sudah jauh di bawah entry (", entryPrice, "), selisih: ", diff, " > batas slippage ", maxDrift, 
                  ". Ini adalah sinyal harga lampau!");
            ReportExecution(signalId, tradeId, 0, brokerSymbol, orderType, entryPrice, currentAsk, stopLoss, takeProfit, lot, 
                            "REJECTED_STALE_PRICE", "Limit price deviated too far from current market price");
            return;
         }
         else
         {
            if (!InpAllowMarketOrder)
            {
               Print("ℹ️ [TradingForge EA] BUY LIMIT menyentuh Ask pasar tapi InpAllowMarketOrder dinonaktifkan. Skip.");
               return;
            }
            if (stopLoss > 0 && stopLoss >= (currentAsk - minDistance))
            {
               Print("❌ [TradingForge EA] BUY LIMIT konversi ke Market ditolak: SL (", stopLoss, ") tidak valid terhadap Ask pasar (", currentAsk, ")");
               ReportExecution(signalId, tradeId, 0, brokerSymbol, orderType, entryPrice, currentAsk, stopLoss, takeProfit, lot, 
                               "REJECTED_INVALID_STOPS", "Stop loss invalid for market execution");
               return;
            }
            Print("ℹ️ [TradingForge EA] Harga Ask pasar (", currentAsk, ") menyentuh Entry BUY LIMIT (", entryPrice, ") dalam toleransi slippage. Mengeksekusi Market BUY.");
            orderType = "BUY";
         }
      }
   }
   else if (orderType == "SELL_LIMIT")
   {
      if (currentBid > 0 && entryPrice <= currentBid)
      {
         double diff = currentBid - entryPrice;
         if (diff > maxDrift)
         {
            Print("❌ [TradingForge EA] SELL LIMIT DITOLAK: Harga pasar saat ini (Bid: ", currentBid, 
                  ") sudah jauh di atas entry (", entryPrice, "), selisih: ", diff, " > batas slippage ", maxDrift, 
                  ". Ini adalah sinyal harga lampau!");
            ReportExecution(signalId, tradeId, 0, brokerSymbol, orderType, entryPrice, currentBid, stopLoss, takeProfit, lot, 
                            "REJECTED_STALE_PRICE", "Limit price deviated too far from current market price");
            return;
         }
         else
         {
            if (!InpAllowMarketOrder)
            {
               Print("ℹ️ [TradingForge EA] SELL LIMIT menyentuh Bid pasar tapi InpAllowMarketOrder dinonaktifkan. Skip.");
               return;
            }
            if (stopLoss > 0 && stopLoss <= (currentBid + minDistance))
            {
               Print("❌ [TradingForge EA] SELL LIMIT konversi ke Market ditolak: SL (", stopLoss, ") tidak valid terhadap Bid pasar (", currentBid, ")");
               ReportExecution(signalId, tradeId, 0, brokerSymbol, orderType, entryPrice, currentBid, stopLoss, takeProfit, lot, 
                               "REJECTED_INVALID_STOPS", "Stop loss invalid for market execution");
               return;
            }
            Print("ℹ️ [TradingForge EA] Harga Bid pasar (", currentBid, ") menyentuh Entry SELL LIMIT (", entryPrice, ") dalam toleransi slippage. Mengeksekusi Market SELL.");
            orderType = "SELL";
         }
      }
   }

   // Validasi Stops Level untuk Market Order
   if (orderType == "BUY")
   {
      if (stopLoss > 0 && stopLoss >= (currentAsk - minDistance))
      {
         Print("❌ [TradingForge EA] Market BUY ditolak: SL (", stopLoss, ") tidak valid terhadap Ask pasar (", currentAsk, ")");
         ReportExecution(signalId, tradeId, 0, brokerSymbol, orderType, entryPrice, currentAsk, stopLoss, takeProfit, lot, 
                         "REJECTED_INVALID_STOPS", "Stop loss invalid for market execution");
         return;
      }
      if (takeProfit > 0 && takeProfit <= (currentAsk + minDistance))
         takeProfit = 0;
   }
   else if (orderType == "SELL")
   {
      if (stopLoss > 0 && stopLoss <= (currentBid + minDistance))
      {
         Print("❌ [TradingForge EA] Market SELL ditolak: SL (", stopLoss, ") tidak valid terhadap Bid pasar (", currentBid, ")");
         ReportExecution(signalId, tradeId, 0, brokerSymbol, orderType, entryPrice, currentBid, stopLoss, takeProfit, lot, 
                         "REJECTED_INVALID_STOPS", "Stop loss invalid for market execution");
         return;
      }
      if (takeProfit > 0 && takeProfit >= (currentBid - minDistance))
         takeProfit = 0;
   }
   // Validasi Stops Level untuk Pending Order
   else if (orderType == "BUY_LIMIT" || orderType == "BUY_STOP")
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

   // Tentukan Waktu Kedaluwarsa Pending Order di Broker MT5
   ENUM_ORDER_TYPE_TIME orderTimeType = ORDER_TIME_GTC;
   datetime expBrokerTime = 0;
   if (remainingSec >= 60)
   {
      orderTimeType = ORDER_TIME_SPECIFIED;
      expBrokerTime = (datetime)(TimeCurrent() + remainingSec);
      Print("⏳ [TradingForge EA] Pending order diatur dengan Expired broker: ", TimeToString(expBrokerTime, TIME_DATE|TIME_MINUTES|TIME_SECONDS), " (Sisa ", (double)remainingSec / 3600.0, " jam)");
   }

   // Format comment unik berbasis tradeId atau signalId (maks 31 karakter MT5)
   string shortId = (StringLen(tradeId) > 0) ? StringSubstr(tradeId, 0, 24) : StringSubstr(signalId, 0, 24);
   string comment = "TF_" + shortId;

   bool success = false;
   ulong ticket = 0;
   double execPrice = entryPrice;
   string errMsg = "";

   if (actionType == "ORDER_CREATE")
   {
      if (orderType == "BUY_LIMIT")
      {
         if (!InpAllowPendingOrder) return;
         if (entryPrice >= currentAsk - minDistance)
         {
            Print("⚠️ [TradingForge EA] Entry BUY LIMIT (", entryPrice, ") terlalu dekat atau di atas Ask (", currentAsk, "). Order dibatalkan.");
            return;
         }
         success = m_trade.BuyLimit(lot, entryPrice, brokerSymbol, stopLoss, takeProfit, orderTimeType, expBrokerTime, comment);
      }
      else if (orderType == "SELL_LIMIT")
      {
         if (!InpAllowPendingOrder) return;
         if (entryPrice <= currentBid + minDistance)
         {
            Print("⚠️ [TradingForge EA] Entry SELL LIMIT (", entryPrice, ") terlalu dekat atau di bawah Bid (", currentBid, "). Order dibatalkan.");
            return;
         }
         success = m_trade.SellLimit(lot, entryPrice, brokerSymbol, stopLoss, takeProfit, orderTimeType, expBrokerTime, comment);
      }
      else if (orderType == "BUY_STOP")
      {
         if (!InpAllowPendingOrder) return;
         if (entryPrice <= currentAsk + minDistance)
         {
            Print("⚠️ [TradingForge EA] Entry BUY STOP (", entryPrice, ") terlalu dekat atau di bawah Ask (", currentAsk, "). Order dibatalkan.");
            return;
         }
         success = m_trade.BuyStop(lot, entryPrice, brokerSymbol, stopLoss, takeProfit, orderTimeType, expBrokerTime, comment);
      }
      else if (orderType == "SELL_STOP")
      {
         if (!InpAllowPendingOrder) return;
         if (entryPrice >= currentBid - minDistance)
         {
            Print("⚠️ [TradingForge EA] Entry SELL STOP (", entryPrice, ") terlalu dekat atau di atas Bid (", currentBid, "). Order dibatalkan.");
            return;
         }
         success = m_trade.SellStop(lot, entryPrice, brokerSymbol, stopLoss, takeProfit, orderTimeType, expBrokerTime, comment);
      }
      else if (orderType == "BUY")
      {
         if (!InpAllowMarketOrder) return;
         success = m_trade.Buy(lot, brokerSymbol, 0, stopLoss, takeProfit, comment);
      }
      else if (orderType == "SELL")
      {
         if (!InpAllowMarketOrder) return;
         success = m_trade.Sell(lot, brokerSymbol, 0, stopLoss, takeProfit, comment);
      }
      else
      {
         Print("⚠️ [TradingForge EA] Tipe order tidak dikenali: ", orderType);
         return;
      }

      if (success)
      {
         ticket = m_trade.ResultOrder();
         if (ticket == 0) ticket = m_trade.ResultDeal();
         execPrice = m_trade.ResultPrice();
         if (execPrice == 0) execPrice = entryPrice;

         m_totalExecuted++;
         m_lastSignalInfo = orderType + " " + brokerSymbol + " @" + DoubleToString(execPrice, digits) + " (#" + IntegerToString(ticket) + ")";
         m_lastExecStatus = "Sukses Eksekusi Tiket #" + IntegerToString(ticket);

         Print("✅ [TradingForge EA] BERHASIL EKSEKUSI MT5! Tiket: #", ticket, " @ ", execPrice);
         ReportExecution(signalId, tradeId, ticket, brokerSymbol, orderType, entryPrice, execPrice, stopLoss, takeProfit, lot, "EXECUTED", "Order successfully executed on MT5 live");
      }
      else
      {
         errMsg = m_trade.ResultRetcodeDescription();
         m_lastExecStatus = "Gagal: " + errMsg;
         Print("❌ [TradingForge EA] GAGAL Eksekusi MT5: ", errMsg, " (Code: ", m_trade.ResultRetcode(), ")");
         ReportExecution(signalId, tradeId, 0, brokerSymbol, orderType, entryPrice, 0, stopLoss, takeProfit, lot, "FAILED", errMsg);
      }
   }

   UpdateChartDashboard();
}

//+------------------------------------------------------------------+
//| Cek apakah order dengan ID sinyal ini sudah ada di MT5          |
//+------------------------------------------------------------------+
bool IsOrderAlreadyPlaced(string signalId, string tradeId)
{
   string shortSig = StringSubstr(signalId, 0, 16);
   string shortTrade = (StringLen(tradeId) > 0) ? StringSubstr(tradeId, 0, 20) : "";

   // Cek pending orders
   int totalOrders = OrdersTotal();
   for (int i = 0; i < totalOrders; i++)
   {
      ulong ticket = OrderGetTicket(i);
      if (ticket > 0)
      {
         if (OrderGetInteger(ORDER_MAGIC) == InpMagicNumber)
         {
            string comm = OrderGetString(ORDER_COMMENT);
            if ((StringLen(shortSig) > 0 && StringFind(comm, shortSig) >= 0) ||
                (StringLen(shortTrade) > 0 && StringFind(comm, shortTrade) >= 0))
            {
               return true;
            }
         }
      }
   }

   // Cek open positions
   int totalPos = PositionsTotal();
   for (int i = 0; i < totalPos; i++)
   {
      ulong ticket = PositionGetTicket(i);
      if (ticket > 0)
      {
         if (PositionGetInteger(POSITION_MAGIC) == InpMagicNumber)
         {
            string comm = PositionGetString(POSITION_COMMENT);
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

   // Batalkan Pending Order
   for (int i = OrdersTotal() - 1; i >= 0; i--)
   {
      ulong ticket = OrderGetTicket(i);
      if (ticket > 0 && OrderGetInteger(ORDER_MAGIC) == InpMagicNumber)
      {
         string comm = OrderGetString(ORDER_COMMENT);
         if ((StringLen(shortSig) > 0 && StringFind(comm, shortSig) >= 0) ||
             (StringLen(shortTrade) > 0 && StringFind(comm, shortTrade) >= 0))
         {
            m_trade.OrderDelete(ticket);
            Print("🗑️ [TradingForge EA] Pending Order #", ticket, " dibatalkan sesuai sinyal (", shortSig, " / ", shortTrade, ").");
         }
      }
   }

   // Tutup Posisi Running
   for (int i = PositionsTotal() - 1; i >= 0; i--)
   {
      ulong ticket = PositionGetTicket(i);
      if (ticket > 0 && PositionGetInteger(POSITION_MAGIC) == InpMagicNumber)
      {
         string comm = PositionGetString(POSITION_COMMENT);
         if ((StringLen(shortSig) > 0 && StringFind(comm, shortSig) >= 0) ||
             (StringLen(shortTrade) > 0 && StringFind(comm, shortTrade) >= 0))
         {
            m_trade.PositionClose(ticket);
            Print("🔒 [TradingForge EA] Posisi #", ticket, " ditutup sesuai sinyal (", shortSig, " / ", shortTrade, ").");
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
      ulong ticket = OrderGetTicket(i);
      if (ticket > 0 && OrderGetInteger(ORDER_MAGIC) == InpMagicNumber)
      {
         if (m_trade.OrderDelete(ticket))
         {
            deleted++;
            Print("🗑️ [TradingForge EA] Pending Order #", ticket, " berhasil dibatalkan.");
         }
      }
   }
   Print("ℹ️ [TradingForge EA] Total pending order dibatalkan: ", deleted);
}

//+------------------------------------------------------------------+
//| Lapor Hasil Eksekusi Balik ke TradingForge Server               |
//+------------------------------------------------------------------+
void ReportExecution(string signalId, string tradeId, ulong ticket, string symbol, string orderType,
                     double reqPrice, double execPrice, double sl, double tp, double lot,
                     string status, string comment)
{
   string url = GetActiveUrl() + "/api.php?action=mt5_report_execution";

   string json = "{";
   json += "\"apiKey\":\"" + GetActiveApiKey() + "\",";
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
   json += "\"account\":" + IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN)) + ",";
   json += "\"broker\":\"" + EscapeJson(AccountInfoString(ACCOUNT_COMPANY)) + "\",";
   json += "\"comment\":\"" + EscapeJson(comment) + "\",";
   json += "\"timestamp\":" + IntegerToString((long)TimeCurrent());
   json += "}";

   char postData[];
   char resultData[];
   string resultHeaders;
   StringToCharArray(json, postData, 0, WHOLE_ARRAY, CP_UTF8);
   ArrayResize(postData, ArraySize(postData) - 1);

   int res = WebRequest("POST", url, "Content-Type: application/json\r\n", 5000, postData, resultData, resultHeaders);
   if (res == 200)
   {
      Print("📡 [TradingForge EA] Laporan eksekusi tiket #", ticket, " sukses terkirim ke server TradingForge!");
   }
   else
   {
      Print("⚠️ [TradingForge EA] Gagal kirim laporan eksekusi (HTTP ", res, ")");
   }
}

//+------------------------------------------------------------------+
//| Helper Normalisasi Lot sesuai spesifikasi simbol broker          |
//+------------------------------------------------------------------+
double NormalizeLot(string symbol, double lot)
{
   double minLot  = SymbolInfoDouble(symbol, SYMBOL_VOLUME_MIN);
   double maxLot  = SymbolInfoDouble(symbol, SYMBOL_VOLUME_MAX);
   double stepLot = SymbolInfoDouble(symbol, SYMBOL_VOLUME_STEP);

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
      StringTrimLeft(res);
      StringTrimRight(res);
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
