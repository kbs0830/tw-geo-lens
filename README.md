# TW Geo Lens · 全台開放空間資料零後端瀏覽器分析台

> **Zero-backend cloud-native Taiwan open geospatial workbench (PMTiles + GeoParquet + WebGPU).**
>
> 採用 2027 雲端原生空間格式（PMTiles＋GeoParquet HTTP Range）與 WebGPU 渲染，讓一般民眾、記者與研究員免寫程式、零後端伺服器即可在瀏覽器即時交叉篩選全台百萬筆開放空間資料。

- **License**: MIT
- **Target Stack (2027 Standards)**: PMTiles · GeoParquet · Rust/Python ETL · WebGPU (Deck.gl / MapLibre) · TypeScript · Static Hosting ($0 backend)
- **Author**: [@kbs0830](https://github.com/kbs0830) · [kbs0830.com](https://kbs0830.com)

## Status / 目前進度

**Not deployed yet.** A local web page (Chinese and English) works: pick a school, a station or any point, see crashes within 500 m, filter and export. There is no street basemap. Details and measurements: [docs/ANALYSIS.md](docs/ANALYSIS.md).
**還沒有上線。** 本機網頁已可用：選學校、看 500 公尺內的事故、交叉篩選、匯出；還沒有街道底圖。做法與實測在 [docs/ANALYSIS.md](docs/ANALYSIS.md)。

- Merged eight years (2018–2025) of Taiwan police crash records into 2,958,502 points; sources, licenses and checksums are in [docs/DATA_AUDIT.md](docs/DATA_AUDIT.md).
- A 500 m query around an elementary school, run in headless Chromium against a **local** server (1,024 rows per group, compact index): median 215 ms on a simulated 20 Mbps / 50 ms link, 88% under the 300 ms target, every query under 500 KB, no missed points. This excludes the one-time 237 KB WebAssembly download. Real networks, CDNs and phones have not been measured.
- 八年 2,958,502 個事故點；國小周邊 500 公尺的第一次查詢全部低於 500 KB、漏點 0，模擬 20 Mbps 時 88% 在 300 毫秒內（不含一次性的程式下載）。真實網路與手機還沒測。

## Data pipeline / 資料管線

One command turns local source files into static files. It downloads no data; get the sources listed in [pipeline/sources.json](pipeline/sources.json) yourself.
一支指令把本機的來源檔轉成靜態檔，不會下載資料；來源檔請照 [pipeline/sources.json](pipeline/sources.json) 自行取得。

```sh
python3 scripts/build.py --raw data/raw --accidents <folder with y107/a107.zip ... y114/a114.zip>
```

Needs Rust (stable, edition 2024), Python 3.12+ and numpy. Output in `data/out/build/dist/`:

| File | Content |
|---|---|
| `accidents-1024.parquet`, `.idx` | accident points, Hilbert-sorted GeoParquet (GZIP, 1,024 rows per group) and compact index |
| `accidents-overview.bin` | all accident positions on a grid of about 8 m, for drawing the whole country only |
| `schools.geojson` | one representative point per polygon of the zone-121 and zone-119 school maps |
| `stations.geojson` | HSR, TRA and metro station records, metro exits flagged |
| `taiwan-admin.pmtiles` | boundaries: layer `counties` (zoom 4–12), `towns` (7–12), `villages` (10–12) |
| `provenance.json`, `croissant.json`, `datapackage.json` | sources, SHA-256, record counts, license and attribution |

- **Not included / 未包含**：公車站牌（需 TDX 金鑰）；鄉鎮、村里界壓縮檔內附的三和村補充圖層（只用主圖層）。
- The build stops if a source file's SHA-256 differs from the manifest, and if any 500 m pruned query differs from a full scan of the cleaned table.
- Same inputs, same code and same Python/zlib build give byte-identical files. Byte equality across different zlib builds (GeoJSON is unaffected; PMTiles is compressed by Python) has not been checked.
- `datePublished` in `croissant.json` is a fixed value in the manifest. The download date of the accident ZIPs was not recorded, so it is `null`.
- Each ring is simplified on its own, so shared borders may show slivers at low zoom.
- `croissant.json`, `datapackage.json` and the PMTiles file are checked by this repository's tests only; `mlcroissant`, `frictionless` and `pmtiles verify` have not been run.
- **The PMTiles file has not been rendered in MapLibre yet**; this repository's own small reader (`web/src/basemap.ts`) draws it.
- Hosting templates (not deployed): [docs/DEPLOY.md](docs/DEPLOY.md).
- Tests: `python3 -m unittest discover -s tests` (synthetic inputs under 50 KB).

## Planned / 規劃中的功能

- **Cloud-Native Geospatial ($0 Backend)** — Converts heavy Taiwan government open geospatial datasets into **PMTiles** (single-file vector tiles) and **GeoParquet** (spatially sorted with Hilbert/Z-order curves for HTTP Range pruning), hosted purely on static object storage / CDN.
- **3-Second Citizen Spatial Queries** — Draw a circle or pick any Taiwan elementary/junior high school, transit station, or road corridor to instantly cross-filter multi-year traffic crashes, pedestrian infrastructure, transit stops, and demographic layers right in the browser.
- **Reproducible exports** — journalists and researchers can reproduce every chart and CSV export.

## Roadmap / 開發藍圖

See [GitHub Issues](https://github.com/kbs0830/tw-geo-lens/issues) for phased milestones:
1. Phase 0: Taiwan open geospatial dataset audit (license, coordinate integrity, row counts) & HTTP Range byte-transfer benchmark (PMTiles + Hilbert-sorted GeoParquet)
2. Reproducible ETL Pipeline: Automated converter to PMTiles + Hilbert GeoParquet + `croissant.json` + SHA-256 provenance
3. WebGPU Interactive Workbench: MapLibre + Deck.gl WebGPU million-point cross-filtering, school-zone 500m safety audit & instant CSV/GeoJSON/PNG card export
4. 2027 Standards & Civic Launch: Bilingual `zh-TW`/`en`, WebMCP read-only spatial query, WCAG 2.2 AA & `forced-colors`

## License

Released under the [MIT License](LICENSE).
