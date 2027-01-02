// 本機預覽：頁面在 / 與 /en/，資料產物在 /data/，標頭照 web/_headers。只綁 127.0.0.1。
//   node web/serve.mjs [資料夾，預設 data/out/build/dist] [port，預設自動挑]
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "../bench/server.mjs";
import { siteHeaders } from "./headers.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));

export function preview(data = join(root, "data", "out", "build", "dist"), port = 0) {
  const dist = join(root, "web", "dist");
  if (!existsSync(dist)) throw new Error("先跑 node web/build.mjs <tw_geo_query.wasm>");
  const files = new Map([
    ...readdirSync(dist).filter((f) => f !== "en").map((f) => [`/${f}`, join(dist, f)]),
    ...readdirSync(data).map((f) => [`/data/${f}`, join(data, f)]),
  ]);
  files.delete("/_headers");
  files.set("/", join(dist, "index.html"));
  files.set("/en/", join(dist, "en", "index.html"));
  return serve(files, { port, headers: siteHeaders() });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [data, port] = process.argv.slice(2);
  console.log((await preview(data && resolve(data), Number(port ?? 0))).url);
}
