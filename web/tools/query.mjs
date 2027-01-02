// 用頁面同一份 core.ts＋wasm 跑一批查詢，把結果寫成 JSON，給 scripts/verify_analysis.py 對照。
//   node web/tools/query.mjs <query.wasm> <產物 dist> <cases.json> <輸出.json>
// cases：[{ center: [lon, lat], filters: [{ years, slots, kinds, parties }…] }…]
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { serve } from "../../bench/server.mjs";
import { Engine } from "../src/core.ts";

const [wasm, dist, casesFile, out] = process.argv.slice(2).map((p) => resolve(p));
const server = await serve(new Map([
  ["/query.wasm", wasm],
  ...["parquet", "idx"].map((ext) => [`/a.${ext}`, join(dist, readdirSync(dist).find((f) => f.endsWith(`.${ext}`)))]),
]));
const engine = await Engine.create(fetch(`${server.url}/query.wasm`), `${server.url}/a.parquet`, `${server.url}/a.idx`);
const results = [];
for (const { center, filters } of JSON.parse(readFileSync(casesFile, "utf8"))) {
  const traffic = await engine.load(center);
  results.push({ traffic, answers: filters.map((f) => ({ summary: engine.summary(f), accidents: engine.accidents(f).map(Object.values) })) });
}
writeFileSync(out, JSON.stringify(results));
server.close();
