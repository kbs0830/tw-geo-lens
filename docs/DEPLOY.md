# 靜態部署指南

**還沒有實際部署過任何一家。** 下面的限制是 2027-01-02 查官方文件得到的，查不到的寫「沒查到」；跨來源標頭只在本機用兩個伺服器驗證過。

## 要放什麼

| 來源 | 內容 | 大小 |
|---|---|---|
| `web/dist/` | 頁面、程式、wasm、`llms.txt`、`_headers` | 小 |
| `data/out/build/dist/accidents-1024.parquet` | 事故資料，用 HTTP Range 讀 | 115,783,637 bytes（約 110 MiB） |
| `data/out/build/dist/` 其他檔 | 索引、全台點位、學校、車站、界線、中繼資料 | 合計約 8 MB |

資料和頁面放同一個網域（資料在 `data/` 底下）最簡單，不用設 CORS。放不下資料檔的主機，就把資料放到另一個網域，打包時指定：

```sh
node web/build.mjs <tw_geo_query.wasm> web/dist --data=https://data.example.com/v1/
```

這會讓頁面改從那個網址抓資料，並把它的來源加進頁面 `<meta>` 與 `web/dist/_headers` 的 `connect-src`。主機不讀 `_headers` 檔的話，自己設回應標頭時也要加。

索引偵測不到所有改版，資料換版時路徑要帶版本號或內容雜湊（見 `crates/query/src/index.rs`）。

## 資料端要做到什麼

在本機用兩個不同 port 的伺服器加真 Chrome 159 逐一拿掉標頭試過（`node web/tests/cross-origin.mjs <playwright 套件資料夾> <wasm>`，結果和下表不同會失敗）：

| 條件 | 結果 |
|---|---|
| `Range` 回 206，帶 `Content-Range` | 必要。回 200 時頁面直接停止，不會把整份抓下來 |
| `Access-Control-Allow-Origin` 是網站來源（或 `*`） | 少了查不到 |
| `Access-Control-Expose-Headers` 包含 `content-range` | 少了查不到 |
| `OPTIONS` 回 2xx，允許 `GET` 與 `range` 請求標頭 | 平常的查詢不會送 preflight，少了也查得到；索引檔讀不到、改讀 footer 時會送（`bytes=-8`），少了就查不到 |
| `Cross-Origin-Resource-Policy` | 不需要。不送、`cross-origin`、`same-origin` 都查得到（頁面用 CORS 模式抓資料） |
| 頁面的 `connect-src` 包含資料來源 | 回應標頭和 `<meta>` 兩邊都要有 |

另外：`.parquet`、`.pmtiles` 不要做傳輸壓縮（Range 的位移要對得上原始位元組）；`.idx` 本身是 gzip 內容，當一般二進位檔送，不要設 `Content-Encoding: gzip`。

## Cloudflare Pages（只放頁面）

資料檔放不上去，兩個原因：

- 單一檔案上限 25 MiB（[Limits](https://developers.cloudflare.com/pages/platform/limits/)）。
- 官方寫「Pages returns `200` responses for HTTP range requests」（[Serving Pages](https://developers.cloudflare.com/pages/configuration/serving-pages/)）。

頁面可以放：支援 `_headers`，每個檔最多 100 條規則、每行 2,000 字元（[Headers](https://developers.cloudflare.com/pages/configuration/headers/)）。資料放 R2，打包時加 `--data`。

## Cloudflare R2（放資料）

- 單一物件上限約 5 TiB，單次上傳 5 GiB（[Limits](https://developers.cloudflare.com/r2/platform/limits/)）。用 Wrangler 上傳上限 315 MB（[Upload objects](https://developers.cloudflare.com/r2/objects/upload-objects/)），116 MB 放得下。
- `GetObject` 支援 `Range`（[S3 相容性](https://developers.cloudflare.com/r2/api/s3/api/)），部分讀取回 206（[Changelog](https://developers.cloudflare.com/r2/reference/changelog/)）。
- `r2.dev` 網址有流量限制，官方寫只供開發；正式用要接自訂網域（[Public buckets](https://developers.cloudflare.com/r2/buckets/public-buckets/)）。
- 自訂回應標頭（例如 CORP）：R2 文件沒寫到。上面實驗顯示這個網站用不到。
- **R2 的 CORS 與 preflight 沒有實際測過。**

CORS 設定（[CORS](https://developers.cloudflare.com/r2/buckets/cors/)）。儀表板用下面的 JSON；wrangler 的 `--file` 格式不同，外面包一層 `rules`，來源與方法放在 `allowed` 底下：

```json
[
  {
    "AllowedOrigins": ["https://example.com"],
    "AllowedMethods": ["GET", "HEAD"],
    "AllowedHeaders": ["range"],
    "ExposeHeaders": ["Content-Range"],
    "MaxAgeSeconds": 7200
  }
]
```

## GitHub Pages

- 發佈的網站上限 1 GB，流量軟性上限每月 100 GB（[Limits](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits)）。
- 資料檔超過 100 MiB，**git 推不上去**（[Large files](https://docs.github.com/en/repositories/working-with-files/managing-large-files/about-large-files-on-github)），Git LFS 也不能用在 Pages（[Git LFS](https://docs.github.com/en/repositories/working-with-files/managing-large-files/about-git-large-file-storage)）。
- 用 Actions 部署時 tar 檔上限 10 GB（[Custom workflows](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)）；單檔上限沒查到。本倉庫沒有這種 workflow。
- 自訂回應標頭：官方文件沒查到做法。只靠頁面 `<meta>` 的 CSP，少了 `frame-ancestors`、COOP、COEP 等。
- `Range`：官方文件沒查到。2027-01-02 對 `pages.github.com` 的一個圖檔實測：回 206、有 `Access-Control-Allow-Origin: *`，沒看到 `Access-Control-Expose-Headers`；`OPTIONS` 回 405。
  照上表，頁面和資料同網域時不受影響；**拿它當另一個網域的資料端會查不到**（`Content-Range` 讀不到）。

## Azure Blob Storage

依 <https://learn.microsoft.com/en-us/cli/azure/storage/cors>（2027-01-01 查，沒有實測）：

```sh
az storage cors add --services b --account-name <帳戶名> \
  --origins https://example.com --methods GET HEAD OPTIONS \
  --allowed-headers range \
  --exposed-headers content-range \
  --max-age 7200
```

## GitHub Releases：瀏覽器不能直接讀

2027-01-01 對一個公開 release 資產送帶 `Origin` 的 `HEAD`：最後的回應有 `Accept-Ranges: bytes`，
但**沒有** `Access-Control-Allow-Origin`，跨來源的 `fetch` 會被擋，也沒有地方可以設定。
Releases 只適合拿來發佈下載（再用 `provenance.json` 的 SHA-256 核對）。

## 上線後檢查

```sh
curl -sI -H 'Origin: https://example.com' -H 'Range: bytes=0-99' <資料檔網址>
```

要看到 `206`、`Content-Range`、`Access-Control-Allow-Origin`、`Access-Control-Expose-Headers`。再開頁面查一所學校。
