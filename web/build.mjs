// 打包成靜態檔：去掉 TypeScript 型別、代入頁面文字、放進 wasm。沒有第三方相依。
//   node web/build.mjs <tw_geo_query.wasm> [輸出資料夾，預設 web/dist]
// 型別檢查另外跑：tsc -p web/tsconfig.json
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { zh } from "./src/strings.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const [wasm, out = join(here, "dist")] = process.argv.slice(2);
if (!wasm) throw new Error("用法：node web/build.mjs <tw_geo_query.wasm> [輸出資料夾]");
mkdirSync(out, { recursive: true });

for (const file of readdirSync(join(here, "src"))) {
  const code = stripTypeScriptTypes(readFileSync(join(here, "src", file), "utf8"));
  writeFileSync(join(out, file.replace(/\.ts$/, ".js")), code.replaceAll(/(from "\.\/\w+)\.ts"/g, '$1.js"'));
}
const html = readFileSync(join(here, "index.html"), "utf8").replaceAll(/\{\{(\w+)\}\}/g, (_, key) => {
  if (!Object.hasOwn(zh.page, key)) throw new Error(`strings.ts 沒有 page.${key}`);
  return zh.page[key].replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
});
writeFileSync(join(out, "index.html"), html);
for (const file of ["style.css", "icon.svg"]) copyFileSync(join(here, file), join(out, file));
copyFileSync(resolve(wasm), join(out, "query.wasm"));
