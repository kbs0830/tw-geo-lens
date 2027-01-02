# TW Geo Lens · 學校 500 公尺內的交通事故

繁體中文 · [English](README.en.md)

打校名、車站或座標，看周邊 500 公尺內 2018–2025 年的傷亡交通事故：件數、死傷、上放學時段、當事者、集中位置，可以匯出 CSV、GeoJSON 和圖卡。
查詢在你的瀏覽器裡算，主機只放靜態檔。**還沒有上線**，目前只能在自己的電腦上跑。

> **件數多不等於比較危險，也不能拿來替學校排名。** 這裡沒有人流和車流量，算不出風險。

![高雄市三民區愛國國小周邊 500 公尺：左邊是件數與死傷，右邊是事故點位與行政界線](docs/images/desktop-zh.png)

<img src="docs/images/mobile-zh.png" width="300" alt="手機寬度的同一頁">

*本機頁面、真資料、Chrome 截圖。資料來源見下方。*

## 在自己的電腦上跑

需要 Rust（含 `wasm32-unknown-unknown`）、Python 3.12 以上和 numpy、Node 24 以上。網頁本身沒有第三方套件。

只想看畫面（合成資料，不是真的事故）：

```sh
python3 tests/synthetic_site.py
cargo build --release --locked --target wasm32-unknown-unknown -p tw-geo-query --lib
node web/build.mjs target/wasm32-unknown-unknown/release/tw_geo_query.wasm
node web/serve.mjs data/out/synthetic/build/dist        # 印出網址
```

用真資料：照 [pipeline/sources.json](pipeline/sources.json) 自己下載來源檔（本倉庫不附、指令也不會幫你下載），然後

```sh
python3 scripts/build.py --raw data/raw --accidents <放 y107/a107.zip … y114/a114.zip 的資料夾>
cargo build --release --locked --target wasm32-unknown-unknown -p tw-geo-query --lib
node web/build.mjs target/wasm32-unknown-unknown/release/tw_geo_query.wasm
node web/serve.mjs
```

產物在 `data/out/build/dist/`：事故 GeoParquet 與索引、全台點位、學校、車站、行政界線 PMTiles，以及 `provenance.json`、`croissant.json`、`datapackage.json`。
清單有記 SHA-256，來源檔對不上就停；剪枝查詢和全表掃描不同也會停。

## 資料來源與授權

| 資料 | 來源 |
|---|---|
| 傷亡道路交通事故 107–114 年（2018–2025） | 內政部警政署 |
| 學校範圍圖、高鐵／臺鐵／捷運車站、縣市／鄉鎮／村里界 | 內政部國土測繪中心 |

全部依[政府資料開放授權條款－第1版](https://data.gov.tw/license)使用，必須顯名；頁面和匯出檔都帶顯名文字，完整清單與雜湊在 `provenance.json`，盤點紀錄在 [docs/DATA_AUDIT.md](docs/DATA_AUDIT.md)。
程式是 [MIT](LICENSE)。

## 限制

- 只有傷亡事故（A1、A2），沒有只有財損的。死亡只算當場或 24 小時內。
- 圓心是校園範圍的代表點，不是校門；距離是直線。
- 座標是警方登記的，填錯的沒有逐筆修正；來源沒公告大地基準，當作 WGS84。
- 街道底圖還沒做，目前只畫行政界線。公車站沒有資料。
- 只在一台桌機的 Chrome 測過。**沒有測過**手機實機、Safari、Firefox、螢幕報讀器。
- 還沒有部署到任何主機。

## 無障礙與安全

- 中英文介面、320 px 不橫向捲動、可以只用鍵盤操作；不看地圖也讀得到件數、死傷、篩選結果、每月件數和集中位置。
- axe（WCAG 2.2 AA）自動檢查沒有違規；高對比模式用 Chrome 模擬看過。
- 嚴格 CSP（沒有行內程式與樣式、沒有外部來源）、COOP、COEP、CORP；Trusted Types 是**強制**的（`require-trusted-types-for 'script'`）。

## 文件

| 文件 | 內容 |
|---|---|
| [docs/ANALYSIS.md](docs/ANALYSIS.md) | 算法、比對、實測數字、測試、CI、WebMCP 評估 |
| [docs/DEPLOY.md](docs/DEPLOY.md) | 靜態部署、各家限制、資料放別的網域 |
| [docs/DATA_AUDIT.md](docs/DATA_AUDIT.md) | 資料盤點、授權、清理紀錄 |

規劃中的工作在 [GitHub Issues](https://github.com/kbs0830/tw-geo-lens/issues)。
