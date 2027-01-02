# TW Geo Lens · Traffic crashes within 500 m of a school

[繁體中文](README.md) · English

Type a school, a station or coordinates and see the injury and fatal crashes within 500 m, 2018–2025: counts, casualties, school commute hours, road users and the spots where they cluster, with CSV, GeoJSON and image card export.
Queries run in your browser against static files. **It is not online yet**: for now you run it on your own computer.

> **More crashes does not mean more dangerous, and these numbers must not be used to rank schools.** There is no footfall or traffic count, so risk cannot be worked out.

![500 m around an elementary school in Kaohsiung: counts and casualties on the left, crash points and administrative boundaries on the right](docs/images/desktop-en.png)

<img src="docs/images/mobile-en.png" width="300" alt="The same page at phone width">

*Screenshots of the local page with real data in Chrome. School and village names stay in Chinese. Sources are listed below.*

## Run it locally

You need Rust (with `wasm32-unknown-unknown`), Python 3.12+ with numpy, and Node 24+. The web page itself has no third-party packages.

Just to look at the page (synthetic data, not real crashes):

```sh
python3 tests/synthetic_site.py
cargo build --release --locked --target wasm32-unknown-unknown -p tw-geo-query --lib
node web/build.mjs target/wasm32-unknown-unknown/release/tw_geo_query.wasm
node web/serve.mjs data/out/synthetic/build/dist        # prints the URL
```

With real data, download the files listed in [pipeline/sources.json](pipeline/sources.json) yourself (the repository does not include them and no command fetches them), then:

```sh
python3 scripts/build.py --raw data/raw --accidents <folder with y107/a107.zip … y114/a114.zip>
cargo build --release --locked --target wasm32-unknown-unknown -p tw-geo-query --lib
node web/build.mjs target/wasm32-unknown-unknown/release/tw_geo_query.wasm
node web/serve.mjs
```

Output goes to `data/out/build/dist/`: crash GeoParquet and index, national point overview, schools, stations, boundary PMTiles, `provenance.json`, `croissant.json` and `datapackage.json`.
The build stops if a source file does not match its recorded SHA-256, or if a pruned query differs from a full scan.

## Data sources and license

| Data | Source |
|---|---|
| Injury and fatal traffic crashes, 2018–2025 (ROC years 107–114) | National Police Agency, Ministry of the Interior |
| School areas, HSR / TRA / metro stations, county, township and village boundaries | National Land Surveying and Mapping Center |

All are used under the [Open Government Data License, Taiwan, version 1.0](https://data.gov.tw/license), which requires attribution. The page and every export carry it; the full list and checksums are in `provenance.json`, and the audit notes in [docs/DATA_AUDIT.md](docs/DATA_AUDIT.md) (Chinese).
The code is [MIT](LICENSE).

## Limits

- Only crashes with casualties (police classes A1 and A2), none with property damage only. Deaths are those at the scene or within 24 hours.
- The centre of a school is a representative point of the campus, not the gate. Distance is a straight line.
- Coordinates are as recorded by the police and wrong ones are not fixed. The source states no geodetic datum; WGS84 is assumed.
- No street basemap yet, only administrative boundaries. No bus stop data.
- Tested in Chrome on one desktop computer. **Not tested**: real phones, Safari, Firefox, screen readers.
- Not deployed to any host.

## Accessibility and security

- Chinese and English, no sideways scrolling at 320 px, usable with a keyboard only. Counts, casualties, filtered results, monthly numbers and clusters can all be read as text without the map.
- Automated axe checks (WCAG 2.2 AA) report no violations. High-contrast mode was checked with Chrome's emulation.
- A strict CSP (no inline script or style, no third-party origin), COOP, COEP, CORP, and Trusted Types **enforced** (`require-trusted-types-for 'script'`).

## Documentation (Chinese)

| File | Content |
|---|---|
| [docs/ANALYSIS.md](docs/ANALYSIS.md) | Method, cross-checks, measurements, tests, CI, WebMCP assessment |
| [docs/DEPLOY.md](docs/DEPLOY.md) | Static hosting, provider limits, data on another domain |
| [docs/DATA_AUDIT.md](docs/DATA_AUDIT.md) | Data audit, licenses, cleaning record |

Planned work is tracked in [GitHub Issues](https://github.com/kbs0830/tw-geo-lens/issues).
