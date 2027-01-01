// 用真瀏覽器跑 500 m 查詢並記錄下載量與時間（索引版）。
//   node bench/run.mjs <playwright 套件資料夾> <data/out> <query.wasm> [下行 Mbps]
// 不給 Mbps：延遲 0（全部圓心，量位元組）與每請求 50 ms（200 所學校）。
// 給了 Mbps：每請求 50 ms＋DevTools 限下行頻寬（100 所學校）。
// 只走 footer 的舊做法數字見 docs/DATA_AUDIT.md 的對照表（c5ad49f 版的工具量的）。
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { serve } from "./server.mjs";

const [playwrightDir, out, wasm, mbps] = process.argv.slice(2);
const { chromium } = createRequire(import.meta.url)(resolve(playwrightDir));
const centers = JSON.parse(readFileSync(join(out, "centers.json"), "utf8"));
const SIZES = [16384, 4096, 1024];
const files = new Map([
  ["/", fileURLToPath(new URL("index.html", import.meta.url))],
  ["/query.wasm", resolve(wasm)],
  ...SIZES.flatMap((s) => [
    [`/${s}.parquet`, resolve(out, `accidents-${s}.parquet`)],
    [`/${s}.idx`, resolve(out, `accidents-${s}.idx`)],
  ]),
]);
files.set("/index.html", files.get("/"));
const server = await serve(files);
const browser = await chromium.launch();
const page = await browser.newPage();
page.on("pageerror", (e) => console.error(String(e)));
await page.goto(`${server.url}/index.html`);
await page.waitForFunction(() => window.ready);
if (mbps) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 0,
    downloadThroughput: (Number(mbps) * 1e6) / 8,
    uploadThroughput: -1,
  });
}
const call = (name, args) => page.evaluate(([n, a]) => window[n](...a), [name, args]);

// 索引不符時要退回 footer 且結果相同：拿別的分組的索引來查。
const [lon0, lat0] = centers.school[0];
const right = await call("query", ["/4096.parquet", lon0, lat0, 500, true, "/4096.idx"]);
const stale = await call("query", ["/4096.parquet", lon0, lat0, 500, true, "/16384.idx"]);
if (right.fallback || !stale.fallback || stale.hits !== right.hits || stale.checksum !== right.checksum) {
  throw new Error(`fallback check failed ${JSON.stringify({ right, stale })}`);
}
console.log("fallback check passed");

const runs = [];
for (const delay of mbps ? [50] : [0, 50]) {
  server.setDelay(delay);
  const groups = delay ? { school: centers.school.slice(0, mbps ? 100 : 200) } : centers;
  const modes = delay ? ["first", "cached", "visit"] : ["first"];
  for (const size of SIZES) {
    const url = `/${size}.parquet`;
    const idx = `/${size}.idx`;
    for (const [source, list] of Object.entries(groups)) {
      for (const mode of modes) {
        const results = [];
        for (const [lon, lat] of list) {
          results.push(
            mode === "visit"
              ? await call("visit", [url, lon, lat, 500, idx])
              : await call("query", [url, lon, lat, 500, mode === "first", idx]),
          );
        }
        runs.push({ delay, size, source, mode, results });
        console.log(`delay=${delay} size=${size} ${source} ${mode} ${results.length} done`);
      }
    }
  }
}
const meta = {
  browser: `Chromium ${browser.version()} (headless)`,
  mbps: mbps ?? null,
  wasmBytes: statSync(wasm).size,
  wasmGzipBytes: gzipSync(readFileSync(wasm), { level: 9 }).length,
  fileBytes: Object.fromEntries(SIZES.map((s) => [s, statSync(join(out, `accidents-${s}.parquet`)).size])),
  indexBytes: Object.fromEntries(SIZES.map((s) => [s, statSync(join(out, `accidents-${s}.idx`)).size])),
};
writeFileSync(join(out, mbps ? `bench-index-${mbps}mbps.json` : "bench-index.json"), JSON.stringify({ meta, runs }));
console.log(meta);
await browser.close();
server.close();
