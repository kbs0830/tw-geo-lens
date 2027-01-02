// 無障礙檢查：axe（WCAG 2.2 A、AA）跑中英文、深淺色、高對比模式與幾種狀態，再用鍵盤走一遍。
//   node web/tests/a11y.mjs <playwright 套件資料夾> <@axe-core/playwright 套件資料夾> [截圖資料夾]
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { preview } from "../serve.mjs";
import { dist, places, summary } from "./data.mjs";

const [playwrightDir, axeDir, shots] = process.argv.slice(2);
const load = createRequire(import.meta.url);
const { chromium } = load(resolve(playwrightDir));
const { AxeBuilder } = load(resolve(axeDir));
const server = await preview(dist);
const browser = await chromium.launch({ channel: "chrome" });
const settled = (page) => page.waitForFunction(() => !document.querySelector("#result").hasAttribute("aria-busy"));
// axe 要求自己開 context。
const open = async (options) => (await browser.newContext(options)).newPage();
let scans = 0;
/** axe 沒辦法自動判定的：原因 → 元素。 */
const unsure = new Map();

async function scan(page, where) {
  const { violations, incomplete } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"]).analyze();
  const lines = (list) => list.flatMap((v) => v.nodes.map((n) => `${v.id}：${n.target.join(" ")}　${n.any.concat(n.all, n.none)[0]?.message ?? ""}`));
  assert.deepEqual(lines(violations), [], where);
  scans += 1;
  for (const line of lines(incomplete)) {
    const [target, why] = line.split("　");
    const key = `${target.split("：")[0]}　${why}`;
    unsure.set(key, (unsure.get(key) ?? new Set()).add(target));
  }
}

for (const path of ["/", "/en/"]) {
  for (const colorScheme of ["light", "dark"]) {
    for (const width of [390, 1440]) {
      const where = `${path} ${colorScheme} ${width}px`;
      const page = await open({ viewport: { width, height: 900 }, colorScheme });
      await page.goto(server.url + path);
      await settled(page);
      const check = (state) => scan(page, `${where} ${state}`);
      await check("剛打開");
      await page.locator("#school").fill(places.search);
      await page.locator("#options li").first().waitFor();
      await check("搜尋清單打開");
      await page.keyboard.press("Escape");
      await page.locator("[data-facet=parties] button").first().click();
      for (const summary of await page.locator("summary").all()) await summary.click();
      await check("有篩選、明細展開");
      if (shots) await page.screenshot({ path: join(shots, `a11y-${path === "/" ? "zh" : "en"}-${colorScheme}-${width}.png`), fullPage: true });
      await page.context().close();
    }
  }
  const page = await open({ viewport: { width: 390, height: 900 } });
  await page.route("**/*.parquet", (r) => r.abort());
  await page.goto(server.url + path);
  await page.locator("#problem").waitFor();
  await scan(page, `${path} 載入失敗`);
  await page.context().close();
}

// 高對比模式：畫布跟著系統色，勾選與選取的項目看得出來。
for (const colorScheme of ["light", "dark"]) {
  const page = await open({ viewport: { width: 1440, height: 900 }, forcedColors: "active", colorScheme });
  await page.goto(server.url);
  await settled(page);
  await page.waitForTimeout(500);
  await page.locator("[data-facet=parties] button").first().click();
  const seen = await page.evaluate(() => {
    const probe = document.createElement("canvas").getContext("2d");
    const plain = (color) => ((probe.fillStyle = color), probe.fillStyle);
    const before = (k) => getComputedStyle(document.querySelectorAll("[data-facet=parties] button")[k], "::before").backgroundColor;
    const top = document.querySelector("#map canvas:last-of-type");
    const middle = top.getContext("2d").getImageData(top.width / 2, top.height / 2, 1, 1).data;
    return {
      ink: plain(getComputedStyle(document.body).color),
      cross: `#${[...middle.slice(0, 3)].map((v) => v.toString(16).padStart(2, "0")).join("")}`,
      bar: plain(getComputedStyle(document.querySelector(".option i")).backgroundColor),
      months: plain(getComputedStyle(document.querySelector("#months g rect:last-child")).fill),
      pressed: before(0) !== before(1),
    };
  });
  assert.deepEqual([seen.cross, seen.bar, seen.months, seen.pressed], [seen.ink, seen.ink, seen.ink, true], colorScheme);
  await scan(page, `高對比 ${colorScheme}`);
  await page.locator("#school").fill(places.search);
  await page.locator("#options li").first().waitFor();
  assert.notEqual(await page.locator("#options li").first().evaluate((e) => getComputedStyle(e).outlineStyle), "none");
  if (shots) {
    await page.screenshot({ path: join(shots, `高對比-${colorScheme}-搜尋.png`) });
    await page.keyboard.press("Escape");
    await page.screenshot({ path: join(shots, `高對比-${colorScheme}.png`), fullPage: true });
  }
  await page.context().close();
}
console.log("通過  高對比模式");

// 只用鍵盤：Tab 順序照畫面、每一站都看得到焦點、沒有走不出去的地方。
{
  const page = await open({ viewport: { width: 1440, height: 900 } });
  await page.goto(server.url);
  await settled(page);
  const stops = [];
  for (let i = 0; i < 80; i += 1) {
    await page.keyboard.press("Tab");
    const stop = await page.evaluate(() => {
      const e = document.activeElement;
      if (e === document.body) return null;
      const box = e.getBoundingClientRect();
      const style = getComputedStyle(e);
      return {
        name: e.id || e.className || e.tagName,
        ring: style.outlineStyle !== "none" && Number.parseFloat(style.outlineWidth) >= 2,
        shown: box.bottom > 0 && box.top < innerHeight && box.width > 0,
      };
    });
    if (!stop) break;
    stops.push(stop);
  }
  const names = stops.map((s) => s.name);
  assert.ok(stops.length < 80, "Tab 走不出去");
  assert.deepEqual(stops.filter((s) => !s.ring || !s.shown), []);
  const order = ["skip", "language", "school", "map", "zoom-in", "zoom-out", "home", "taiwan", "option", "csv", "geojson", "card"].map((n) => names.indexOf(n));
  assert.ok(order.every((v, i) => v >= 0 && (i === 0 || v > order[i - 1])), names.join(" "));
  // 空白鍵切換篩選後，焦點留在原地；浮動列的清除按鈕也走得到。
  const option = page.locator(".option").first();
  await option.focus();
  await page.keyboard.press("Space");
  assert.equal(await option.getAttribute("aria-pressed"), "true");
  assert.ok(await option.evaluate((e) => e === document.activeElement));
  await page.locator("#clear").focus();
  await page.keyboard.press("Enter");
  assert.equal(await option.getAttribute("aria-pressed"), "false");
  assert.notEqual(await page.evaluate(() => document.activeElement.tagName), "BODY", "清除後焦點不見了");
  // 選了學校以後，焦點到結果區，讀出名稱與件數。
  await page.locator("#school").focus();
  await page.keyboard.type(places.second[0]);
  await page.keyboard.press("Enter");
  await page.waitForFunction((v) => document.querySelector("#announce").textContent.includes(v), places.second[1]);
  assert.equal(await page.evaluate(() => document.activeElement.id), "result");
  await page.context().close();
  console.log(`通過  鍵盤走過 ${stops.length} 站`);
}
summary();
console.log(`通過  axe ${scans} 次，沒有違規。無法自動判定的：`);
for (const [why, targets] of unsure) console.log(`      ${why}：${targets.size} 處，例如 ${[...targets][0]}`);
await browser.close();
server.close();
