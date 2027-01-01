# TW Geo Lens · 全台開放空間資料零後端瀏覽器分析台

> **Zero-backend cloud-native Taiwan open geospatial workbench (PMTiles + GeoParquet + WebGPU).**
>
> 採用 2027 雲端原生空間格式（PMTiles＋GeoParquet HTTP Range）與 WebGPU 渲染，讓一般民眾、記者與研究員免寫程式、零後端伺服器即可在瀏覽器即時交叉篩選全台百萬筆開放空間資料。

- **License**: MIT
- **Target Stack (2027 Standards)**: PMTiles · GeoParquet · Rust/Python ETL · WebGPU (Deck.gl / MapLibre) · TypeScript · Static Hosting ($0 backend)
- **Author**: [@kbs0830](https://github.com/kbs0830) · [kbs0830.com](https://kbs0830.com)

## Status / 目前進度

**Phase 0 only: there is no usable app yet.** 目前只有資料盤點與查詢原型，還沒有網頁工具。

- Merged eight years (2018–2025) of Taiwan police crash records into 2,958,502 points; sources, licenses and checksums are in [docs/DATA_AUDIT.md](docs/DATA_AUDIT.md).
- A 500 m query around an elementary school, run in headless Chromium against a **local** server (1,024 rows per group, compact index): median 215 ms on a simulated 20 Mbps / 50 ms link, 88% under the 300 ms target, every query under 500 KB, no missed points. This excludes the one-time 237 KB WebAssembly download. Real networks, CDNs and phones have not been measured.
- 八年 2,958,502 個事故點；國小周邊 500 公尺的第一次查詢全部低於 500 KB、漏點 0，模擬 20 Mbps 時 88% 在 300 毫秒內（不含一次性的程式下載）。真實網路與手機還沒測。

## Planned / 規劃中的功能

- **Cloud-Native Geospatial ($0 Backend)** — Converts heavy Taiwan government open geospatial datasets into **PMTiles** (single-file vector tiles) and **GeoParquet** (spatially sorted with Hilbert/Z-order curves for HTTP Range pruning), hosted purely on static object storage / CDN.
- **3-Second Citizen Spatial Queries** — Draw a circle or pick any Taiwan elementary/junior high school, transit station, or road corridor to instantly cross-filter multi-year traffic crashes, pedestrian infrastructure, transit stops, and demographic layers right in the browser.
- **Verifiable Open Data Provenance** — Ships with automated ETL pipelines, SHA-256 checksums, **MLCommons Croissant (`croissant.json`)**, and Frictionless `datapackage.json` so journalists and researchers can reproduce every chart and CSV export.

## Roadmap / 開發藍圖

See [GitHub Issues](https://github.com/kbs0830/tw-geo-lens/issues) for phased milestones:
1. Phase 0: Taiwan open geospatial dataset audit (license, coordinate integrity, row counts) & HTTP Range byte-transfer benchmark (PMTiles + Hilbert-sorted GeoParquet)
2. Reproducible ETL Pipeline: Automated converter to PMTiles + Hilbert GeoParquet + `croissant.json` + SHA-256 provenance
3. WebGPU Interactive Workbench: MapLibre + Deck.gl WebGPU million-point cross-filtering, school-zone 500m safety audit & instant CSV/GeoJSON/PNG card export
4. 2027 Standards & Civic Launch: Bilingual `zh-TW`/`en`, WebMCP read-only spatial query, WCAG 2.2 AA & `forced-colors`

## License

Released under the [MIT License](LICENSE).
