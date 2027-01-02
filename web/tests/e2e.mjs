// 真 Chrome 跑主要流程。先備好 web/dist（web/build.mjs）與資料產物（見 data.mjs）。
//   node web/tests/e2e.mjs <playwright 套件資料夾> [截圖資料夾]
// 沒有 WebGPU 的機器（CI）設 GEO_ALLOW_NO_WEBGPU=1：顯示卡失效的兩項會列為略過，否則算失敗。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { siteHeaders } from "../headers.mjs";
import { preview } from "../serve.mjs";
import { en } from "../src/english.ts";
import { zh } from "../src/strings.ts";
import { dist, places, realOnly, skip, summary } from "./data.mjs";

const [playwrightDir, shots] = process.argv.slice(2);
const { chromium } = createRequire(import.meta.url)(resolve(playwrightDir));
const server = await preview(dist);
const browser = await chromium.launch({ channel: "chrome" });
const settled = (page) => page.waitForFunction(() => !document.querySelector("#result").hasAttribute("aria-busy"));
const number = async (page, selector) => Number((await page.locator(selector).innerText()).replaceAll(/\D/g, ""));
const shot = (page, name) => shots && page.screenshot({ path: join(shots, `${name}.png`) });

async function open(width, height, { path = "/", route, init, allowed = [] } = {}) {
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: width < 800 });
  if (init) await page.addInitScript(init);
  const problems = [];
  page.on("console", (m) => ["error", "warning"].includes(m.type()) && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(String(e)));
  page.on("request", (r) => !r.url().startsWith(server.url) && !/^(blob|data):/.test(r.url()) && problems.push(`外部請求 ${r.url()}`));
  if (route) await page.route(...route);
  await page.goto(server.url + path);
  return {
    page,
    done: async () => {
      // 沒有顯示卡時 Chrome 自己會印這句提醒（頁面改用 Canvas 2D）。
      const noise = !webgpu && process.env.GEO_ALLOW_NO_WEBGPU === "1" ? [...allowed, "No available adapters"] : allowed;
      assert.deepEqual(problems.filter((p) => !noise.some((a) => p.includes(a))), []);
      await page.close();
    },
  };
}
async function download(page, button) {
  const [file] = await Promise.all([page.waitForEvent("download"), page.locator(button).click()]);
  return { name: file.suggestedFilename(), data: readFileSync(await file.path()) };
}
const webgpu = await (async () => {
  const page = await browser.newPage();
  await page.goto(server.url);
  const found = await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter()));
  await page.close();
  return found;
})();
const steps = [];
const step = async (name, run) => {
  const started = performance.now();
  await run();
  steps.push(name);
  console.log(`通過  ${name}（${Math.round(performance.now() - started)} ms）`);
};

for (const [language, t, path, width, height] of [["zh", zh, "/", 390, 844], ["zh", zh, "/", 1440, 900], ["en", en, "/en/", 390, 844], ["en", en, "/en/", 1440, 900]]) {
  await step(`${language} ${width}px 主要流程`, async () => {
    const { page, done } = await open(width, height, { path });
    await settled(page);
    // 第一屏就有答案。
    const answer = await page.locator("#answer strong").boundingBox();
    assert.ok(answer.y + answer.height < height);
    await page.waitForTimeout(500);
    await shot(page, `${language}-${width}-1-首屏`);

    // 鍵盤搜尋。
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement.className), "skip");
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement.id), "language");
    await page.keyboard.press("Tab");
    await page.keyboard.type(places.school[0]);
    await page.waitForSelector("#options li");
    await shot(page, `${language}-${width}-2-搜尋`);
    await page.keyboard.press("Enter");
    await page.waitForFunction((v) => document.querySelector("#name").textContent === v, places.school[1]);
    await settled(page);
    const all = await number(page, "#answer strong");

    // 篩選：看得到變化，件數和匯出檔、清單一致。
    const commute = page.locator("[data-facet=slots] button").first();
    const expected = await number(page, "[data-facet=slots] button:first-of-type span:nth-of-type(2)");
    await commute.click();
    assert.equal(await commute.getAttribute("aria-pressed"), "true");
    assert.ok(await page.locator("#bar").isVisible());
    await page.locator("[data-facet=parties] button").nth(3).click();
    await page.locator("[data-facet=parties] button").nth(0).click();
    await shot(page, `${language}-${width}-3-篩選`);
    const count = await number(page, "#export-count");
    assert.ok(count > 0 && count <= expected && expected < all);
    const csv = await download(page, "#csv");
    const text = csv.data.toString("utf8");
    assert.ok(csv.name.endsWith(".csv") && text.startsWith("\uFEFF# "));
    const body = text.trimEnd().split("\r\n").filter((l) => !/^\uFEFF?#/.test(l)).slice(1);
    assert.equal(body.length, count);
    assert.ok(body.every((l) => l.split(",")[1].startsWith("07:") && (l.includes(t.parties[0]) || l.includes(t.parties[3]))));
    assert.ok(text.includes(t.caution) && text.includes(t.license("政府資料開放授權條款－第1版", "OGDL-Taiwan-1.0")));
    realOnly("匯出檔寫出警政署 107–114 年的顯名", () => assert.ok(text.includes("107–114年")));
    const geo = JSON.parse((await download(page, "#geojson")).data.toString("utf8"));
    assert.deepEqual([geo.features.length, geo.metadata.count], [count, count]);
    const card = (await download(page, "#card")).data;
    assert.deepEqual([card.readUInt32BE(16), card.readUInt32BE(20)], [1080, 1350]);
    if (shots) await (await import("node:fs/promises")).writeFile(join(shots, `${language}-${width}-4-圖卡.png`), card);

    // 網址可以分享：重開後學校與篩選都在。
    const url = page.url();
    await page.goto("about:blank");
    await page.goto(url);
    await settled(page);
    assert.equal(await number(page, "#export-count"), count);
    await page.locator("#clear").click();
    assert.equal(await number(page, "#export-count"), all);
    assert.ok(await page.locator("#bar").isHidden());

    // 集中位置可以點到地圖上。
    await page.locator("#cells button").first().click();
    await page.waitForTimeout(600);
    await shot(page, `${language}-${width}-5-集中位置`);

    // 全台點位與地圖鍵盤操作。
    await page.locator("#taiwan").click();
    await page.waitForFunction(() => document.querySelector("#drawn").textContent);
    console.log(`      ${await page.locator("#drawn").innerText()}`);
    await page.locator("#map").focus();
    await page.keyboard.press("+");
    await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(600);
    await shot(page, `${language}-${width}-6-全台`);

    for (const w of [width, 320]) {
      await page.setViewportSize({ width: w, height });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${w}px 有水平捲動`);
    }
    const small = await page.evaluate(() =>
      [...document.querySelectorAll("button, input, summary")].filter((e) => e.checkVisibility() && e.getBoundingClientRect().height < 44).map((e) => e.textContent || e.id));
    assert.deepEqual(small, [], "點擊範圍小於 44px");
    // 看得到的文字：英文頁除了校名、地名、來源與舉例以外沒有漢字。
    if (language === "en") {
      const text = await page.locator("body").innerText();
      const han = text.split("\n").filter((l) => /\p{Script=Han}/u.test(l) && !l.includes(places.school[1]) && !/^中文$|TW Geo Lens/.test(l));
      assert.deepEqual(han, []);
    }
    await done();
  });
}

await step("標頭和 web/_headers 一致，沒有要求定位", async () => {
  for (const path of ["/", "/en/", "/app.js", "/query.wasm", "/llms.txt", "/data/provenance.json"]) {
    const res = await fetch(server.url + path);
    assert.equal(res.status, 200);
    for (const [name, value] of Object.entries(siteHeaders())) assert.equal(res.headers.get(name), value, `${path} ${name}`);
  }
  assert.equal((await fetch(`${server.url}/_headers`)).status, 404);
  // 界線檔比頁面要的前 16 KiB 小時，也要馬上拿得到整份。
  const head = await fetch(`${server.url}/data/taiwan-admin.pmtiles`, { headers: { range: "bytes=0-999999999" }, signal: AbortSignal.timeout(3000) });
  const size = (await head.arrayBuffer()).byteLength;
  assert.deepEqual([head.status, head.headers.get("content-range")], [206, `bytes 0-${size - 1}/${size}`]);
  const sources = await Promise.all(["app.js", "map.js"].map(async (f) => (await fetch(`${server.url}/${f}`)).text()));
  assert.ok(sources.every((code) => !/geolocation/.test(code)));
});

// 不看地圖、不用滑鼠：搜尋、件數、死傷、篩選、每月、集中位置都要讀得到文字。
for (const [language, t, path] of [["zh", zh, "/"], ["en", en, "/en/"]]) {
  await step(`${language} 只用鍵盤讀到完整結果`, async () => {
    const { page, done } = await open(1440, 900, { path });
    await settled(page);
    await page.locator("#school").focus();
    await page.keyboard.type(places.school[0]);
    await page.keyboard.press("Enter");
    await page.waitForFunction((v) => document.querySelector("#name").textContent === v, places.school[1]);
    await settled(page);
    const all = await number(page, "#answer strong");
    assert.equal(await page.locator("#figures dd").count(), 4);
    // 用 Tab 走到「行人」，空白鍵切換。
    const walker = page.locator("[data-facet=parties] button").first();
    for (let i = 0; i < 40 && !(await walker.evaluate((e) => e === document.activeElement)); i += 1) await page.keyboard.press("Tab");
    await page.keyboard.press("Space");
    assert.equal(await walker.getAttribute("aria-pressed"), "true");
    const count = await number(page, "#export-count");
    assert.ok(count > 0 && count < all);
    // 篩選後的件數與死傷，和匯出檔逐列加總一致。
    const rows = (await download(page, "#csv")).data.toString("utf8").trimEnd().split("\r\n").filter((l) => !/^\uFEFF?#/.test(l)).slice(1).map((l) => l.split(","));
    const total = (k) => rows.reduce((sum, row) => sum + Number(row[k]), 0);
    assert.equal(rows.length, count);
    assert.equal(await page.locator("#bar-text").innerText(), `${t.filtered(count, all)}${t.gap}${t.casualties(total(3), total(4))}`);
    await page.locator("summary").first().focus();
    await page.keyboard.press("Enter");
    const monthly = (await page.locator("#table tbody td").allInnerTexts()).reduce((sum, v) => sum + Number(v.replaceAll(",", "")), 0);
    assert.equal(monthly, count);
    // 集中位置是文字清單；少於門檻時要說原因。
    const cells = await page.locator("#cells li").allInnerTexts();
    if (cells.length) assert.ok(cells.every((line) => /\d/.test(line)));
    else assert.ok((await page.locator("#cells-empty").innerText()).length > 0);
    await done();
  });
}

await step("切換語言：圓心與篩選都留著", async () => {
  const { page, done } = await open(1440, 900);
  await settled(page);
  await page.locator("#school").fill(places.station[0]);
  await page.keyboard.press("Enter");
  await page.waitForFunction((v) => document.querySelector("#name").textContent.includes(v), places.station[1]);
  await page.locator("[data-facet=parties] button").first().click();
  const before = [await page.locator("#name").innerText(), await number(page, "#export-count")];
  assert.ok((await page.locator("#answer").innerText()).startsWith("車站位置"));
  await page.locator("#language").click();
  await page.waitForURL("**/en/**");
  await settled(page);
  assert.deepEqual([await page.locator("#name").innerText(), await number(page, "#export-count")], before);
  assert.ok((await page.locator("#bar").innerText()).includes("after filtering"));
  const csv = (await download(page, "#csv")).data.toString("utf8");
  realOnly("匯出檔帶車站圖資的顯名", () => assert.ok(csv.includes("高鐵車站"), "匯出檔要帶車站來源"));
  await done();
});

for (const width of [390, 1440]) {
  await step(`${width}px 自選位置：點地圖、輸入座標、上一頁`, async () => {
    const { page, done } = await open(width, 900);
    await settled(page);
    const school = await page.locator("#name").innerText();
    // 每次重算位置：點別的按鈕時頁面可能捲動過。
    const spot = async () => {
      await page.locator("#map").scrollIntoViewIfNeeded();
      const box = await page.locator("#map").boundingBox();
      return [box.x + box.width * 0.7, box.y + box.height * 0.35];
    };
    let at = await spot();
    // 拖曳不算點一下。
    await page.mouse.move(...at);
    await page.mouse.down();
    await page.mouse.move(at[0] - 40, at[1] + 10, { steps: 4 });
    await page.mouse.up();
    await page.waitForTimeout(200);
    assert.equal(await page.locator("#name").innerText(), school);
    await page.locator("#home").click();
    at = await spot();
    if (width < 800) await page.touchscreen.tap(...at);
    else await page.mouse.click(...at);
    await page.waitForFunction((name) => document.querySelector("#name").textContent !== name, school);
    await settled(page);
    const name = await page.locator("#name").innerText();
    assert.match(name, /^自選位置 \d\d\.\d{4}°N \d{3}\.\d{4}°E$/);
    assert.match(page.url(), /#point=\d{3}\.\d{4},\d\d\.\d{4}$/);
    const count = await number(page, "#answer strong");
    await page.waitForTimeout(400);
    await shot(page, `${width}-9-自選位置`);
    const csv = (await download(page, "#csv"));
    assert.ok(csv.name.startsWith("自選位置") && csv.data.toString("utf8").includes("取整到小數 4 位") && !csv.data.toString("utf8").includes("各級學校範圍圖"));

    // 上一頁回到學校；再輸入同一個座標，結果相同。
    await page.goBack();
    await page.waitForFunction((v) => document.querySelector("#name").textContent === v, school);
    const [lat, lon] = name.match(/\d+\.\d+/g);
    await page.locator("#school").fill(`${lat}, ${lon}`);
    assert.equal(await page.locator("#options li").count(), 1);
    await shot(page, `${width}-9-輸入座標`);
    await page.keyboard.press("Enter");
    await page.waitForFunction((v) => document.querySelector("#name").textContent === v, name);
    await settled(page);
    assert.equal(await number(page, "#answer strong"), count);

    // 不在台灣的座標要說明，不會送出。
    await page.locator("#school").fill("35.68, 139.76");
    assert.ok((await page.locator("#search-status").innerText()).includes("不在台灣範圍"));
    await page.keyboard.press("Enter");
    assert.equal(await page.locator("#name").innerText(), name);
    await page.locator("#school").fill("");

    // 只用鍵盤：方向鍵移動，Enter 查畫面中央。
    await page.locator("#map").focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(200);
    await shot(page, `${width}-9-鍵盤準星`);
    await page.keyboard.press("Enter");
    await page.waitForFunction((v) => document.querySelector("#name").textContent !== v, name);
    await settled(page);
    // 網址亂改：不在台灣就回到預設學校，不會壞掉。
    await page.goto(`${server.url}/#point=139.76,35.68`);
    await page.waitForFunction((v) => document.querySelector("#name").textContent === v, school);
    await done();
  });
}

await step("海上的位置：沒有資料，說明原因", async () => {
  const { page, done } = await open(390, 844, { path: "/#point=118.1234,21.4321" });
  await settled(page);
  assert.equal(await page.locator("#answer strong").innerText(), "沒有");
  assert.ok((await page.locator("#few").innerText()).includes("海上"));
  await done();
});

const painted = (page) => page.evaluate(() => {
  const canvas = document.querySelectorAll("#map canvas")[1]; // 中間那層是全台點位
  return canvas.getContext("2d")?.getImageData(0, 0, canvas.width, canvas.height).data.some((v, i) => i % 4 === 3 && v > 0) ?? null;
});
// 兩種失效：裝置被收掉、整個顯示卡行程當掉（會影響同一個瀏覽器的其他頁，所以另開一個）。
const gpuStep = async (name, run) => {
  if (!webgpu && process.env.GEO_ALLOW_NO_WEBGPU === "1") return skip(name, "這台沒有 WebGPU");
  await step(name, run);
};
await gpuStep("顯示卡裝置中途失效：自動換成 Canvas 2D，接著可以操作", async () => {
  const { page, done } = await open(1440, 900, {
    allowed: ["getImageData"], // 測試自己讀畫布造成的提醒
    init: () => {
      if (!globalThis.GPUAdapter) return;
      const request = GPUAdapter.prototype.requestDevice;
      GPUAdapter.prototype.requestDevice = async function (...list) {
        return (globalThis.device = await request.apply(this, list));
      };
    },
  });
  await settled(page);
  await page.locator("#taiwan").click();
  await page.waitForFunction(() => document.querySelector("#drawn").textContent);
  if (!(await page.evaluate(() => Boolean(globalThis.device)))) throw new Error("這台電腦沒有 WebGPU，測不到失效");
  assert.ok((await page.locator("#drawn").innerText()).includes("WebGPU"));
  await page.evaluate(() => globalThis.device.destroy());
  await page.waitForFunction(() => document.querySelector("#drawn").textContent.includes("Canvas 2D"));
  await page.waitForTimeout(300);
  assert.equal(await page.locator("#map canvas").count(), 3);
  assert.equal(await painted(page), true);
  await page.locator("#zoom-in").click();
  await page.waitForTimeout(300);
  assert.equal(await painted(page), true);
  await shot(page, "1440-7-失效後");
  await done();
});
await gpuStep("顯示卡行程當掉：自動換成 Canvas 2D", async () => {
  const other = await chromium.launch({ channel: "chrome" });
  const page = await other.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(server.url);
  await settled(page);
  await page.locator("#taiwan").click();
  await page.waitForFunction(() => document.querySelector("#drawn").textContent.includes("WebGPU"));
  await (await other.newBrowserCDPSession()).send("Browser.crashGpuProcess");
  await page.waitForFunction(() => document.querySelector("#drawn").textContent.includes("Canvas 2D"));
  await page.waitForTimeout(500);
  assert.equal(await painted(page), true);
  await other.close();
});

await step("沒有 WebGPU 時用 Canvas 2D", async () => {
  const { page, done } = await open(1440, 900, { path: "/?renderer=canvas2d" });
  await settled(page);
  await page.locator("#taiwan").click();
  await page.waitForFunction(() => document.querySelector("#drawn").textContent.includes("Canvas 2D"));
  await page.waitForTimeout(600);
  await shot(page, "1440-7-全台-canvas2d");
  await done();
});

for (const [name, reply, allowed] of [
  ["索引檔 404", { status: 404 }, ["404"]],
  ["索引檔看不懂", { status: 200, body: Buffer.from("1f8b08000000000000030300000000000000000000", "hex").subarray(0, 20) }, []],
]) {
  await step(`${name}：改讀 footer，結果相同`, async () => {
    const counts = [];
    for (const route of [undefined, ["**/*.idx", (r) => r.fulfill(reply)]]) {
      const { page, done } = await open(1440, 900, { route, allowed });
      await settled(page);
      counts.push(await page.locator(".answer, .facets").allInnerTexts());
      await done();
    }
    assert.deepEqual(counts[0], counts[1]);
  });
}

await step("資料抓不到：說明原因，重試後恢復", async () => {
  let broken = true;
  const { page, done } = await open(390, 844, { route: ["**/*.parquet", (r) => (broken ? r.abort() : r.continue())], allowed: ["ERR_FAILED", "Failed to fetch"] });
  await page.locator("#problem").waitFor();
  assert.ok(await page.locator("#csv").isHidden());
  broken = false;
  await page.locator("#retry").click();
  await settled(page);
  const count = await number(page, "#answer strong");
  assert.ok(count > 0);
  // 查過一次以後才斷線：不能留著上一所的數字。
  broken = true;
  await page.locator("#school").fill(places.school[0]);
  await page.keyboard.press("Enter");
  await page.locator("#problem").waitFor();
  assert.ok((await page.locator("#name").innerText()).includes(places.school[1]) && (await page.locator("#answer").isHidden()) && (await page.locator("#csv").isHidden()));
  await shot(page, "390-8-載入失敗");
  broken = false;
  await page.locator("#retry").click();
  await page.locator("#csv").waitFor();
  assert.notEqual(await number(page, "#answer strong"), count);
  await done();
});

await step("快速連選兩所學校：畫面停在後選的那所", async () => {
  const { page, done } = await open(1440, 900);
  await settled(page);
  for (const name of [places.school[0], places.second[0]]) {
    await page.locator("#school").fill(name);
    await page.keyboard.press("Enter");
  }
  await page.waitForFunction((v) => document.querySelector("#name").textContent.includes(v), places.second[1]);
  const count = await page.locator("#answer strong").innerText();
  await page.reload();
  await settled(page);
  assert.equal(await page.locator("#answer strong").innerText(), count);
  await done();
});

await step("樣本少或沒有事故：說清楚，不排集中位置", async () => {
  const { page, done } = await open(390, 844);
  await settled(page);
  for (const [query, answer, few] of [[places.few, "3", true], [places.none, "沒有", false]]) {
    await page.locator("#school").fill(query);
    await page.keyboard.press("Enter");
    await page.waitForFunction((v) => document.querySelector("#answer strong").textContent === v, answer);
    assert.equal(await page.locator("#few").isVisible(), few);
    assert.equal(await page.locator("#cells li").count(), 0);
    assert.ok((await page.locator("#cells-empty").innerText()).includes("少於 30 件"));
    assert.equal(await page.locator("#csv").isDisabled(), !few);
    await shot(page, `390-8-${answer}`);
  }
  await done();
});

summary();
console.log(`全部通過：${steps.length} 項，Chrome ${browser.version()}`);
await browser.close();
server.close();
