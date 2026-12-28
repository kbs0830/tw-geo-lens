# TW Geo Lens · 全台開放空間資料零後端瀏覽器分析台

> **Zero-backend cloud-native Taiwan open geospatial workbench (PMTiles + GeoParquet + WebGPU).**
>
> 採用 2027 雲端原生空間格式（PMTiles＋GeoParquet HTTP Range）與 WebGPU 渲染，讓一般民眾、記者與研究員免寫程式、零後端伺服器即可在瀏覽器即時交叉篩選全台百萬筆開放空間資料。

- **License**: MIT
- **Target Stack (2027 Standards)**: PMTiles · GeoParquet · Rust/Python ETL · WebGPU (Deck.gl / MapLibre) · TypeScript · Static Hosting ($0 backend)
- **Author**: [@kbs0830](https://github.com/kbs0830) · [kbs0830.com](https://kbs0830.com)

## What It Does / 核心功能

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
