# 500 公尺分析台（issue #3、#4）

量測日 2027-01-02，桌機 i7-12700＋RTX 3070、Windows 11、Chrome 159。數字只代表這台電腦，手機與真實網路沒有量。

## 和 issue #3 的差異

| issue 寫的 | 實際做的 | 原因 |
|---|---|---|
| MapLibre＋Deck.gl | 自己畫的行政界線＋WebGPU 點位 | 套件還沒安裝。底圖介面是 `web/src/basemap.ts` 的 `Basemap`，之後另寫一個換上 |
| WebGL2 降級 | Canvas 2D 降級 | 三百萬點在 Canvas 2D 仍有約 60 FPS，少維護一套著色器 |
| 最危險前 5 處路口 | 件數最多的 5 個 50 公尺格 | 沒有流量分母，不能說危險；資料沒有路口代碼 |
| 車站、公車站、自畫多邊形 | 車站可以搜尋當圓心；另外可點地圖或輸入座標 | 公車站沒有資料（要 TDX 金鑰）；自畫多邊形沒做 |
| 首次查詢 < 300 ms | **沒有全部達到**：限 20 Mbps 時 77% 達到 | 見下面「查詢時間」 |

查詢照 Phase 0 的結論：精簡索引檔＋每組 1,024 筆的 GeoParquet，HTTP Range 只抓需要的組。

## 圓心

- 學校、車站（高鐵、臺鐵、捷運，不含出入口）：打名稱搜尋。網址是 `#at=經度,緯度`。
- 自選位置：點地圖、在搜尋框輸入「緯度, 經度」，或用方向鍵移動地圖後按 Enter。座標取整到小數 4 位（約 11 公尺），
  查詢、網址（`#point=經度,緯度`）與匯出檔都用同一個值。不要求定位權限，`web/_headers` 也把定位關掉。
- 換圓心會留一筆瀏覽紀錄，按上一頁回到前一個。`#` 後面的內容不會送給伺服器；但查詢抓的資料範圍，伺服器看得出大概在哪一帶。
- 只接受東經 117.5–123、北緯 21–27 度。海上也可能查到事故，那是來源的座標填錯（例如 22.0, 119.0 附近有 3 件）。

## 資料欄位

`scripts/clean_accidents.py` 從警政署年度檔多留兩欄：

- `kind` 事故類型：1 人與車、2 車與車、3 單一車輛、4 平交道、0 沒填。
- `parties` 當事者類別的位元和：1 行人（含輔助代步器材）、2 自行車（含電動輔助自行車）、4 其他慢車（微型電動二輪車等）、
  8 機車、16 小客車與小貨車、32 大客車與大貨車、64 其他。乘客與沒填的不算。

112 年中原始檔改過分類：客貨兩用車從「小貨車」改列「小客車」，所以兩者合併，分開看會出現假的消長。
沒見過的類別名稱會讓管線停下來，不會悄悄歸到其他。

同一起事故的各列偶爾填得不一樣（每年事故類型 3–26 列、死傷數 19–34 列），取檔案裡先出現的那一列。
死亡數只含當場或 24 小時內（A1）：八年的 A2 沒有任何一件填死亡人數大於 0。

## 距離

用 GRS80 橢球在兩點中間緯度的曲率半徑換算公尺（`crates/geocore/src/geo.rs`），500 m 內和 Vincenty 反算差不到 0.01 mm。
之前的平均半徑球面距離在台灣南北向約多算 0.4%（500 m 差 2 m）；[DATA_AUDIT.md](DATA_AUDIT.md) 的 Phase 0 數字是用舊公式量的。

比公式大得多的誤差來源，都沒有辦法在這裡修正：

- 來源沒公告經緯度的大地基準，當作 WGS84。
- 事故座標是警方登記的，有填錯或共用座標的情形。
- 圓心是校園範圍的代表點，不是校門；距離是直線，不是步行路線。

## 彙總規則（`crates/query/src/analysis.rs`）

- 四組篩選：年、時段、事故類型、當事者。同一組內任一符合，各組之間都要符合。
- 每個選項旁的件數套用「其他組」的篩選，不套用自己那組；圖卡上的件數則是全部套用後的。
- 時段以半小時格記錄，左含右不含。上學 07:00–08:00、放學 16:00–17:30，含週末與寒暑假。
- 熱點格 50 m 見方，以圓心為原點對齊正北。格線怎麼切會影響結果。
- 篩選後少於 30 件不排集中位置，單格少於 3 件不列；30 與 3 是自訂的門檻，不是統計檢定。

## 和暴力法比對

`scripts/verify_analysis.py` 另外寫了一份：直接讀警政署 ZIP 的每一列、自己合併事故、用 Vincenty 距離逐筆篩選加總，
不使用管線的中間檔，也不使用 Rust 程式。對照的另一邊是頁面實際用的 `core.ts`＋wasm。

| 項目 | 結果 |
|---|---:|
| 隨機學校（固定種子） | 300 所 |
| 查詢（每所 4 種篩選） | 1,200 次 |
| 圓內事故 | 225,766 件（每所中位 323、最多 5,445） |
| 比對內容 | 件數、死傷、96 個月、四組篩選件數、熱點格、每一筆明細 |
| **不符** | **0** |

合成資料的同一套比對在 `tests/test_pipeline.py`，CI 會跑。

## 下載量

全部 4,444 所學校各查一次（位元組是回應本文，不含 HTTP 標頭）：

| | 中位 | P95 | 最大 |
|---|---:|---:|---:|
| 首次（含索引檔 118 KB） | 201 KB | 305 KB | 407 KB |
| 索引已載入 | 83 KB | 188 KB | 290 KB |

全部低於 500 KB。另外第一次開頁還要下載（gzip 後）wasm 248 KB、學校清單 83 KB、車站清單 18 KB、頁面程式與樣式約 41 KB，以及幾格界線圖磚。
全台點位檔 2,958,502 點 3.0 MB，按了按鈕才下載；座標取整到約 8 公尺，只拿來看分布，統計不用它。

## 查詢時間

`bench/run.mjs`（Playwright 內附的 Chromium 161、無頭），加了兩欄以後重測：100 所學校、每個請求 50 ms 延遲、下行限 20 Mbps。單位 ms。

| 每組 1,024 筆（頁面用的） | 中位 | P95 | 最大 | < 300 ms |
|---|---:|---:|---:|---:|
| 第一次查（含索引檔） | 232 | 331 | 360 | **77%** |
| 索引已載入 | 108 | 206 | 235 | 100% |
| 含 wasm 下載與編譯 | 405 | 513 | 536 | 0% |

第一次查沒有全部低於 300 ms，比加欄位前（中位 215、P95 317、88%）慢一點。時間花在網路：
抓索引檔 118 KB 中位 126 ms、抓資料組 105 ms、wasm 解碼 1 ms。頁面一打開就先抓索引，所以之後換地點是「索引已載入」那一列。
改成每組 4,096 筆時索引較小，第一次查 89% 達到，但每次查詢要多抓約三倍資料，換地點的中位數從 108 變 171 ms，沒有採用。
這是查詢本身的時間，不含頁面、學校與車站清單；整頁從打開到出現答案沒有量。

## 繪製速度與記憶體

`node web/tests/perf.mjs`：全台 2,958,502 點，每一幀都移動或縮放，關掉垂直同步；WebGPU 等顯示卡做完才算一幀。

| 繪製 | 畫布 | 平移 中位／P95 | 縮放 中位／P95 | 頁面記憶體 載入前 → 後 |
|---|---|---|---|---|
| WebGPU | 358×296 | 12.1／14.0 ms（83 FPS） | 5.2／12.3 ms（194 FPS） | 4 → 16 MB |
| WebGPU | 715×520 | 10.5／12.0 ms（95 FPS） | 5.1／10.9 ms（198 FPS） | 6 → 19 MB |
| Canvas 2D | 358×296 | 15.6／16.9 ms（64 FPS） | 15.8／22.9 ms（63 FPS） | 4 → 17 MB |
| Canvas 2D | 715×520 | 16.5／17.8 ms（60 FPS） | 13.9／21.6 ms（72 FPS） | 6 → 21 MB |

FPS 是中位幀時間換算的。像素密度 1。記憶體是 `measureUserAgentSpecificMemory`，不含顯示卡上的點位緩衝區（11.8 MB）。
WebGPU 裝置中途失效會換成 Canvas 2D。E2E 測了兩種：裝置被銷毀、Chrome 的顯示卡行程當掉（用除錯協定觸發）。

## 匯出

- CSV：UTF-8 BOM；開頭幾行以 `#` 起頭，寫範圍、年份、篩選條件、限制、來源、授權（pandas 用 `comment="#"`）。文字欄位若以 `= + - @` 等開頭會補單引號。
- GeoJSON：同樣的說明放在頂層 `metadata`。
- 圖卡：1080×1350 PNG，帶來源、授權、匯出日期與「件數多不等於比較危險」。

- 英文頁匯出的欄名、說明與圖卡是英文；校名、站名與官方顯名文字保留中文。

## 語言

中文在 `/`、英文在 `/en/`，打包時由同一份 `web/index.html` 產生。文字在 `web/src/strings.ts` 與 `english.ts`，形狀相同，
少一句型別檢查就不會過；測試會檢查英文頁沒有多餘的漢字。切換語言時圓心與篩選都留著。英文沒有請母語人士看過。

## 無障礙

`web/tests/a11y.mjs`（Chrome 159、axe-core 4.14，WCAG 2.2 A／AA 與最佳做法）：

- 中英文 × 深淺色 × 390／1440 px × 三種狀態，加上載入失敗與高對比模式，共 28 次，沒有違規。
- axe 無法自動判定的是單一數字的對比、被遮住一部分的文字、只有符號的縮放按鈕；看過截圖，沒有逐一量。
- 高對比模式：地圖、長條、勾選狀態跟著系統色。是 Chrome 模擬的，沒有在 Windows 對比主題實際看。
- 只用鍵盤走完 47 站，順序照畫面、焦點都看得到；地圖可用方向鍵與 Enter。
- 不碰地圖也讀得到完整結果：用鍵盤搜尋後，件數、死傷、篩選、每月數字（表格）、集中位置（清單）都是文字。
  原本缺篩選後的死傷人數（上方四個數字是全部的），已加到篩選提示列；`e2e.mjs` 用鍵盤走一遍，並和匯出檔、月表加總核對。
- 沒有用真的螢幕報讀器試過。

## 回應標頭

`web/_headers` 是唯一的一份：本機的 `web/serve.mjs` 照它送，`web/build.mjs` 把它複製到輸出資料夾，並把內容安全政策寫進頁面的 `<meta>`
（主機不能設標頭時仍有保護，但少了 `frame-ancestors`）。沒有任何外部來源，也不允許行內程式與樣式。
Trusted Types 是強制的（`require-trusted-types-for 'script'; trusted-types 'none'`），不是只回報。
資料檔 116 MB，超過部分靜態主機的單檔上限；資料放到別的網域時的做法與實驗結果見 [DEPLOY.md](DEPLOY.md)。

## 執行

```sh
cargo build --release --locked --target wasm32-unknown-unknown -p tw-geo-query --lib
node web/build.mjs target/wasm32-unknown-unknown/release/tw_geo_query.wasm   # 輸出 web/dist
node web/serve.mjs                                                          # 印出本機網址
tsc -p web/tsconfig.json                                                    # 型別檢查，要自備 TypeScript
node --test "web/tests/*.test.mjs"
node web/tests/e2e.mjs <playwright 套件資料夾> [截圖資料夾]                    # 要有 Chrome；沒有 WebGPU 見下面
node web/tests/a11y.mjs <playwright 套件資料夾> <@axe-core/playwright 套件資料夾> [截圖資料夾]
node web/tests/cross-origin.mjs <playwright 套件資料夾> <wasm>               # 資料放別的網域
python3 scripts/verify_analysis.py --accidents <事故 ZIP 根目錄> [--seed 數字]
```

瀏覽器測試預設用 `data/out/build/dist` 的真資料。沒有真資料時：

```sh
python3 tests/synthetic_site.py                                             # 合成資料，輸出在 data/out/synthetic
GEO_DATA=data/out/synthetic/build/dist node web/tests/e2e.mjs <playwright 套件資料夾>
```

合成資料下，兩個只對真資料有意義的斷言（匯出檔的警政署年度、車站圖資顯名）會印出略過，結尾再列一次。
沒有 WebGPU 的機器要自己設 `GEO_ALLOW_NO_WEBGPU=1`，顯示卡失效的兩項才會列為略過；沒設就算失敗。

網頁沒有第三方套件；`web/build.mjs` 只用 Node 內建的功能去掉 TypeScript 型別（Node 仍標為實驗性）。比對程式會先確認八年的事故檔都在，缺任何一年就停。

## CI

| Job | 內容 |
|---|---|
| `test` | fmt、clippy、Rust 測試、wasm 編譯、Node 單元測試、Python 合成資料端對端 |
| `supply-chain` | `cargo deny check`；`cargo cyclonedx` 產生查詢核心的 CycloneDX 1.5 SBOM（artifact `sbom`） |
| `browser` | 合成資料上跑 `e2e.mjs`、`a11y.mjs`、`cross-origin.mjs`，用 runner 內建的 Chrome |

- Playwright 與 axe 版本鎖在 `web/e2e/package-lock.json`。Chrome 沒鎖版本，跟著 runner。
- 新的兩個 job **還沒在 GitHub 上跑過**。2027-01-02 在 Windows 本機照步驟跑過；沒跑的是安裝步驟（Node 套件、apt、pip、cargo install）和 `cargo cyclonedx`（這台沒裝）。
- CI 沒跑型別檢查（倉庫還沒有鎖定版本的 TypeScript）。2027-01-02 在本機用 7.0.2 與 6.0.3 各跑一次，沒有錯誤；內建型別缺的兩個 WebGPU 宣告補在 `web/webgpu.d.ts`。

## WebMCP：目前不做

2027-01-02 查與試的結果：

- 規格是 W3C 社群小組[草稿](https://webmachinelearning.github.io/webmcp/)（2026-12-29），不在標準軌道上。草稿的入口是 `window.toolManager`。
- Chrome 的[文件](https://developer.chrome.com/docs/ai/webmcp/imperative-api)與本機 Chrome 159 是 `document.modelContext`（要開旗標才出現；`window.toolManager` 不存在）。
- [Chrome Platform Status](https://chromestatus.com/feature/5117755740913664)：原生試用 149 版起、延長到 166，預計 162 版推出；Mozilla 正面，WebKit [反對](https://github.com/WebKit/standards-positions/issues/670)。

本機開旗標是試得到的，但不算穩定：入口名稱在草稿和瀏覽器裡不一樣，現在寫的很可能要重寫；一般使用者要到正式推出才用得到。
等名稱定案後再做唯讀工具（學校名＋半徑 → 事故摘要，沿用 `core.ts`），摘要要帶「件數多不等於比較危險」。

## 還沒做

- 街道底圖（等 `maplibre-gl`、`pmtiles`）、公車站、自畫範圍。
- 手機實機、Safari、Firefox、螢幕報讀器、Windows 對比主題實看。
- 實際部署；`security.txt`（要先在倉庫開啟私下回報）。
- 界線在高縮放層級可見細縫，是圖磚各環各自簡化造成的。
- `croissant.json`、`datapackage.json`、PMTiles 只用本倉庫的測試檢查過，沒跑 `mlcroissant`、`frictionless`、`pmtiles verify`，也沒用 MapLibre 畫過。
- 同樣的輸入與同一版 Python／zlib 會產生位元組相同的檔案；跨 zlib 版本沒有比過。事故 ZIP 的下載日期沒有記錄（`retrieved` 是 `null`）。
