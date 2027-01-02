// 資料和頁面不同來源時需要哪些標頭：兩個不同 port 的本機伺服器、真 Chrome，逐一拿掉一項看結果。
//   node web/tests/cross-origin.mjs <playwright 套件資料夾> <tw_geo_query.wasm>
// docs/DEPLOY.md 的說明以這裡的結果為準；結果和下面寫的不同就失敗。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { serve } from "../../bench/server.mjs";
import { siteHeaders } from "../headers.mjs";
import { dist } from "./data.mjs";

const [playwrightDir, wasm] = process.argv.slice(2);
const { chromium } = createRequire(import.meta.url)(resolve(playwrightDir));
const browser = await chromium.launch({ channel: "chrome" });
const temp = mkdtempSync(join(tmpdir(), "geo-cors-"));
const built = (name, args = []) => {
  const out = join(temp, name);
  execFileSync(process.execPath, [fileURLToPath(new URL("../build.mjs", import.meta.url)), resolve(wasm), out, ...args], { stdio: ["ignore", "ignore", "pipe"] });
  return out;
};
const pageFiles = (out) => new Map([
  ...readdirSync(out).filter((f) => f !== "en" && f !== "_headers").map((f) => [`/${f}`, join(out, f)]),
  ["/", join(out, "index.html")],
]);
const dataFiles = new Map(readdirSync(dist).map((f) => [`/data/${f}`, join(dist, f)]));

/** 開頁面查預設學校，回傳件數；沒查成回傳 null。 */
async function answer(url) {
  const page = await browser.newPage();
  await page.goto(url);
  await page.waitForFunction(() => !document.querySelector("#result").hasAttribute("aria-busy"));
  const found = (await page.locator("#problem").isVisible()) ? null : await page.locator("#answer strong").innerText();
  await page.close();
  return found;
}

// 對照組：同一個來源。
const same = await serve(new Map([...pageFiles(built("same")), ...dataFiles]), { headers: siteHeaders() });
const expected = await answer(same.url);
assert.ok(expected, "同來源就查不成");
same.close();

// 讀不懂的索引檔，讓頁面改讀 footer（第一個請求是 bytes=-8）。
// 不用 Playwright 攔請求：攔截開著時它會自己回 preflight，量到的就不是伺服器的行為。
const broken = join(temp, "broken.idx");
writeFileSync(broken, gzipSync(Buffer.alloc(0)));

async function run({ drop = [], corp = "cross-origin", preflight = true, pageHeaders = "built", breakIndex = false }) {
  // 資料伺服器先開：打包時要知道它的網址；CORS 要知道頁面的網址，所以回應標頭是之後才填。
  const cors = {};
  const allow = {};
  const files = new Map(dataFiles);
  if (breakIndex) for (const path of files.keys()) if (path.endsWith(".idx")) files.set(path, broken);
  const data = await serve(files, { headers: cors, preflight: preflight ? allow : null });
  const out = built("cross", [`--data=${data.url}/data/`]);
  const headers = pageHeaders === "built" ? siteHeaders(join(out, "_headers")) : siteHeaders();
  const site = await serve(pageFiles(out), { headers });
  const all = { "access-control-allow-origin": site.url, "access-control-expose-headers": "content-range", ...(corp && { "cross-origin-resource-policy": corp }) };
  for (const [name, value] of Object.entries(all)) if (!drop.includes(name)) cors[name] = value;
  Object.assign(allow, { "access-control-allow-origin": site.url, "access-control-allow-methods": "GET", "access-control-allow-headers": "range" });
  const found = await answer(site.url);
  const { preflights } = data.stats;
  data.close();
  site.close();
  assert.ok(found === null || found === expected, `件數和同來源不同：${found}／${expected}`);
  return { ok: found !== null, preflights };
}

const cases = [
  ["ACAO＋Expose Content-Range＋OPTIONS＋CORP cross-origin", {}, true],
  ["資料端不送 CORP", { corp: null }, true],
  ["資料端送 CORP same-origin", { corp: "same-origin" }, true],
  ["少了 Access-Control-Allow-Origin", { drop: ["access-control-allow-origin"] }, false],
  ["少了 Access-Control-Expose-Headers: content-range", { drop: ["access-control-expose-headers"] }, false],
  ["OPTIONS 回 405（索引檔正常）", { preflight: false }, true],
  ["OPTIONS 回 405，索引檔 404、改讀 footer", { preflight: false, breakIndex: true }, false],
  ["OPTIONS 正常，索引檔 404、改讀 footer", { breakIndex: true }, true],
  ["頁面回應標頭的 connect-src 沒加資料來源", { pageHeaders: "source" }, false],
];
for (const [name, options, works] of cases) {
  const result = await run(options);
  console.log(`${result.ok ? "查得到" : "查不到"}  OPTIONS ${result.preflights} 次  ${name}`);
  assert.equal(result.ok, works, name);
}
console.log(`全部符合：${cases.length} 種，Chrome ${browser.version()}`);
await browser.close();
rmSync(temp, { recursive: true, force: true });
