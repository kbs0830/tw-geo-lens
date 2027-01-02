// 本機預覽：頁面在 /，資料產物在 /data/。只綁 127.0.0.1。
//   node web/serve.mjs [資料夾，預設 data/out/build/dist] [port，預設自動挑]
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "../bench/server.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));

export function preview(data = join(root, "data", "out", "build", "dist"), port = 0) {
  const dist = join(root, "web", "dist");
  if (!existsSync(dist)) throw new Error("先跑 node web/build.mjs <tw_geo_query.wasm>");
  const files = new Map([
    ...readdirSync(dist).map((f) => [`/${f}`, join(dist, f)]),
    ...readdirSync(data).map((f) => [`/data/${f}`, join(data, f)]),
  ]);
  files.set("/", join(dist, "index.html"));
  return serve(files, {
    port,
    // 隔離後才能用 measureUserAgentSpecificMemory 量記憶體；正式託管也建議照設。
    headers: { "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp", "x-content-type-options": "nosniff" },
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [data, port] = process.argv.slice(2);
  console.log((await preview(data && resolve(data), Number(port ?? 0))).url);
}
