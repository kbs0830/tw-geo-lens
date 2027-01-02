// 真 Chrome 跑主要流程。先備好 web/dist（web/build.mjs）與資料產物。
//   node web/tests/e2e.mjs <playwright 套件資料夾> [截圖資料夾]
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { preview } from "../serve.mjs";

const [playwrightDir, shots] = process.argv.slice(2);
const { chromium } = createRequire(import.meta.url)(resolve(playwrightDir));
const server = await preview();
const browser = await chromium.launch({ channel: "chrome" });
const settled = (page) => page.waitForFunction(() => !document.querySelector("#result").hasAttribute("aria-busy"));
const number = async (page, selector) => Number((await page.locator(selector).innerText()).replaceAll(/\D/g, ""));
const shot = (page, name) => shots && page.screenshot({ path: join(shots, `${name}.png`) });

async function open(width, height, { path = "/", route, allowed = [] } = {}) {
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: width < 800 });
  const problems = [];
  page.on("console", (m) => ["error", "warning"].includes(m.type()) && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(String(e)));
  page.on("request", (r) => !r.url().startsWith(server.url) && !/^(blob|data):/.test(r.url()) && problems.push(`外部請求 ${r.url()}`));
  if (route) await page.route(...route);
  await page.goto(server.url + path);
  return {
    page,
    done: async () => {
      assert.deepEqual(problems.filter((p) => !allowed.some((a) => p.includes(a))), []);
      await page.close();
    },
  };
}
async function download(page, button) {
  const [file] = await Promise.all([page.waitForEvent("download"), page.locator(button).click()]);
  return { name: file.suggestedFilename(), data: readFileSync(await file.path()) };
}
const steps = [];
const step = async (name, run) => {
  const started = performance.now();
  await run();
  steps.push(name);
  console.log(`通過  ${name}（${Math.round(performance.now() - started)} ms）`);
};

for (const [width, height] of [[390, 844], [1440, 900]]) {
  await step(`${width}px 主要流程`, async () => {
    const { page, done } = await open(width, height);
    await settled(page);
    // 第一屏就有答案。
    const answer = await page.locator("#answer strong").boundingBox();
    assert.ok(answer.y + answer.height < height);
    await page.waitForTimeout(500);
    await shot(page, `${width}-1-首屏`);

    // 鍵盤搜尋。
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement.className), "skip");
    await page.keyboard.press("Tab");
    await page.keyboard.type("愛國國小 三民");
    await page.waitForSelector("#options li");
    await shot(page, `${width}-2-搜尋`);
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.querySelector("#name").textContent === "高雄市三民區愛國國民小學");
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
    await shot(page, `${width}-3-篩選`);
    const count = await number(page, "#export-count");
    assert.ok(count > 0 && count <= expected && expected < all);
    const csv = await download(page, "#csv");
    const text = csv.data.toString("utf8");
    assert.ok(csv.name.endsWith(".csv") && text.startsWith("\uFEFF# "));
    const body = text.trimEnd().split("\r\n").filter((l) => !/^\uFEFF?#/.test(l)).slice(1);
    assert.equal(body.length, count);
    assert.ok(body.every((l) => l.split(",")[1].startsWith("07:") && /行人|機車/.test(l)));
    assert.ok(text.includes("件數多不等於比較危險") && text.includes("政府資料開放授權條款") && text.includes("107–114年"));
    const geo = JSON.parse((await download(page, "#geojson")).data.toString("utf8"));
    assert.deepEqual([geo.features.length, geo.metadata.count], [count, count]);
    const card = (await download(page, "#card")).data;
    assert.deepEqual([card.readUInt32BE(16), card.readUInt32BE(20)], [1080, 1350]);
    if (shots) await (await import("node:fs/promises")).writeFile(join(shots, `${width}-4-圖卡.png`), card);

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
    await shot(page, `${width}-5-集中位置`);

    // 全台點位與地圖鍵盤操作。
    await page.locator("#taiwan").click();
    await page.waitForFunction(() => document.querySelector("#drawn").textContent);
    console.log(`      ${await page.locator("#drawn").innerText()}`);
    await page.locator("#map").focus();
    await page.keyboard.press("+");
    await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(600);
    await shot(page, `${width}-6-全台`);

    for (const w of [width, 320]) {
      await page.setViewportSize({ width: w, height });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${w}px 有水平捲動`);
    }
    const small = await page.evaluate(() =>
      [...document.querySelectorAll("button, input, summary")].filter((e) => e.checkVisibility() && e.getBoundingClientRect().height < 44).map((e) => e.textContent || e.id));
    assert.deepEqual(small, [], "點擊範圍小於 44px");
    await done();
  });
}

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
  broken = false;
  await page.locator("#retry").click();
  await settled(page);
  assert.ok((await number(page, "#answer strong")) > 0);
  await done();
});

await step("快速連選兩所學校：畫面停在後選的那所", async () => {
  const { page, done } = await open(1440, 900);
  await settled(page);
  for (const name of ["愛國國小 三民", "獅湖國小"]) {
    await page.locator("#school").fill(name);
    await page.keyboard.press("Enter");
  }
  await page.waitForFunction(() => document.querySelector("#name").textContent.includes("獅湖"));
  const count = await page.locator("#answer strong").innerText();
  await page.reload();
  await settled(page);
  assert.equal(await page.locator("#answer strong").innerText(), count);
  await done();
});

await step("樣本少或沒有事故：說清楚，不排集中位置", async () => {
  const { page, done } = await open(390, 844);
  await settled(page);
  for (const [query, answer, few] of [["多納國小", "3", true], ["桃源 寶山國小", "沒有", false]]) {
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

console.log(`全部通過：${steps.length} 項，Chrome ${browser.version()}`);
await browser.close();
server.close();
