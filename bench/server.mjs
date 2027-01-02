// 只綁 127.0.0.1 的靜態伺服器，支援單一 Range，可加固定延遲模擬網路往返。
import { createReadStream, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname } from "node:path";
import { gzipSync } from "node:zlib";

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".txt": "text/plain; charset=utf-8",
  ".geojson": "application/geo+json",
};

/** `preflight`：OPTIONS 要回的標頭（跨來源測試用）；不給就回 405。 */
export async function serve(files, { port = 0, headers: extra = {}, preflight = null } = {}) {
  const stats = { requests: 0, bytes: 0, preflights: 0 };
  let delayMs = 0;
  const zipped = new Map(); // wasm 照一般靜態主機的做法用 gzip 傳
  const server = createServer((req, res) => {
    const path = files.get(new URL(req.url, "http://localhost").pathname);
    if (req.method === "OPTIONS") {
      stats.preflights += 1;
      return res.writeHead(preflight ? 204 : 405, preflight ?? {}).end();
    }
    if (!path) return res.writeHead(404).end();
    if (path.endsWith(".wasm")) {
      if (!zipped.has(path)) zipped.set(path, gzipSync(readFileSync(path), { level: 9 }));
      const body = zipped.get(path);
      const reply = () => res.writeHead(200, { "content-type": "application/wasm", "content-encoding": "gzip", "content-length": body.length, "cache-control": "no-store", ...extra }).end(body);
      return delayMs ? setTimeout(reply, delayMs) : reply();
    }
    const size = statSync(path).size;
    let start = 0;
    let end = size - 1;
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
    if (range) {
      if (range[1] === "") start = Math.max(0, size - Number(range[2]));
      else {
        start = Number(range[1]);
        // 要求超過檔尾時只給到檔尾，和一般靜態主機一樣；照抄會讓瀏覽器一直等不存在的資料。
        if (range[2] !== "") end = Math.min(end, Number(range[2]));
      }
    }
    const type = TYPES[extname(path)] ?? "application/octet-stream";
    const headers = { "content-type": type, "content-length": end - start + 1, "accept-ranges": "bytes", "cache-control": "no-store", ...extra };
    if (range) headers["content-range"] = `bytes ${start}-${end}/${size}`;
    const send = () => {
      stats.requests += 1;
      stats.bytes += end - start + 1;
      res.writeHead(range ? 206 : 200, headers);
      createReadStream(path, { start, end }).pipe(res);
    };
    if (delayMs) setTimeout(send, delayMs);
    else send();
  });
  await new Promise((ready) => server.listen(port, "127.0.0.1", ready));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    stats,
    setDelay: (ms) => (delayMs = ms),
    close: () => server.close(),
  };
}
