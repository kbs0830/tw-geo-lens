// 量全台點位平移、縮放的每幀時間與記憶體。真 Chrome、關掉垂直同步，數字只代表跑的那台電腦。
// WebGPU 每幀都等顯示卡做完才算下一幀；只看 requestAnimationFrame 的間隔會量到還在排隊的幀，快得不合理。
//   node web/tests/perf.mjs <playwright 套件資料夾> <webgpu|canvas2d>
import { createRequire } from "node:module";
import { cpus } from "node:os";
import { resolve } from "node:path";
import { preview } from "../serve.mjs";

const { chromium } = createRequire(import.meta.url)(resolve(process.argv[2]));
const server = await preview();
const browser = await chromium.launch({ channel: "chrome", args: ["--disable-frame-rate-limit", "--disable-gpu-vsync"] });
console.log(`Chrome ${browser.version()}，${cpus()[0].model.trim()}`);

const renderer = process.argv[3] ?? "webgpu";
for (const [width, height] of [[390, 844], [1440, 900]]) {
  const page = await browser.newPage({ viewport: { width, height } });
  await page.addInitScript(() => {
    if (!globalThis.GPUQueue) return;
    const submit = GPUQueue.prototype.submit;
    GPUQueue.prototype.submit = function (...list) {
      globalThis.lastQueue = this;
      return submit.apply(this, list);
    };
  });
  await page.goto(`${server.url}/?renderer=${renderer}`);
  await page.waitForFunction(() => !document.querySelector("#result").hasAttribute("aria-busy"));
  const memory = () => page.evaluate(async () => (await performance.measureUserAgentSpecificMemory()).bytes / 1e6);
  const before = await memory();
  const loaded = await page.evaluate(async () => {
    const started = performance.now();
    document.querySelector("#taiwan").click();
    while (!document.querySelector("#drawn").textContent) await new Promise(requestAnimationFrame);
    return performance.now() - started;
  });
  const after = await memory();
  const info = await page.evaluate(async () => {
    const a = (await navigator.gpu?.requestAdapter())?.info;
    return a ? `${a.vendor} ${a.architecture}` : "無 WebGPU";
  });
  // 每幀送一個方向鍵或縮放鍵，讓每一幀都真的重畫；量兩幀之間的時間。
  const run = (keys) =>
    page.evaluate(async (keys) => {
      const map = document.querySelector("#map");
      const times = [];
      await new Promise(requestAnimationFrame);
      let last = performance.now();
      for (let i = 0; i < 300; i += 1) {
        map.dispatchEvent(new KeyboardEvent("keydown", { key: keys[i % keys.length] }));
        await new Promise(requestAnimationFrame);
        await globalThis.lastQueue?.onSubmittedWorkDone();
        const now = performance.now();
        times.push(now - last);
        last = now;
      }
      times.sort((a, b) => a - b);
      return [times[150], times[285]];
    }, keys);
  const pan = await run(["ArrowLeft", "ArrowUp", "ArrowRight", "ArrowDown"]);
  const zoom = await run(["+", "+", "+", "+", "+", "+", "-", "-", "-", "-", "-", "-"]);
  const box = await page.locator("#map").boundingBox();
  const text = ([p50, p95]) => `中位 ${p50.toFixed(1)} ms（${Math.round(1000 / p50)} FPS）P95 ${p95.toFixed(1)} ms`;
  console.log(`${renderer} ${Math.round(box.width)}×${Math.round(box.height)}（${info}）｜下載到畫出 ${Math.round(loaded)} ms｜平移 ${text(pan)}｜縮放 ${text(zoom)}｜記憶體 ${before.toFixed(0)} → ${after.toFixed(0)} MB`);
  await page.close();
}
await browser.close();
server.close();
