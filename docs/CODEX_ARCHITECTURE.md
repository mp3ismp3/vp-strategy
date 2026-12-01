# VP Strategy — Codex 架構記憶

> 本文件是 Codex 的 repository map，描述目前程式碼的實際邊界、資料流與變更入口。開始任何修改前先讀本文件與根目錄 `AGENTS.md`；若兩者與程式碼不一致，以程式碼為準並同步修正文檔。

## 1. 系統定位與不變條件

這是一個以 Market Auction Theory 為核心的美股分析平台。Python 分析層以同步批次工作為主，資料主要落在 JSON；Web 產品層使用 Next.js、Supabase、NextAuth、Stripe 與 Upstash。

核心不變條件：

- Python 分析流程保持同步，不引入 async 資料管線。
- Scanner 與 Accumulation 是獨立分析系統，不互相 import。
- 依賴關係遵守第 3 節矩陣；策略之間不可互相 import，`regime/` 不可依賴 `strategies/`。
- `StrategySignal`、`scan_results.json` 與既有 accumulation state 欄位須向後相容。
- 策略計算不可使用未來資料；測試不可連線 yfinance、Telegram、Teams、Stripe 或 Supabase。
- `data/accum_state.json` 是 CI 持久狀態，日常開發不可手動修改或提交。

## 2. Repository 地圖

```text
vp-strategy/
├── core/                         # 市場資料、純指標、VP、auction primitives、signal contract
├── regime/                       # 市況分類與策略信任權重
├── strategies/                   # VP/VWAP/Trend 與 Accumulation 分析
│   └── accumulation/             # score、phase、trigger、tracker、通知格式
├── scoring/                      # legacy/intraday confidence scoring
├── notifications/                # Telegram、Teams transport/format adapter
├── services/
│   ├── frontend/                 # Next.js Web app、API routes、auth/paywall/rate limit
│   └── telegram-bot/             # Telegram webhook bot 與訂閱者通知 router
├── data/                         # runtime JSON/cache；不是業務邏輯來源碼
├── tests/                        # Python pytest，使用 synthetic data/mock
├── docs/                         # 設計、部署、訂閱與本架構文件
├── deploy/                       # Docker Compose 與環境範本
├── .github/workflows/            # tests、daily scan、pre-market、manual backtest
└── *.py                          # batch entry points、backtests、export/upload jobs
```

## 3. 核心 Python 分層

### `config.py`

集中管理掃描標的與經回測調校的預設值：`SYMBOLS`、`SECTOR_MAP`、`DEFAULT_CFG`、`SCORING_WEIGHTS`、`REGIME_THRESHOLDS`。`CPO / Silicon Photonics` 是 Scanner 使用的互斥產業分類，並由 `services/frontend/src/lib/categories.ts` mirror。`BINANCE_EQUITY_SYMBOLS` 保存已核對的 Binance Equity TradFi underlying ticker universe；結算資產後綴不進入分析 schema，新增標的仍併入共用 `SYMBOLS`，並以互斥產業分類及對應 sector benchmark 供 Scanner、Accumulation、盤前、MACD 與 backtest 共用。變更預設值、權重或門檻必須跑相關測試及 `python backtest_multi.py`。

### `core/`

- `data_provider.py`：`DataProvider` abstraction 與 `YahooProvider`；提供日線/盤中 batch download、欄位正規化和本地 cache。
- `data.py`：較簡單的 yfinance 單檔/批次下載 helper，仍被部分流程使用。
- `indicators.py`：純計算層。包含 VP、ATR、VWAP/AVWAP、Donchian、EMA、trend bias、MACD divergence、FVG 等。
- `vp_multitf.py`：將日線 resample 成周/月線，計算 daily/weekly/monthly VP 與價格位置。
- `auction.py`：VA migration、Initial Balance、single prints、poor highs/lows。
- `market_context.py`：取得 VIX、SPY 狀態等市場背景。
- `signal.py`：`StrategySignal` 與 `TRACK_MAP` 的公共契約。
- `base_strategy.py`：所有正式策略的抽象介面 `detect(df, cfg, market_ctx)`。

此層應保持可測、低副作用；指標計算不得 import strategy、scoring、UI 或通知模組。

### 允許依賴矩陣

| Importer | 可依賴 | 不可依賴／備註 |
|---|---|---|
| `core/indicators.py`, `core/vp_multitf.py`, `core/auction.py` | core 內較底層模組與第三方數值套件 | 不得依賴 regime、strategies、scoring、UI、通知 |
| `core/data_provider.py`, `core/data.py`, `core/market_context.py` | config、第三方資料來源、cache/file IO | 這些是 core 的 IO 邊界，不宣稱為純函數 |
| `regime/` | config、core indicators | 不得依賴 strategies 或 scoring |
| `strategies/vp_signals.py`, `vwap_signals.py`, `trend_signals.py` | config、core、regime（需要時） | 策略檔彼此不得 import；不得依賴 scoring |
| `strategies/inst_trend.py` | config、core | 可被 legacy scoring 使用，不得反向 import scoring |
| `strategies/accumulation/` | 同子系統 config/helpers、數值套件 | 與 VP/VWAP/Trend strategies 保持獨立，不依賴 scoring |
| `scoring/confidence.py` | config、core、`strategies.inst_trend` | `strategies.inst_trend` 是目前 legacy 例外；不要形成反向依賴 |
| 根目錄 entry points | 上述分析層、notifications | 負責 orchestration 與輸出，不應被分析層反向 import |
| frontend、bot、upload jobs | JSON/Supabase/API contracts | downstream consumer，不得成為策略計算依賴 |

若新增依賴不符合矩陣，先調整設計；不要把現有 `scoring → strategies.inst_trend` 誤判成待順手修正的 bug。

### `regime/`

`engine.py` 產生 `RegimeState`，把市場分為 `range`、`trend`、`expansion`、`compression`，並正規化 VP/VWAP/TrendFollowing 的 trust。只能依賴 config 與 core 指標。

### `strategies/`

- `vp_signals.py`：VA Rejection、Failed Auction、Breakout Retest/Acceptance 等 VP 訊號。
- `vwap_signals.py`：VWAP Deviation/Reclaim、AVWAP Pullback 等。
- `trend_signals.py`：Compression Breakout、EMA Cross 等 trend signals。
- `inst_trend.py`：institutional trend/market structure 計算與策略封裝。
- `accumulation/`：另一套有跨日 state 的 Wyckoff pipeline，詳見第 5 節。

每個正式 strategy 都繼承 `BaseStrategy`，回傳 `list[StrategySignal]`；新增 signal type 時同步更新 `TRACK_MAP` 和測試。

### `scoring/`

`confidence.py` 為 legacy/盤中流程提供 regime、stock factors 與信心評分。它不是 Accumulation decay score，也不是 Next.js 訂閱方案評分。

## 4. VP Scanner 與輸出鏈

主要入口：`scan_all.py`

```text
config.SYMBOLS + DEFAULT_CFG
        ↓
fetch_market_context()
        ↓
YahooProvider.batch_daily(1y)
+ YahooProvider.batch_intraday(1h, cached)
        ↓
compute_vp_multitf()
  ├─ daily VP
  ├─ weekly VP
  └─ monthly VP
        ↓
auction enrichments
(VA migration / IB / single prints / poor highs-lows)
        ↓
data/scan_results.json
        ├─ Telegram + Teams summary
        ├─ export_frontend_data.py
        ├─ fusion_report.py
        └─ upload_to_supabase.py → Supabase → Next.js API/UI
```

`scan_results.json` 頂層契約為 `scan_time`、`market_ctx`、`total_symbols`、`vp_data`。UI 與上傳流程依賴此格式，不可任意改名或改巢狀結構。寫出前會移除 VP histogram，避免 JSON 過大。

每個 daily/weekly/monthly VP frame 可選擇包含 `va_touch`：`vah`、`val`、`both` 或 `null`，以及 `va_touch_date`、`va_touch_context`。Scanner 與 chart export 先依 `core.market_bars.completed_bars()` 排除擷取時尚未完成的日 K，再以最新完整日 K 的 High–Low 判斷邊界測試；Telegram 會合併同一標的的多 timeframe 觸及。Scanner 卡片的觸及摘要以同一邊界的價位中點 0.5% 為匯聚帶；帶內顯示一個 D／W／M 匯聚區，帶外維持個別週期的分散觸及，避免把重疊 profile 當作獨立 signal。若前一根 K 棒已在 VA 外、最新 K 棒回測邊界且收在外側，`va_touch_context` 可標為 `retest_from_above` 或 `retest_from_below`；這仍是觀察描述，不是已確認的交易信號。

Scanner Web UI 會以既有 `price`、`vah`、`val` 在 client-side 計算最近 Value Area 邊界與距離，舊 scan snapshots 亦可呈現，不回寫 Scanner JSON 或改變 consensus。

相關輔助入口：

- `pre_market.py`：依 VP 邊界距離產生盤前 watchlist。
- `intraday.py`：用已完成的 1H candle 確認 VP pattern，再以 legacy confidence scoring 過濾。
- `macd_scan.py`：批次掃描日/周 MACD divergence 並格式化通知。
- `export_frontend_data.py`：整理 OHLC/VP chart payload 至 `data/frontend_charts.json`。

## 5. Accumulation Tracker

主要入口：`accumulation.py`

```text
yfinance: symbol 6mo + SPY + VIX context
        ↓
detector.compute_daily_score()
  → raw score + support_primary/support_dynamic/resistance
        ↓
phase_classifier.classify_phase()
  → A/B/C/D/E/UNKNOWN
        ↓
accumulation.check_failure()
  → spring / soft failure / hard failure
        ↓
AccumulationTracker.update()
  → entry / decay / promote / demote / exit
        ↓
entry_triggers.check_triggers()
  → Spring / LPS / SOS + pending day-2 confirmation
        ↓
data/accum_state.json
        ├─ accumulation notifications
        ├─ Fusion readers
        ├─ Supabase upload
        └─ CI auto-commit
```

模組責任：

- `config.py`：Accumulation thresholds、decay/promotion rules、`STATE_FILE`。
- `detector.py`：六組 accumulation evidence 與 levels，回傳每日 raw score。
- `phase_classifier.py`：只分類 Wyckoff phase，不管理跨日 state。
- `entry_triggers.py`：Spring/LPS/SOS、環境 gate、停損上限、pending confirmation。
- `tracker.py`：state load/save、decay、tier 升降、failure 與 trigger 去重。
- `notifications.py`：daily/trigger/proximity message formatting 與截斷。

State 每個 ticker 的既有欄位是相容性契約。新增欄位必須在舊 JSON 缺欄位時有 default，並驗證 load/save round trip。

## 6. Fusion 與產品服務

### Fusion

`fusion_report.py` 讀取 `scan_results.json` 與 `accum_state.json`，合併 macro VP direction、Wyckoff phase/triggers、red flags 與交易 levels。它是 downstream consumer，不應回寫 Scanner 或 Tracker 的計算狀態。Python report 與 production Fusion API 共用 `services/frontend/src/lib/fusion-policy.json` 的信心矩陣；macro 僅在週／月 VP 一致時為 bullish/bearish。Web 層的 trigger contract 相容 legacy string 與 `{type, date?}` object，UI 統一顯示 trigger type；只有 confirmed tier、同一掃描日的新鮮 VP/Accumulation state、當日有效 Spring/LPS/SOS trigger 且無紅旗，才能標為可操作候選。星等僅供研究排序，Fusion 尚未有完整歷史入出場回放，不得宣稱已完成策略回測。

### Next.js `services/frontend/`

- `src/lib/macd.ts`：MACD 頁與 Indicator 內嵌頁共用的純計算函數；MACD 已確認轉折規則與 Python `core/indicators.py` 對齊，週線按交易日期的週一至週日日曆週聚合，使用 UTC 日期運算避免瀏覽器時區改變分組。測試位於 `src/__tests__/macd.test.ts`。
- `src/lib/rvol.ts`：僅接受已完成、依日期排列的日 K；逐日回放 20 日高點突破／10 根回踩追蹤，固定突破前 ATR 容許範圍，分開保存最新日與事件日 RVOL、失效／到期狀態，不依賴策略或持久化 state。
- `src/lib/market-bars.ts` 與 Python `core/market_bars.py`：以擷取時紐約 16:00 收盤界線判斷美股／ETF 日 K 與週 K 完成度；週 K 等週五收盤，提早收盤保守延後。前端缺少擷取時間時排除最後日 K。`export_frontend_data.py` 在下載前記錄選用 `daily.captured_at`，既有 upload/API 透傳，不改 scanner JSON schema；Python `macd_scan.py` 正式掃描傳入批次下載前時間。
- `src/lib/rvol-review.ts`：RVOL downstream 純比較與摘要，使用同一批已完成日 K 與既有分析結果，比對價格／量能／觀察期並分開歷史事件與最新日；不改偵測器生命週期、門檻或 signals，日期／紀錄不一致時不產生結論。
- `src/components/RvolFacts.tsx`：Indicator／MACD 主畫面的呈現元件，顯示 RVOL 自動摘要、含日期與依據的逐項比對，原始事實／規則收合；沿用 SignalMosaic 權限，不新增 API 欄位或跨指標共振判斷。
- `src/lib/indicator-review.ts`、`fvg-review.ts` 與 `src/components/IndicatorFacts.tsx`：FVG downstream 事實比對與可切換紀錄摘要。讀取頁面既有偵測紀錄與同批已完成日 K，不改偵測門檻；FVG 以原始三根 K 棒分開結構／填補時間。FVG 單檔與 batch scan 沿用 `completedDailyBars`，圖表與明細皆排除未完成快照。
- `src/lib/liquidity.ts`：Liquidity 頁唯一的水平與 Sweep 偵測器。依已完成、按日期排序的日 K 逐根回放；PDH／PDL 隔日可用，PWH／PWL 在新週開始後可用，Swing 與 EQH／EQL 必須等右側 10 根 K 完成確認後才能偵測後續事件。事件須同時符合穿越、收盤收回、0.05%–3% 穿越幅度、收盤離掃蕩極值的距離至少占當日振幅 30%，及含事件日 20 根成交量中位數的量比 `>= 1`；每個水平最多記錄一次 Sweep。圖表只從水平確認日開始繪製，來源日另列，避免將尚未確認的結構顯示為當時可用。`src/lib/liquidity-validation.ts` 不改 detector 門檻，以固定次日開盤至第五日收盤、0.10% 來回成本及非重疊持倉逐日回測；多空分開，事件只能使用當時已完成的同方向先前交易。平均、中位數及勝率皆偏正可在表格及圖上顯示藍色非信號 `WATCH`，只有通過最低樣本與信賴下限後才成為 UI「歷史門檻信號」星號；這是歷史篩選標記，不宣稱未來績效已獲證明。`npm run backtest:liquidity` 對 `frontend_charts.json` 產生可重現報告，跨標的彙總僅為描述結果。
- `src/lib/sweep-review.ts` 與 Liquidity page：Sweep downstream 事實比對與可切換紀錄摘要。讀取既有 Sweep 偵測紀錄與同批已完成日 K，不改 detector 門檻；分開事件量比／最新收盤，缺失水平確認時間標為資料不足，並沿用 `completedDailyBars` 排除未完成快照。
- `src/lib/rvol-chart.ts`：日 K、日量、各日前 20 根均量共用日期軸，疊加固定突破位、突破與事件日期；原 `/macd` 與 Indicator 預設分頁以 RVOL 為主畫面，MACD 圖表僅於展開輔助區後掛載；付費才疊加突破與事件標記，兩區訊號明細各自使用既有 SignalMosaic。頁面顯示各日期 RVOL 與資料完成度，到期顯示切換只影響呈現、不改偵測結果。

- `src/app/**/page.tsx`：scanner、accumulation、fusion、strategy、indicator、liquidity、FVG、MACD、account/pricing，以及個人 `/dashboard` 與 `/dashboard/[ticker]` 標的整合頁面。
- `src/app/api/data/*`：唯一的 Web production analysis data 邊界。訪客回 `401`；Free 由 server 裁切為 7 檔與 Accumulation 非行動摘要；Pro 取得完整一般分析；Fusion 僅 Premium。`src/lib/scan-data.ts` 驗證 Scanner 必填數值與位置，無效 row 回 `503`，不得以零值偽裝缺資料。Client 不得直接以 anon key 讀 analysis tables。
- `src/app/api/user/watchlist/*`：以 NextAuth session 對應 `users.id`，透過 service role 讀寫使用者自己的 `user_watchlist_items`；新增與排序 RPC 會鎖定 user row，原子執行數量上限與順序更新。Free/Pro/Premium 上限分別為 5/30/100，Free 僅允許 Mega Cap Tech 7 檔。
- `src/app/api/data/dashboard`、`src/app/api/data/symbol/[ticker]`：以 service role 聚合 Supabase scan/chart/accumulation rows 並建立 downstream 個人化 view；不回寫分析 state。Free 回應移除 accumulation actionable levels/triggers 與 FVG gap 價位明細。
- `src/components/charts/FVGChart.tsx`：在已授權 FVG 明細的標的頁，以既有 chart API 的日線 OHLC 疊加未回補 FVG 色塊；`src/lib/vp-labels.ts` 將 VP machine values 轉為 UI 可讀文字，兩者皆為 downstream presentation layer。
- `messages/zh-TW.json`、`messages/en.json`、`src/i18n/request.ts`：Next.js frontend 的 request-scoped localization dictionary；`NEXT_LOCALE` cookie 選擇語言，NextIntl provider 將 messages 提供給 Server/Client Components。API machine values 與分析資料 schema 不隨語言改名。
- `src/app/api/auth/*`、`src/lib/auth.ts`：NextAuth/Supabase authentication。JWT 中的方案是五分鐘 freshness window 的 UI snapshot，一般 session refresh 在 window 內不查 Supabase；production data entitlement 不信任此 snapshot，仍由 route handler 即時查核資料庫。
- `src/app/api/stripe/*`、`src/lib/stripe.ts`：checkout、portal、webhook。Checkout 由 `STRIPE_CHECKOUT_ENABLED` 控制，Price ID 僅從 server-side allowlist 取得；`stripe-config.ts` 隔離 Test/Live mode，並為 Customer/30 分鐘同方案 pending Checkout 提供冪等保護，方案不一致時回傳衝突。已有有效訂閱者不得透過 Checkout 直接切換 Pro/Premium；Portal session 固定使用 `STRIPE_PORTAL_CONFIGURATION_ID` 指定的無方案切換設定，只提供付款方式、發票、取消與恢復。`stripe-webhook.ts` 以 event ledger 與 observed timestamp CAS 提供冪等 claim/retry，取消通知在 ledger 完成後才 best-effort 發送，延遲的舊訂閱刪除事件會保留較新的有效訂閱。
- `src/lib/billing.ts`、`billing_customers`、`billing_subscriptions`、`billing_events`：provider-neutral 金流契約。`billing_checkout_intents` 以 user row lock 與 partial unique index 原子保留跨 Stripe/ECPay Checkout；`billing_subscriptions` 是權威來源，DB transaction 會跨 provider 選擇仍有效的最高 entitlement 寫入 `users` snapshot。任何單一 provider 的延遲取消不得覆寫另一個 provider 的有效權益。所有付費 entitlement 都要求 active/trialing 且 `current_period_end` 尚未到期；缺失或過期即 fail-closed。Billing tables、checkout intent、cancel outbox、`users`、`telegram_bind_tokens`、`subscription_events` 均啟用 RLS並撤除 anon/authenticated grants，只允許 service role。Event payload 僅保存必要摘要，processed events 預設保留 90 天。
- `src/app/api/ecpay/*`、`src/lib/ecpay.ts`：台灣新訂閱的綠界信用卡定期定額 adapter。ReturnURL 與 PeriodReturnURL 必須驗 MerchantID 與 SHA256 CheckMacValue、拒絕金額不符與模擬付款開通；OrderResultURL 只導頁。Callback 只負責驗簽/正規化，event、subscription 與 entitlement 由 `apply_ecpay_callback` transaction RPC 一次提交。Account 的付款成功返回流程透過 `src/lib/session-plan-sync.ts` 短暫重試權威 plan API，待 callback entitlement 可見後明確刷新 NextAuth session；未確認付費方案時不得提升 UI snapshot。取消先寫 `billing_cancel_outbox` 再呼叫 CreditCardPeriodAction，重試會先以 `QueryCreditCardPeriodInfo` 判斷 provider 是否已終止。`admin/ecpay-reconcile` 逐筆核對 provider 金額/執行狀態並可送告警。
- `src/app/api/admin/stripe-reconcile/route.ts`、`stripe-reconciliation.ts`：限 `ADMIN_EMAILS` 管理員使用的 Stripe/Supabase reconciliation。預設 dry-run；只有單一或零個非終止訂閱才可 apply，多重訂閱必須人工處理。
- `supabase_billing_hardening.sql`：既有 Supabase 專案的 Stripe production-readiness 增量 migration；`supabase_migration.sql` 建立新環境 base schema，新環境與既有環境都必須再套用最新版 `supabase_billing_providers.sql` 取得完整 transaction RPC 與 outbox contract。
- `supabase_watchlist.sql`：新舊環境共用且唯一的個人觀察清單 canonical migration；新環境先套 `supabase_migration.sql` 與最新版 `supabase_billing_providers.sql`，再套 watchlist migration。Watchlist migration 以 transaction 與 exclusive table lock 套用；先拒絕非法或正規化後重複的 draft ticker，再統一大小寫／空白並正規化排序，最後建立 ticker 格式、非負排序、每 user 唯一且 deferred 的排序 constraint，以及自動 `updated_at` trigger。
- `src/lib/plans.ts`、`Paywall.tsx`：方案權限與前端 gate。Client 方案 snapshot 必須綁定 session email；帳號不匹配或尚未完成查詢時 fail-closed，不得沿用前一個帳號的付費狀態。
- `src/lib/categories.ts`：前端產業分類 mirror `config.py`；每個 ticker 只屬於一個產業分類。Binance Equity TradFi membership 是獨立標記，Scanner 以 badge 顯示，不建立重複的 Binance 分類，也不把 `USDT`／`USD1` 結算後綴帶入頁面或 chart API。
- `src/lib/rate-limit.ts`、`proxy.ts`：Next.js 16 request proxy，負責 Upstash rate limit 與登入頁面保護。Blacklist 與 rate-limit lookup 並行執行，但保留已知 blacklist `403`、已知超限 `429`，只有無決定性結果的 dependency rejection 才套用 tier failure policy。
- `src/lib/api-response.ts`、`src/app/api/health/route.ts`：共享含 request ID 的 infrastructure error envelope 與不揭露 dependency/config 的匿名 liveness endpoint。Data source failure 回 `503 + Retry-After`；client 與 server log 都不複製可能含敏感資訊的 exception message。
- `openapi.yaml`、`docs/API.md`：描述 Web BFF 可支援的 consumer contract、operational route inventory 與 gateway 邊界。現有 API 使用 browser session，不是 API key/OAuth client-credentials 的公開 machine-to-machine API。
- `src/lib/crypto-liquidity.ts`、`src/app/api/data/crypto-liquidity/route.ts`、`src/app/crypto-liquidity/page.tsx`：Crypto Liquidity downstream view。Server-side provider fetch 正規化 DeFiLlama stablecoin asset history，以及 CoinPaprika 免費、免 API Key 的 BTC daily historical ticks（最近一年 market cap／24h volume）。BTC market cap 不得標示為全 Crypto market cap。Provider 採 graceful degradation，任一來源成功即可回部分 payload，全部失敗才回 `503`；provider／ETF 未設定或不可用時保留 `unavailable`，不得以零值代替缺資料。頁面只展示背景流動性，不回寫 scanner/accumulation state。
- `src/app/globals.css` 的 `analysis-page`、`analysis-header`、`analysis-panel` 只封裝 Crypto Liquidity 的 presentation styles，不得用 descendant selector 或全域 layout override 套用至其他分析頁；Scanner、Accumulation、Fusion、Strategy、Indicator 子頁、Liquidity、FVG 與 MACD 保留各自適合圖表／表格的容器與 spacing。分析介面不以 emoji 作為標題、方向或狀態語意，應使用文字、Badge 與色彩；品牌 icon、功能性選單控制與資料圖表不受此限制。
- Scanner、Accumulation、Fusion、Dashboard 與單一標的 route 使用共用 route-level loading skeleton，讓 App Router 可預取 fallback 並在資料頁切換時立即回饋。
- `public/ptrade.svg`：前端共用品牌 icon，由首頁、登入頁、Navbar 與 root metadata 的瀏覽器 icon 引用。

`src/app/api/data/scan-results`、`chart-data`、`accum-state` 以 server-side service role 讀取 CI 上傳至 Supabase 的 production rows，再依有效方案裁切；不得退回 client-side anon query 或依賴未部署的 frontend JSON。

Gateway client IP 必須依 `TRUSTED_PROXY_MODE` 明確選擇 Vercel `x-real-ip` 或受控 reverse proxy 的 `x-forwarded-for`；未設定時不得信任 forwarded headers。Production Redis 故障時 `auth`/`strict` fail-closed，一般與唯讀 `data` route 才可 fail-open，且 route handler 的 auth/entitlement 永遠不可依賴 proxy 取代。全站 security headers 由 `next.config.ts` 統一提供。

Web entitlement boundary：未登入訪客不得讀 production data。登入 Free 可讀 Mega Cap Tech 7 檔即時資料與 Accumulation 前 10 名非行動摘要；Pro 解鎖全部一般分析、levels/triggers 與 Strategy Lab；Premium 另解鎖 Fusion，以及 Telegram 綁定與即時信號。Free/Pro 不可產生或兌換 Telegram 綁定碼。Supabase analysis tables 撤除 anon/authenticated access，client pages 一律透過 server API；UI Paywall 不取代 server authorization。
`/fusion`、`/account` 與 `/dashboard` 由 proxy 要求登入；Dashboard 的方案、ticker universe 與 ownership 另由 route handler 以 server-side DB lookup 強制執行。

修改 frontend 前另讀 `services/frontend/AGENTS.md`，使用 `npm`/`package-lock.json`，至少依變更執行 lint、test、build 中適用的 checks。

### Supabase 與 Telegram bot

- `upload_to_supabase.py`：把 scan、chart、accum JSON 清理後 upsert 至 Supabase；Scanner payload 必須先通過有限數值與位置契約驗證，避免無效結果覆蓋 production row。
- `services/telegram-bot/bot.py`：Telegram webhook/bot commands 與 Premium-only 帳號綁定；Next.js webhook 先驗 secret header，Python/Next.js 都以同一 transaction RPC 原子完成 token claim、Premium entitlement 檢查與 bind。
- `services/telegram-bot/notification_router.py`：讀 Supabase 訂閱者並分發 scanner/accumulation 摘要；與 bot 共用 `entitlement.py`，所有付費狀態均依週期截止時間 fail-closed，不依賴使用者再次登入網站。
- `setup_telegram_webhook.py`：部署時設定 webhook；屬外部狀態變更，不可當一般測試執行。

## 7. Runtime 資料與外部邊界

| 資料/服務 | Producer | Consumer | 注意事項 |
|---|---|---|---|
| `data/scan_results.json` | `scan_all.py` | Fusion、export、upload | schema 穩定；不進 git |
| `data/accum_state.json` | `AccumulationTracker` | accumulation、Fusion、upload | CI auto-commit；欄位向後相容 |
| `data/frontend_charts.json` | `export_frontend_data.py` | `upload_to_supabase.py` | 衍生資料，可重建 |
| `data/cache/` | `YahooProvider` | scanner/export jobs | runtime cache，可重建 |
| Yahoo Finance | data providers/entry points | Python analysis | 測試一律 mock |
| Telegram/Teams | notification adapters/jobs | 外部使用者 | 只用 dry-run 驗證；Telegram ≤4096 chars |
| Supabase | upload job、Next.js API、bot | Web/bot | service key 只能在 server/CI |
| Stripe | Next.js API routes | subscription state | webhook 驗簽；Test/Live customer 分離；event ledger 去重並在同步失敗時回 5xx；不得用測試觸發 live mutation |

## 8. CI 與部署流程

- `tests.yml`：push/PR 執行 Python pytest。
- `vp_scanner.yml`：平日 21:05 UTC 依序跑 scanner、accumulation、MACD、chart export、Supabase upload、subscriber notification，最後 auto-commit accumulation state。
- `pre_market.yml`：平日 13:00 UTC 執行盤前 watchlist。
- `ecpay_reconcile.yml`：每日 02:30 UTC 以 repository secret 呼叫 production ECPay reconciliation API；HTTP/schema 錯誤、provider findings 或 unresolved events 會使 workflow 失敗，獨立 billing Telegram 管理群接收受長度限制的 trace identifiers 與安全化 provider rejection detail，不與交易掃描 chat 共用，GitHub Actions failure notification 作為備援。
- `backtest.yml`：手動觸發 multi-strategy backtest。
- `deploy/docker-compose.yml`：部署服務編排；`.env.example` 只列變數名稱，不放 secrets。

Cron 對應美股時段，不可順手調整。Daily workflow 的順序有資料依賴：scan/accumulation 必須先於 export/upload/notification。

## 9. 測試與變更路由

先用 `.agents/skills/vp-strategy-workflow/scripts/select_checks.py` 依 diff 選 checks；常用對應如下：

| 修改範圍 | 最少驗證 |
|---|---|
| `core/indicators.py`, `core/vp_multitf.py`, `core/auction.py` | indicators/VP/相關 scanner tests |
| `regime/` | `tests/test_regime.py` |
| VP/VWAP/Trend strategies | 對應 strategy tests；訊號行為變更另跑 backtest |
| `strategies/accumulation/`, `accumulation.py` | 全部 accumulation、phase、entry trigger tests |
| `scoring/`、權重、門檻、預設值 | scoring/strategy tests + backtest |
| `notifications/` | notification tests + dry-run，禁止真實發送 |
| `services/frontend/` | `npm run lint`、`npm test`、`npm run build` 中適用者 |
| `.github/workflows/` | YAML parse/review + workflow 內實際 command |
| 純文件 | link/path、Markdown 結構與完整 diff review |

任何 production logic 新增或修改都採 test-first；使用 synthetic OHLCV 與 mock external APIs。策略邏輯、調校參數或 scoring 變更需報告 backtest 前後差異。

## 10. Codex 修改前快速清單

1. 讀根 `AGENTS.md`、本文件，以及目標路徑最近的 `AGENTS.md`。
2. 看 `git status`，保留使用者既有修改與 runtime state。
3. 找到真正 producer、consumer、schema 與外部 side effect。
4. 只改最小範圍；production behavior 先寫 failing test。
5. 不跨越 import 邊界、不破壞 JSON/`StrategySignal` contract、不使用 future data。
6. 跑 select-checks、所有受影響 checks；必要時跑完整 pytest/backtest/frontend build。
7. 若是功能修正或新增功能，同步更新根目錄 `README.md` 的行為、使用方式或限制。
8. review 完整 diff，確認 README 與實作一致，且沒有 state、cache、secret 或 generated file 混入。
9. 若使用者要求 commit，commit 前必須由獨立 sub-agent 依 `AGENTS.md` checklist review 至 PASS。

Repository 的 `scripts/pre-commit` 會實際強制文件同行：production code 變更必須 staged `README.md`；核心契約、state schema、workflow、部署拓撲或 production module 結構變更必須 staged 本文件。Hook 無法判斷文字語意是否正確，因此 reviewer 仍須比較文件與完整實作 diff。

人工與 AI agent 的 Git 交付只能走 Pull Request：從 `main` 建立 `feat/*`、`fix/*`、`refactor/*` 或 `chore/*` 工作 branch，review 與 commit 後 push 該 branch，再建立以 `main` 為 base 的 PR。不得直接 push `main`；`scripts/pre-push` 會阻擋目標 ref 為 `refs/heads/main` 的本地 push，並拒絕不符合命名規則的新增或更新 branch。Tag 與刪除非 main branch 不受命名檢查影響。唯一例外是 `vp_scanner.yml` 由 GitHub Actions bot 自動持久化 `data/accum_state.json`。GitHub branch protection 仍是遠端最終防線，local hook 不取代 repository ruleset。

## 11. 文件維護規則

以下情況必須同步更新本文件：

- 新增/移除入口、服務、核心目錄或資料檔。
- 改變 producer → consumer 資料流、JSON schema 或外部服務邊界。
- 改變策略/模組依賴方向、CI job 順序或部署拓撲。
- 測試指令與變更 gate 有實質改動。

此外，每次功能修正（含 bug fix）或新增功能都必須同步更新根目錄 `README.md`，即使不需要修改本架構文件；README 至少要反映該功能目前的行為、使用方式或限制。

純函數內部實作、文案或不影響架構的局部 bug fix，不需要逐次更新本文件。

### AI 財報月曆

`src/app/api/data/ai-earnings/route.ts` 驗證登入後使用 server-only `FINNHUB_API_KEY` 擷取從美東今天起至兩個月後（含起訖日） Finnhub earnings calendar；`src/lib/earnings-calendar.ts` 以固定 AI 相關上市公司清單過濾並正規化，`/ai-earnings` 呈現月曆。來源失敗回 503，空清單不代表所有公司均無財報；此資料流不依賴或修改分析 JSON。
