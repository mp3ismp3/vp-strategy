# VP Strategy Platform

基於市場拍賣理論（Market Auction Theory）的交易分析平台。整合兩大獨立系統：

1. **VP Position Viewer** — 日線/周線/月線 Volume Profile，一眼看出價格相對公允價值的位置
2. **Accumulation Tracker** — Wyckoff 機構吸籌追蹤，跨天累積狀態，尋找大行情起點

## 核心理念

> 市場是一個拍賣場。Volume Profile 告訴你「市場認為的公允價格在哪裡」。
> 交易機會出現在**價格與公允價值的互動**——碰到邊緣被拒絕、突破後回測、假突破收回。

---

## 系統架構

```
┌────────────────── VP Position Viewer ────────────────────┐
│                                                           │
│  YahooProvider.batch_daily(預設觀察清單, 1y)              │
│       ↓                                                   │
│  calc_vp(df, lookback, 0.68)                              │
│  → histogram-based: bin prices → find POC → expand VA     │
│       ↓                                                   │
│  compute_vp_multitf()                                     │
│  → Daily (60天) / Weekly (52週) / Monthly (12月)          │
│       ↓                                                   │
│  Multi-TF Consensus                                       │
│  → 大方向判斷 + 操作建議                                   │
│       ↓                                                   │
│  data/scan_results.json + Telegram                        │
└───────────────────────────────────────────────────────────┘

┌────────────────── Accumulation Tracker ──────────────────┐
│                                                           │
│  yf.download(symbol, 6mo)                                 │
│       ↓                                                   │
│  compute_daily_score() → 6 指標評分 (0-18)                │
│       ↓                                                   │
│  classify_phase() → Wyckoff Phase A/B/C/D/E              │
│       ↓                                                   │
│  check_failure() → hard/soft/spring 判定                  │
│       ↓                                                   │
│  tracker.update() → decay scoring + promote/demote/exit   │
│       ↓                                                   │
│  check_triggers() → Spring / LPS / SOS 入場信號          │
│       ↓                                                   │
│  data/accum_state.json (CI auto-commit) + Telegram        │
└───────────────────────────────────────────────────────────┘
```

---

## VP Position Viewer

### Volume Profile 計算方式

1. 將回看期間的價格範圍切成 100 格 bin
2. 每根 K 棒的成交量依其 High-Low 與各 price bin 的實際重疊寬度按比例分配；零振幅 K 棒的成交量全數落入對應 bin
3. **POC**（Point of Control）= 量最大的 bin = 市場最接受的價格。Yahoo OHLCV 不提供逐筆成交價，因此系統優先使用 1H K 棒並維持成交量守恆；這是免費資料下的近似 Volume-at-Price，不等同交易所 tick profile。
4. **Value Area** = 從 POC 往兩側擴展，直到包含 68% 總成交量
5. **VAH** = Value Area 上緣（賣方壓力起始點）
6. **VAL** = Value Area 下緣（買方支撐起始點）

Scanner 會先排除擷取時尚未完成的日 K，再以最新完整日 K 的 High–Low 區間判斷是否觸及 VAH/VAL，並在 Telegram 與 Web Scanner 顯示「VAH 觸及」「VAL 觸及」或「VAH + VAL 觸及」、測試日期及收盤結果（收回 VA／收在 VA 外側／VAH 或 VAL 回踩守住）；同一標的的多個 timeframe 會合併顯示。卡片會把 D／W／M 的觸及彙總：同一邊界的價位在中點 0.5% 範圍內才標示為「匯聚」，否則列為各週期的分散觸及，不將同一根 K 的多個重疊 profile 視為獨立信號。這些是邊界測試提示，不代表已確認拒絕或突破；實際操作仍需自行確認風險與後續價格行為。

即使尚未觸及邊界，Web Scanner 每張卡片也會以既有 price、VAH、VAL 顯示 Daily 最近的操作邊界與距離百分比；展開標的可看 Daily／Weekly／Monthly 各自最近的邊界。這是距離提示，不構成交易信號。

Web 日線圖會下載 2 年資料作為交易日缺口緩衝、顯示最近 252 個交易日，右側保留較寬且高對比的 60 日 Volume Profile，並提供 3M／6M／1Y／All 快速切換。

Scanner 會先排除 Yahoo 尚未完成、OHLCV 含 `NaN`／Infinity 的尾端 K 棒，再以最後一根有效收盤計算價格位置。發布到 Supabase 前會驗證 `price`、各時間框架 VP 水平、位置與百分比；無效 payload 會讓工作失敗並保留上一版資料，Web API 也會回傳暫時不可用，而不會把缺值顯示成 `$0` 或 Neutral。

### 多時間框架分析

| 時間框架 | 數據 | 用途 |
|----------|------|------|
| 日線 (60天) | 近 3 個月的日線 VP | 短線交易的價值區間 |
| 周線 (52週) | 近 1 年的周線 VP | 中線 swing 的價值區間 |
| 月線 (12月) | 近 1 年的月線 VP | 大方向判斷 |

### 操作邏輯（拍賣理論）

交易機會在**價格碰到 VA 邊緣的互動**，不是看位置本身：

**做多時機：**
- 價格跌到 VAL 被拒絕（VA Rejection）→ 買方不讓它更低
- 價格跌破 VA 又快速收回（Failed Auction）→ 下方沒人接受
- 價格突破 VAH 後回踩 VAH 守住（Breakout Retest）→ 接受新價值

**做空時機：**
- 價格漲到 VAH 被拒絕 → 賣方壓制
- 價格突破 VAH 又跌回（Failed Auction）→ 上方假突破
- 多時間框架都在 VA 下方且還在往下 → 趨勢空

**多時間框架搭配：**

| 月線/周線 | 日線 | 建議 |
|-----------|------|------|
| Above VA | Inside VA | 大方向偏多，等碰 VAL 做多 |
| Above VA | Below VA | 觀察 Failed Auction 做多機會 |
| Above VA | Above VA | 已走一段，勿追高，等回踩 |
| Below VA | Inside VA | 大方向偏空，等碰 VAH 做空 |
| Below VA | Above VA | 可能假突破，觀察能否站穩 |
| Below VA | Below VA | 已跌一段，勿追空，等反彈 |
| Inside VA | Inside VA | 區間交易：碰 VAL 做多、碰 VAH 做空 |

---

## Accumulation Tracker（Wyckoff 機構吸籌追蹤）

### 設計目的

追蹤哪些股票正被機構悄悄累積，在突破前提早發現。

### Daily Score（每日評分 0-18）

6 個指標，每個 0-3 分：

| 指標 | 偵測什麼 | 3 分條件 |
|------|----------|----------|
| OBV 趨勢 | 資金是否持續流入 | 近期 OBV 斜率加速上升 |
| 收盤位置 | K 線收在上半還是下半 | 平均收盤 ≥ 65% + 下影線 ≥ 8 天 |
| 量能不對稱 | 上漲日 vs 下跌日的量比 | 加權上漲量/下跌量 ≥ 1.4x |
| ATR 收緊 | 波動率是否壓縮 | ATR 百分位 ≤ 15% + 量維持 ≥ 85% |
| 買入連續 | 連續收在上半天數 | 最大連續 ≥ 7 天 或 當前 ≥ 5 天 |
| 相對強度 | SPY 跌它不跌（Beta 調整） | 60%+ 天跑贏 + 正 alpha |

### Wyckoff Phase

```
A (Stopping)   — 大跌停止，出現 Selling Climax
B (Building)   — 區間震盪吸籌，OBV 上升，測試量遞減
C (Spring)     — 假跌破支撐 + 快速收回（洗盤，最佳入場區）
D (Trending)   — Higher Lows + SOS 放量反彈
E (Markup)     — 突破阻力 + 量確認（已起飛）
```

### Entry Triggers

| 觸發 | 適用 Phase | 條件 | 動作 |
|------|-----------|------|------|
| Spring | C | 跌破動態支撐後收回 + 量確認 | PILOT BUY 10-25% |
| LPS | D | 回踩量縮 < 0.7x + 守住前低 | ADD 25-40% |
| SOS Breakout | D/C | 突破阻力 + 量 > 1.5x | FULL POSITION |

---

## 兩系統搭配使用

| | VP Viewer | Accumulation |
|--|---------|--------------|
| 時間視角 | 當下價格位置 | 過去數週的累積過程 |
| 交易類型 | 短/中線 swing | 中長線 swing |
| 有無記憶 | 無（每次獨立計算） | 有（state 跨天累積） |
| 告訴你什麼 | 價格在哪、該注意什麼 | 機構在幹嘛、什麼時候進場 |

**高信心交易 = Accumulation confirmed + VP 位置有利 + 同方向**

例如：
- Accumulation 追蹤 NVDA 在 Phase C（準備突破）
- VP Viewer 顯示 NVDA 日線在 VAL 附近（回踩公允價值）
- → 兩邊同時看好 = 高信心做多位置

---

## 使用方式

### 安裝

```bash
pip install -r requirements.txt
```

### VP 掃描

```bash
python scan_all.py              # 掃描預設觀察清單（含 CPO / 矽光子）→ JSON + Telegram
python scan_all.py --dry-run    # 只印不發
```

預設清單另設有 **CPO / Silicon Photonics** 分組，可在 Scanner 篩選 `AAOI`、`AVGO`、`COHR`、`LITE`、`MRVL`、`MTSI` 與 `POET`。這是觀察清單與呈現分類，不改變 VP、Accumulation 或策略評分規則；CPO 題材仍須自行評估個別公司基本面與交易風險。

### 累積追蹤

```bash
python accumulation.py              # 掃描全部 + 更新 state + Telegram
python accumulation.py NVDA,AMD     # 只掃特定標的
python accumulation.py --dry-run    # 只印不發
python accumulation.py --debug      # 顯示詳細指標分解
```

### Web UI

```bash
cd services/frontend
npm ci
npm run dev
```

Next.js Web 預覽權限：

- 未登入訪客只能使用公開介紹與示例，不得讀取 production 即時分析 API。
- 登入 Free 可查看 Mega Cap Tech 7 檔即時 Scanner／Chart／Indicator，以及 Accumulation Decay Score 前 10 名摘要；摘要不包含支撐、壓力與 triggers。付費方案收錄 2026-08-23 Binance Futures metadata 中仍在交易的 137 個 Equity TradFi 永續合約基礎標的（包含 ETF），其中 92 個為新增分析標的。每檔只隸屬一個產業分類，Binance 合約身分以獨立 badge 呈現，因此不會在分類中重複。頁面與 Yahoo 資料流程不顯示 `USDT`／`USD1` 結算後綴；`BRKB` 會正規化為 `BRK-B`。
- Pro（NT$320／月）解鎖全部標的、完整 Accumulation levels/triggers 與 Strategy Lab 信號。
- Premium（NT$620／月）包含 Pro，另解鎖 Fusion 與 Telegram 帳號綁定／即時信號；Free 與 Pro 都不能產生 Telegram 綁定碼。歷史回顧尚未形成獨立付費功能，正式實作 server-side retention gate 前不列入方案承諾。
- Fusion 是 VP 與 Accumulation 的研究排序層，不是獨立、已驗證的自動交易策略。只有 Accumulation 已確認、VP 與 Accumulation 為同一掃描日、且存在當日有效的 Spring／LPS／SOS trigger、沒有 Fusion 紅旗時，才會列為「已確認 Fusion 候選」；其餘一律為觀察清單。星等不單獨構成操作建議，也不提供固定部位大小。Fusion 的完整歷史入出場回放尚未實作，因此不得把星等視為已完成回測的績效宣稱。
- 所有資料裁切與方案驗證都在 server API 執行；前端 Paywall 只負責呈現，不能作為資料安全邊界。
- Subscriber VP 摘要會容忍新上市或資料不足標的缺少日／週／月 timeframe；缺少的 timeframe 不計入 bullish／bearish 共識，不會中斷整批 Telegram 通知。

個人觀察清單位於 `/dashboard`，登入使用者可用「＋」從平台既有標的加入觀察、移除，並直接拖曳整張卡片調整順序；卡片標題旁的 `⋮⋮` 是拖曳提示。單一標的頁整合查看 VP、Accumulation 與 FVG。Dashboard 將 D/W/M 顯示為日線／週線／月線，並把 `above_va`、`inside_va`、`below_va` 顯示為高於價值區、價值區內、低於價值區。Pro/Premium 的標的詳情以 K 線色塊圖顯示未回補 FVG；Free 最多追蹤 5 檔且限 Mega Cap Tech 7 檔，可看完整 VP、Accumulation phase/score 與 FVG 數量摘要，但不回傳 accumulation 支撐、壓力、trigger 或 FVG 價位細節。Pro 最多 30 檔；Premium 最多 100 檔。降級不會刪除既有清單，超過新方案上限或不在 Free universe 的項目會保留為鎖定狀態。

部署 Dashboard 前，所有環境都以 `services/frontend/supabase_watchlist.sql` 作為唯一 watchlist migration：既有 Supabase 專案直接執行；新環境先執行 `supabase_migration.sql`，再執行 `supabase_watchlist.sql`。後者以單一 transaction 與 table lock 套用，會先拒絕無法安全處理的非法／正規化後重複 ticker，再統一大小寫、空白並重排早期 draft 順序；同時強制 ticker 格式、非負且每位使用者唯一的排序，以及 RPC 1–100 上限。`user_watchlist_items` 只保存 user/ticker 關聯與排序，不複製分析結果；anon/authenticated roles 沒有直接權限，新增與排序由 server-side service role RPC 原子執行。

Web UI 由 `services/frontend/` 的 Next.js 應用提供；舊版 Streamlit `ui/` 已移除，避免兩套介面功能不同步。

Frontend 現已提供繁體中文 `zh-TW`（預設）與 English `en` 雙語基礎；Navbar 固定使用英文，並將 Strategy、Indicator、Crypto Liquidity、Fusion 收納至「Analysis Tools」選單，桌面版滑鼠移入或鍵盤 focus 即可展開。Dashboard、觀察清單與標的詳細頁可用右上角語言切換。偏好以 `NEXT_LOCALE` cookie 保存。翻譯字典位於 `services/frontend/messages/`，API 與分析 JSON 的 machine values 維持不變。其他分析頁將依相同 dictionary 契約逐階段遷移。

Next.js 16 的 request protection 使用 `services/frontend/src/proxy.ts`，集中處理 API rate limit、webhook bypass 與 `/fusion`、`/account`、`/dashboard` 登入保護。Production data API 以 service role 讀取 CI 上傳到 Supabase 的 scan/chart/accum tables，再於 server 依方案裁切；client 與 anon/authenticated roles 不可直接讀取 production analysis 或敏感訂閱資料。

分析頁切換採 route-level loading skeleton 提供即時回饋。Scanner 與 Fusion 直接以各自 production data API 的 server-side entitlement 結果決定可見內容，不會先額外查詢方案而形成 request waterfall。NextAuth JWT 內的方案只作為 Navbar 等非安全性 UI snapshot；一般 session refresh 在五分鐘 freshness window 內不查詢 Supabase，snapshot 過期後才刷新。ECPay 付款成功返回 Account 時會短暫重試權威方案查詢，確認付費 entitlement 後立即刷新 session，讓 Navbar 與 Pricing 不必等待 freshness window。所有 production data、Watchlist 與 Premium 功能仍由 route handler 即時查核資料庫方案，不信任 client 或 JWT snapshot。API gateway 會並行執行 IP blacklist 與 rate-limit 檢查，並維持 production `auth`／`strict` fail-closed、一般／`data` fail-open 的既有故障政策。

Web API 定位為隨產品 UI 一同演進的 backend-for-frontend（BFF），不是提供 API key 的公開市場資料 API。`GET /api/health` 可匿名用於 liveness；data routes 使用 NextAuth browser session 並在 server 驗證方案。資料來源故障統一回 `503` 與 `Retry-After`，不把內部 exception 傳給 client。可呼叫路由、權限、錯誤與 gateway contract 見 `docs/API.md`，機器可讀規格見 `services/frontend/openapi.yaml`。

Crypto Liquidity 頁面（`/crypto-liquidity`）提供登入後的 stablecoin supply、BTC market cap 與 BTC spot volume 概覽；stablecoin 歷史由 server-side API 讀取 DeFiLlama 現行 asset endpoint，BTC 一年 daily history 使用 CoinPaprika 免費、免 API Key endpoint。BTC market cap 不代表全 Crypto 市值，UI 與 Bias reasons 會明確標示此限制。單一 provider 暫時失敗時，頁面仍回傳可用的部分資料並將缺項標示為 unavailable，只有所有 upstream 都不可用時才回 `503`。BTC/ETH ETF flow 先保留 provider contract，尚未設定來源時顯示 `Coming soon`，不會把缺資料當成零流入。這些是流動性背景指標，不是交易建議。

Scanner、Accumulation、Fusion、Strategy、Indicator、Liquidity、FVG 與 MACD 保留各自原有且適合圖表／表格的穩定版面，Crypto Liquidity 使用白底圓角 panel；不再以全域 selector 強制覆寫所有分析頁，避免巢狀 Indicator 與寬表格跑版。分析頁不使用裝飾性 emoji／小 icon，方向與狀態改由文字、Badge 與既有色彩表達。BTC／ETH ETF flow 在可靠來源完成評估前顯示 `Coming soon`，且不計入 Liquidity Bias。

MACD／Indicator 與 `macd_scan.py` 使用 MACD 線（EMA12 − EMA26）判斷背離；穿越零值仍分開辨識正負區間，MACD 轉折必須有兩側反向斜率，走平與末端未反轉不視為確認。價格轉折仍需日線 5 根、週線 3 根後續 K 棒，圖上日期是價格轉折日，不是可即時得知的日期。

日線圖表資料新增選用 `daily.captured_at`，由 `export_frontend_data.py` 在下載日線前記錄 UTC 時間。MACD／RVOL 依資料擷取當時的紐約時間判斷完成度，不依瀏覽器目前時間；同日日 K 在 16:00 ET 後才納入，夏／冬令時間自動換算，提早收盤日也保守等至 16:00。舊資料沒有擷取時間時排除最後一根，不會把舊盤中快照在隔日自動升格為完整日 K。週線按週一至週日日曆週聚合，只納入截至擷取時已過週五收盤的週；週一休市不合併兩週，週五休市會保守延後確認。Python MACD 正式掃描也依批次下載前時間排除未完成日／週 K。此完成度規則針對平台美股與 ETF，並非盤中同時段 RVOL，也未支援 24 小時市場。

Indicator 預設分頁顯示「突破與回踩」，原 `/macd` 路徑保留。主畫面先呈現日 K／成交量圖與 RVOL 追蹤表；MACD 為預設收合的選看輔助區，展開後才載入其圖表，日週同向背離不標為最強訊號。判斷規則與 RVOL 分級收合；已到期形態預設隱藏，可勾選顯示，近期失效形態仍保留。一般量價圖沿用已授權 OHLC 的可見範圍，突破位與事件標記僅對付費方案顯示，RVOL 與 MACD 訊號明細各自沿用 Indicator 方案限制。RVOL = 指定已完成日 K 成交量／該日前 20 根日 K 均量（不含該日）；少於 21 根、無效量或均量零顯示資料不足。分級為 `<0.7` 明顯縮量、`0.7–<1` 普通、`1–<1.5` 有量、`1.5–2` 明顯放量、`>2` 異常大量。頁面標示分析日期、均量起訖、資料擷取時間，圖上成交量與均量均對齊同一個日 K 日期。

Indicator「突破與回踩」的「已發生事實與判斷條件」提供 RVOL 自動摘要與逐項比對，原始事實與規則可展開查看；沿用既有付費訊號明細權限。比對最新收盤相對原突破位、突破日放量、原形態觀察期、最新日一般回踩／跌破後收復價格條件，以及一般回踩縮量條件。每列附數據日期、數值與依據，結果分為「成立／未成立／不適用／資料不足」。突破當日、已失效或到期形態不判定新的回踩；價格條件與量能有效性分開，缺量不等於條件未成立。摘要分開原突破、最近歷史事件與最新完成日，不把舊回踩配上最新量能，也不把收復列為一般縮量回踩。日期或紀錄與日 K 不一致時停止產生比對。比較使用原始精度，畫面價格與 RVOL 顯示至小數兩位。此功能只解釋既有規則，不提供勝率、買賣建議或新增評分；FVG、Liquidity Sweep 與 MACD 尚未加入跨指標摘要，避免不同日期／確認時間混用。

Liquidity Sweep 分頁提供獨立的「自動摘要＋逐項比對」，可切換目前篩選範圍內的 Sweep 紀錄，預設最新一筆，沿用既有付費明細權限。摘要分開事件日與最新日，比對穿越、收盤收回、0.05%–3% 穿越幅度、收盤離掃蕩極值的距離占振幅至少 30%、事件日量比至少 1，以及最新收盤是否位於事件收回側；最新日比較不代表期間連續守住或產生新事件。Sweep 量比分母為含事件日的 20 根成交量中位數，與 RVOL 不同；歷史資料不足 20 根、量無效或中位數為零時顯示資料不足。正式 detector 保存水平來源與確認日，只從確認後偵測 Sweep；圖上水平也從確認日開始繪製。若外部舊紀錄缺少確認時間，回看摘要會標示資料不足，不宣稱當時可即時取得。

Liquidity Sweep 的原始型態只列為「事件」，不直接當成交易信號。頁面以固定、未最佳化的規則逐日驗證：事件收盤後於下一交易日開盤進場，第五個交易日收盤出場，扣除來回 0.10% 成本；同日同方向只計一筆，多空衝突及持倉重疊不進場。多空方向分開驗證，每個事件只能使用當時已完成的同方向先前交易；至少 20 筆且平均淨報酬 95% 信賴下限與中位數都大於 0 才顯示「歷史門檻信號」，否則標示樣本不足或未通過。這是固定規則的歷史篩選，不代表未來績效已獲證明。若平均淨報酬、中位數與勝率三者皆偏正但尚未通過門檻，表格與圖上藍色 `WATCH` 另標示「偏正觀察（非信號）」，不產生信號星號；可搭配其他指標的同日期已完成資料人工判讀，但在另行完成跨指標回測前不自動加分。可在 `services/frontend/` 執行 `npm run backtest:liquidity -- --reporter=verbose`，使用 `data/frontend_charts.json` 重現固定規則報告；跨標的彙總僅供描述，不會取代逐標的、分方向的信號 gate。

Liquidity Sweep 單檔依 `daily.captured_at` 排除未完成日 K，缺少擷取時間時保守排除最後一根，圖表、清單與摘要使用同一批完成日資料；摘要不修改偵測門檻、Python 策略、JSON schema，也不合併跨指標訊號或產生買賣評分。

FVG 分頁提供獨立的「自動摘要＋逐項比對」，可切換目前篩選範圍內的缺口紀錄，預設最新一筆，沿用既有付費明細權限。摘要分開結構中間日與第三根完成日，列出缺口區間、最新收盤位置與距離、形成後再次觸及、累計填補比例及首次完全填補日期；形成當日不算再次觸及，已填補缺口不因價格回升而恢復有效，填補判斷使用原始 K 棒精度。缺口清單仍依目前快照 ATR 篩選，第三根完成日不代表當時已通過相同篩選。FVG 圖表與摘要使用同一批已完成日 K，日期或紀錄不一致時停止產生比對；此功能只解釋既有規則，不提供勝率、買賣建議或新增評分。

價格形態明確稱為「突破 20 日高點」，不是 VP 壓力判斷。收盤突破前 20 日最高價後固定原突破位，RVOL `>=1.5` 為突破放量、`<1` 為突破量不足，其餘量能普通。追蹤後續 10 根日 K：未回踩保留等待狀態；觸及突破位上方容許範圍且收盤守住為回踩；最低價跌破下方容許範圍再收回則獨立標記「跌破後收復」，不標為一般縮量回踩。容許範圍在突破日固定為 `min(原突破價 × 0.5%, 突破前14根平均 True Range × 0.25)`，不隨後續波動擴大。回踩 RVOL `<0.7` 為縮量、`>=1.5` 為放量，其餘量能普通。

收盤跌破原突破位即失效，超過 10 根則觀察期結束；終止狀態保留到原突破後第 20 根，之後不再展示，期間若出現新突破可建立新形態。正常追蹤中不因連創新高改變原突破位。事件日與事件 RVOL 一起保存，最新日 RVOL 另列，避免把過去回踩標籤配上今天量能。圖上標出原突破位、突破日與最新事件，表格顯示距原突破位百分比。這些是向上突破／回踩觀察規則，門檻尚未經真實市場績效驗證，不修改既有策略評分或 VP JSON schema；RVOL 未加入 Telegram。

批次 MACD 掃描使用 America/New_York 的實際夏冬令時，不以固定 UTC−4 判斷收盤。

Production gateway 必須設定 `TRUSTED_PROXY_MODE`：Vercel 使用 `vercel`；自架環境只有在最外層 proxy 會覆寫 forwarding headers 時才能使用 `x-forwarded-for`。Redis 故障時一般/data tier 保持 fail-open，但 auth/strict tier 在 production 回 `503` fail-closed。全站回應包含 CSP、HSTS、nosniff、referrer 與 permissions security headers。

Frontend 以 `npm run lint` 作為零 error／零 warning gate；Next.js 16 Route Handler 的 `Request` 參數維持必填，確保 production type generation 可通過。Supabase ticker requests 會忽略已切換頁面後才返回的舊 response，indicator auto-scan 則在 effect 後排程，避免同步 state cascade，同時保持原本的自動載入行為。首頁 Hero 以 `SMART STRATEGY` 作為展示名稱，採響應式左右分欄宣傳排版，左側使用一般使用者可理解的市場分析文案，右側只顯示無文字的原生動態交易趨勢圖；四大策略卡片不顯示裝飾性 emoji。品牌 icon 使用 `services/frontend/public/ptrade.svg`，登入頁、Navbar 與瀏覽器 icon 共用同一份 SVG 資產。

Stripe Checkout 已退出新訂閱 UI 且 production 必須保持 `STRIPE_CHECKOUT_ENABLED=false`；既有 Stripe Customer Portal 與 webhook 仍保留，避免既有訂閱失去取消或狀態同步能力。原有 server-only Price allowlist、Test/Live 隔離、Session 冪等與禁止直接切換方案的安全邊界維持不變。

台灣新訂閱改用綠界信用卡定期定額：Pro 為 NT$320／月、Premium 為 NT$620／月，不提供免費試用。`ECPAY_CHECKOUT_ENABLED` 與 `NEXT_PUBLIC_ECPAY_ENABLED` 預設皆為 `false`。後端驗證首次及每期通知的 SHA256 `CheckMacValue`、拒絕模擬付款開通並以 provider event ID 去重；callback 透過單一 transaction RPC 同步 event、subscription 與聚合 entitlement。所有付費權益都必須有尚未到期的 `current_period_end`，缺失或到期即 fail-closed。上線前執行最新版 `services/frontend/supabase_billing_providers.sql`，撤除 billing/analysis tables 的 anon/authenticated grants、建立取消 outbox/retry、跨 provider entitlement 聚合與 retention RPC；步驟見 `docs/ecpay-recurring.md`。

Telegram webhook 必須設定 `TELEGRAM_WEBHOOK_SECRET`；route 會在解析 payload 前驗證 `X-Telegram-Bot-Api-Secret-Token`，而 `setup_telegram_webhook.py` 會把相同 secret 註冊至 Telegram。綁定碼透過 transaction RPC 同時完成 token claim、Premium 到期驗證與帳號綁定，失敗不會先消耗 token。

Pro 與 Premium 不支援直接升降級：Stripe 與 ECPay 共用 `billing_checkout_intents`，由 transaction RPC 鎖定 user row 並以 partial unique index 保證每位使用者同時只能有一個跨 provider Checkout；存在有效、pending、past-due 訂閱或其他付款頁時回傳 `409`，30 分鐘後才可釋放逾期 reservation。`users` 只保存由 `billing_subscriptions` 聚合出的最佳有效 entitlement，Stripe 延遲事件不得撤銷仍有效的 ECPay 權益，反之亦然。綠界取消會先建立 durable outbox，再呼叫 provider；本地同步失敗可由 `/api/admin/ecpay-cancel-retry` 以 CAS claim 重試並透過 provider query 復原。`GET /api/admin/ecpay-reconcile` 使用綠界 `QueryCreditCardPeriodInfo` 核對金額與執行狀態；provider 拒絕查詢時會先回報經單行化與長度限制的 `RtnCode/RtnMsg`，不再誤判為 identity mismatch，也不輸出完整 provider payload。`.github/workflows/ecpay_reconcile.yml` 每日呼叫該 API，API 失敗、findings 或 unresolved events 會使 workflow 失敗，並以 `BILLING_ALERT_TELEGRAM_CHAT_ID` 指定的獨立 Telegram 管理群通知可追查的 issue、subscription/user/event ID 與安全化 detail，GitHub failure email 作為備援。failed/stuck events 也會透過 `BILLING_ALERT_WEBHOOK_URL` 告警。正式 Checkout 仍必須保持關閉，直到 migration、排程、告警、人工補帳與 sandbox/live E2E 全部驗收。

所有 cookie-authenticated billing mutation 在 production 會精確比對 `NEXT_PUBLIC_APP_URL` Origin；production URL 必須是單一 HTTPS origin。Stripe、ECPay 與 Telegram webhook 使用流式 body size cap；billing event 僅保存 allowlist 摘要，管理員可透過 `/api/admin/billing-retention` 清除 30–365 天以前已處理事件（預設 90 天）。

Repository 以 MIT License 開源；貢獻、安全通報與社群行為分別見 `CONTRIBUTING.md`、`SECURITY.md` 與 `CODE_OF_CONDUCT.md`。安全弱點不得透過 public issue 附上 exploit、secret 或 production payload。

### 回測/優化

```bash
python backtest_multi.py            # 多策略日線回測
python pre_market.py --dry-run      # 開盤前觀察清單
python intraday.py --dry-run        # 盤中 1H 確認
```

### 測試

```bash
pytest tests/                       # Python tests
cd services/frontend && npm test    # Frontend Vitest
cd services/frontend && npm run lint
cd services/frontend && npm run build
```

### Commit 前文件一致性檢查

安裝 repository hooks：

```bash
bash scripts/install-hooks.sh
```

安裝後會啟用兩個 hooks：

- `scripts/pre-commit` 在 commit 前檢查 staged files。
- 功能程式碼有修改時，必須同步 staged 根目錄 `README.md`。
- 核心契約、state schema、workflow、部署拓撲或 production module 結構有變更時，必須同步 staged `docs/CODEX_ARCHITECTURE.md`。
- Hook 負責確認文件包含在同一個 commit；文件內容是否與實作一致，仍須在完整 diff review 與 commit 前的獨立 sub-agent review 中確認。
- `scripts/pre-push` 禁止人工或 AI agent 直接 push `main`，並驗證工作 branch 必須使用 `feat/*`、`fix/*`、`refactor/*` 或 `chore/*`，再透過 Pull Request 合併。Tag 與刪除非 main branch 不受命名檢查影響；GitHub Actions 自動持久化 `data/accum_state.json` 是唯一的 main 直推例外。

標準交付流程：

```text
main → 建立工作 branch → 修改/測試 → sub-agent review → commit
     → push 工作 branch → 建立 PR（base: main）→ CI/review → merge
```

---

## 檔案結構

```
config.py                            # 全域設定（觀察清單、分類、閾值）
core/
├── signal.py                        # StrategySignal schema
├── base_strategy.py                 # BaseStrategy ABC
├── data_provider.py                 # YahooProvider (batch download)
├── indicators.py                    # VP (histogram-based) + ATR + VWAP 等
├── vp_multitf.py                    # VP 多時間框架計算
├── market_context.py                # VIX、SPY 狀態
regime/
├── engine.py                        # RegimeState (backtest 用)
strategies/
├── vp_signals.py                    # VP 策略信號 (backtest 用)
├── vwap_signals.py                  # VWAP 策略信號 (backtest 用)
├── trend_signals.py                 # Trend 策略信號 (backtest 用)
├── accumulation/
│   ├── config.py                    # 累積追蹤閾值
│   ├── detector.py                  # 6 指標日評分 (0-18)
│   ├── phase_classifier.py          # Wyckoff Phase A-E
│   ├── entry_triggers.py            # Spring / LPS / SOS
│   ├── tracker.py                   # State persistence + decay
│   └── notifications.py            # Trigger/Report 格式化
scoring/
├── confidence.py                    # Legacy 評分 (backtest 用)
scan_all.py                          # VP 多時間框架掃描主程式
accumulation.py                      # 累積追蹤主程式
pre_market.py                        # 開盤前觀察清單
intraday.py                          # 盤中確認
backtest_multi.py                    # 多策略回測
notifications/                       # Telegram / Teams 發送
data/
├── scan_results.json                # VP 掃描結果
├── accum_state.json                 # Accumulation 狀態（CI auto-commit）
tests/                               # 137 個 pytest 測試
```

---

## GitHub Actions

| Workflow | 時間 (UTC) | 功能 |
|----------|-----------|------|
| `vp_scanner.yml` | 21:05 Mon-Fri | VP Scan + Accumulation + auto-commit state |
| `pre_market.yml` | 13:00 Mon-Fri | 開盤前觀察清單 |
| `backtest.yml` | 手動觸發 | 回測/優化 |
| `tests.yml` | PR/Push | CI 測試 |

---

## Telegram 通知

### VP Scan 結果

```
📊 VP Multi-TF — 2026-07-13 16:05 ET
🟡 VIX: 15.0 | SPY: above_va

🟢 Bullish (Above VA 2+ TFs):
  AAPL $315.32 — D:129% W:151% M:160%
  AMD $557.89 — D:119% W:197% M:184%

🔴 Bearish (Below VA 2+ TFs):
  AI $8.95 — D:-0% W:-6% M:-8%
  ORCL $140.64 — D:-22% W:-10% M:-12%
```

### Accumulation Trigger Alert

```
⚡ SPRING TRIGGERED — AVGO

Entry: $165.20 | SL: $158.50 | TP: $185.00
R:R: 1:2.9
Phase C (85%) — 跌破 $160.00 後收回 + 量 1.8x median
Action: PILOT BUY 10-25%
```

---

## 設計原則

1. **拍賣理論核心** — VP 顯示公允價值，交易在價格與價值的互動點
2. **多時間框架對齊** — 大方向 + 中期 + 短線三者一致 = 高信心
3. **State Persistence** — Accumulation 狀態跨天累積，CI auto-commit
4. **UI 與計算分離** — Scanner 存 JSON，UI 只讀
5. **策略保留但分離** — VP/VWAP/Trend 信號偵測保留給 backtest 使用

### AI 公司財報月曆

登入後可從導覽列的「AI Earnings」（`/ai-earnings`）查看從美東今天起至兩個月後（含起訖日）追蹤清單內 AI 相關上市公司的財報日期與盤前／盤後時段。伺服器需設定 `FINNHUB_API_KEY`；資料由 Finnhub 提供並快取一小時，來源未設定或不可用時頁面會顯示錯誤。清單不是所有 AI 公司，日期可能變更或尚未公布，請以公司公告為準。
