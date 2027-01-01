// 用真瀏覽器跑 500 m 查詢並記錄下載量與時間。
//   node bench/run.mjs <playwright 套件資料夾> <data/out> <query.wasm> [下行 Mbps]
// 給了 Mbps 就只跑一輪：每個請求延遲 50 ms＋用 DevTools 限下行頻寬，抽 100 所學校。
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "./server.mjs";

const [playwrightDir, out, wasm, mbps] = process.argv.slice(2);
const { chromium } = createRequire(import.meta.url)(resolve(playwrightDir));
const centers = JSON.parse(readFileSync(join(out, "centers.json"), "utf8"));
const SIZES = [16384, 4096, 1024];
const files = new Map([
  ["/", fileURLToPath(new URL("index.html", import.meta.url))],
  ["/query.wasm", resolve(wasm)],
  ...SIZES.map((s) => [`/${s}.parquet`, resolve(out, `accidents-${s}.parquet`)]),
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
const runs = [];
let clientRequests = 0;
let clientBytes = 0;
const before = { ...server.stats };
for (const delay of mbps ? [50] : [0, 50]) {
  server.setDelay(delay);
  // 有延遲的輪次只抽部分學校。
  const groups = delay ? { school: centers.school.slice(0, mbps ? 100 : 200) } : centers;
  for (const size of SIZES) {
    for (const [source, list] of Object.entries(groups)) {
      for (const cold of [true, false]) {
        // 暖快取那輪先抓一次 footer，這次不列入量測與對帳。
        if (!cold) await page.evaluate(([u]) => window.query(u, 121, 23.5, 500, false), [`/${size}.parquet`]);
        const results = [];
        for (const [lon, lat] of list) {
          results.push(await page.evaluate((a) => window.query(...a), [`/${size}.parquet`, lon, lat, 500, cold]));
        }
        for (const r of results) {
          clientRequests += r.requests;
          clientBytes += r.bytes;
        }
        runs.push({ delay, size, source, cold, results });
        console.log(`delay=${delay} size=${size} ${source} ${cold ? "cold" : "warm"} ${results.length} done`);
      }
    }
  }
}
const meta = {
  browser: `Chromium ${browser.version()} (headless)`,
  wasmBytes: statSync(wasm).size,
  fileBytes: Object.fromEntries(SIZES.map((s) => [s, statSync(join(out, `accidents-${s}.parquet`)).size])),
  clientRequests,
  clientBytes,
  serverRequests: server.stats.requests - before.requests,
  serverBytes: server.stats.bytes - before.bytes,
};
writeFileSync(join(out, mbps ? `bench-${mbps}mbps.json` : "bench.json"), JSON.stringify({ meta, runs }));
console.log(meta);
await browser.close();
server.close();
