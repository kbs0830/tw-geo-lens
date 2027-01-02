// 打包成靜態檔：去掉 TypeScript 型別、中英文各一頁、放進 wasm 與標頭設定。沒有第三方相依。
//   node web/build.mjs <tw_geo_query.wasm> [輸出資料夾，預設 web/dist] [--data=https://資料網域/路徑/]
// 資料檔和頁面不同網域時給 --data：頁面改從那裡抓，內容安全政策的 connect-src 也加上那個來源。
// 型別檢查另外跑：tsc -p web/tsconfig.json
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { siteHeaders } from "./headers.mjs";
import { en } from "./src/english.ts";
import { zh } from "./src/strings.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const args = process.argv.slice(2);
const data = args.find((a) => a.startsWith("--data="))?.slice("--data=".length);
const [wasm, out = join(here, "dist")] = args.filter((a) => !a.startsWith("--"));
if (!wasm) throw new Error("用法：node web/build.mjs <tw_geo_query.wasm> [輸出資料夾] [--data=網址]");
if (data !== undefined && !(/^https?:\/\//.test(data) && data.endsWith("/"))) throw new Error("--data 要是 http(s) 網址，而且以 / 結尾");
const connect = (policy) => (data ? policy.replace("connect-src 'self'", `connect-src 'self' ${new URL(data).origin}`) : policy);
mkdirSync(join(out, "en"), { recursive: true });

for (const file of readdirSync(join(here, "src"))) {
  const code = stripTypeScriptTypes(readFileSync(join(here, "src", file), "utf8"));
  writeFileSync(join(out, file.replace(/\.ts$/, ".js")), code.replaceAll(/(from "\.\/\w+)\.ts"/g, '$1.js"'));
}
// frame-ancestors 寫在 <meta> 無效，瀏覽器會警告。
const csp = connect(siteHeaders()["content-security-policy"]).split("; ").filter((d) => !d.startsWith("frame-ancestors")).join("; ");
const template = readFileSync(join(here, "index.html"), "utf8");
for (const [file, strings, root] of [["index.html", zh, "./"], ["en/index.html", en, "../"]]) {
  const values = { ...strings.page, csp, root, data: data ?? `${root}data/` };
  const html = template.replaceAll(/\{\{(\w+)\}\}/g, (_, key) => {
    if (!Object.hasOwn(values, key)) throw new Error(`沒有 page.${key}`);
    return values[key].replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
  });
  writeFileSync(join(out, file), html);
}
for (const file of ["style.css", "icon.svg", "llms.txt", "_headers"]) copyFileSync(join(here, file), join(out, file));
copyFileSync(resolve(wasm), join(out, "query.wasm"));
const headers = join(out, "_headers");
writeFileSync(headers, connect(readFileSync(headers, "utf8")));
