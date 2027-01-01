// 只綁 127.0.0.1 的靜態伺服器，支援單一 Range，可加固定延遲模擬網路往返。
import { createReadStream, statSync } from "node:fs";
import { createServer } from "node:http";

export async function serve(files) {
  const stats = { requests: 0, bytes: 0 };
  let delayMs = 0;
  const server = createServer((req, res) => {
    const path = files.get(new URL(req.url, "http://localhost").pathname);
    if (!path) return res.writeHead(404).end();
    const size = statSync(path).size;
    let start = 0;
    let end = size - 1;
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
    if (range) {
      if (range[1] === "") start = size - Number(range[2]);
      else {
        start = Number(range[1]);
        if (range[2] !== "") end = Number(range[2]);
      }
    }
    const type = path.endsWith(".html") ? "text/html; charset=utf-8" : path.endsWith(".wasm") ? "application/wasm" : "application/octet-stream";
    const headers = { "content-type": type, "content-length": end - start + 1, "accept-ranges": "bytes", "cache-control": "no-store" };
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
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    stats,
    setDelay: (ms) => (delayMs = ms),
    close: () => server.close(),
  };
}
