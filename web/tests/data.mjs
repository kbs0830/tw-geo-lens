// 瀏覽器測試用哪一套資料。預設是 data/out/build/dist（真資料）；GEO_DATA 可以指到別處，
// 例如 tests/synthetic_site.py 產出的合成資料。是不是合成資料看 provenance.json 的來源網址。
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const dist = resolve(process.env.GEO_DATA ?? fileURLToPath(new URL("../../data/out/build/dist", import.meta.url)));
export const synthetic = JSON.parse(readFileSync(join(dist, "provenance.json"), "utf8")).sources.some((s) => s.url === "https://example.com/synthetic");

/** 測試打的搜尋字與預期看到的名稱。 */
export const places = synthetic
  ? { school: ["合成國小1", "合成國小1"], second: ["合成國小2", "合成國小2"], station: ["hsr合成站", "hsr合成站"], search: "合成", few: "合成小校", none: "合成離島國小" }
  : { school: ["愛國國小 三民", "高雄市三民區愛國國民小學"], second: ["獅湖國小", "獅湖"], station: ["左營車站", "左營"], search: "旗山", few: "多納國小", none: "桃源 寶山國小" };

/** 沒跑的檢查，結尾會再列一次。 */
export const skipped = [];
export function skip(what, why) {
  skipped.push(`${what}（${why}）`);
  console.log(`略過  ${what}：${why}`);
}
/** 只對真資料有意義的斷言。 */
export function realOnly(what, check) {
  if (synthetic) skip(what, "合成資料沒有這項真實內容");
  else check();
}
export function summary() {
  console.log(`資料：${synthetic ? "合成" : "真資料"}（${dist}）`);
  for (const line of new Set(skipped)) console.log(`沒有檢查：${line}`);
}
