// 打包成靜態檔：去掉 TypeScript 型別、中英文各一頁、放進 wasm 與標頭設定。沒有第三方相依。
//   node web/build.mjs <tw_geo_query.wasm> [輸出資料夾，預設 web/dist]
// 型別檢查另外跑：tsc -p web/tsconfig.json
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { siteHeaders } from "./headers.mjs";
import { en } from "./src/english.ts";
import { zh } from "./src/strings.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const [wasm, out = join(here, "dist")] = process.argv.slice(2);
if (!wasm) throw new Error("用法：node web/build.mjs <tw_geo_query.wasm> [輸出資料夾]");
mkdirSync(join(out, "en"), { recursive: true });

for (const file of readdirSync(join(here, "src"))) {
  const code = stripTypeScriptTypes(readFileSync(join(here, "src", file), "utf8"));
  writeFileSync(join(out, file.replace(/\.ts$/, ".js")), code.replaceAll(/(from "\.\/\w+)\.ts"/g, '$1.js"'));
}
// frame-ancestors 寫在 <meta> 無效，瀏覽器會警告。
const csp = siteHeaders()["content-security-policy"].split("; ").filter((d) => !d.startsWith("frame-ancestors")).join("; ");
const template = readFileSync(join(here, "index.html"), "utf8");
for (const [file, strings, root] of [["index.html", zh, "./"], ["en/index.html", en, "../"]]) {
  const values = { ...strings.page, csp, root };
  const html = template.replaceAll(/\{\{(\w+)\}\}/g, (_, key) => {
    if (!Object.hasOwn(values, key)) throw new Error(`沒有 page.${key}`);
    return values[key].replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
  });
  writeFileSync(join(out, file), html);
}
for (const file of ["style.css", "icon.svg", "llms.txt", "_headers"]) copyFileSync(join(here, file), join(out, file));
copyFileSync(resolve(wasm), join(out, "query.wasm"));
