# 靜態託管設定範本

**這些範本沒有實際部署或上傳過。** 產物是 `data/out/build/dist/` 裡的靜態檔。

瀏覽器用 HTTP Range 讀 Parquet 與 PMTiles，託管端要做到：

- 支援 `Range`（回 206），回應帶 `Accept-Ranges: bytes`、`Content-Range`。
- CORS 允許網站來源的 `GET`／`HEAD` 與 `Range` 請求標頭，並公開 `Content-Range`、`Content-Length`、`ETag`。
- 不要對 `.parquet`、`.pmtiles` 做傳輸壓縮（Range 的位移要對得上原始位元組）。
- `.idx` 是 gzip 內容，當一般二進位檔送（不要設 `Content-Encoding: gzip`，讀取端自己解）。
- 索引偵測不到所有改版，部署時路徑應帶版本或內容雜湊（見 `crates/query/src/index.rs`）。

範本裡的 `https://example.com` 換成實際網站來源。

## Cloudflare R2

依 <https://developers.cloudflare.com/r2/buckets/cors/>。儀表板用的 JSON（wrangler 的 `--file` 格式不同，
是外包一層 `rules`、來源與方法放在 `allowed` 底下，照該頁目前的寫法）：

```json
[
  {
    "AllowedOrigins": ["https://example.com"],
    "AllowedMethods": ["GET", "HEAD"],
    "AllowedHeaders": ["range", "if-match"],
    "ExposeHeaders": ["Accept-Ranges", "Content-Range", "Content-Length", "ETag"],
    "MaxAgeSeconds": 7200
  }
]
```

## Azure Blob Storage

依 <https://learn.microsoft.com/en-us/cli/azure/storage/cors>：

```sh
az storage cors add --services b --account-name <帳戶名> \
  --origins https://example.com --methods GET HEAD OPTIONS \
  --allowed-headers range if-match \
  --exposed-headers accept-ranges content-range content-length etag \
  --max-age 7200
```

## GitHub Releases：瀏覽器不能直接讀

2027-01-01 對一個公開 release 資產送帶 `Origin` 的 `HEAD`：最後的回應有 `Accept-Ranges: bytes`，
但**沒有** `Access-Control-Allow-Origin`，跨來源的 `fetch` 會被擋，也沒有地方可以設定。
Releases 只適合拿來發佈下載（再用 `provenance.json` 的 SHA-256 核對），網站要讀的檔放 R2 或 Blob。

檢查任一託管端：

```sh
curl -sI -H 'Origin: https://example.com' -H 'Range: bytes=0-99' <檔案網址>
```
