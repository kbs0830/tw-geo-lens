// 讀 web/_headers 的 /* 區塊，給 serve.mjs 與 build.mjs 共用。
import { readFileSync } from "node:fs";

export function siteHeaders() {
  const lines = readFileSync(new URL("_headers", import.meta.url), "utf8").split(/\r?\n/);
  const block = lines.slice(lines.indexOf("/*") + 1).filter((line) => line.startsWith("  "));
  return Object.fromEntries(block.map((line) => {
    const colon = line.indexOf(":");
    return [line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim()];
  }));
}
