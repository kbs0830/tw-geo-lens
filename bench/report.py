#!/usr/bin/env python3
"""對照暴力搜尋（直接讀 events.bin）並彙整 bench.json。

用法：python3 bench/report.py <data/out> [bench 結果檔名，預設 bench-index.json]
"""

import json
import sys
from pathlib import Path

import numpy as np

sys.stdout.reconfigure(encoding="utf-8")
EVENT = np.dtype([("lon", "<f8"), ("lat", "<f8"), ("date", "<i4"), ("time", "<i4"), ("cls", "<i4"), ("dead", "<i4"), ("inj", "<i4"),
                  ("kind", "<i4"), ("parties", "<i4")])  # fmt: skip
A, E2 = 6_378_137.0, 0.00669438002290  # GRS80


def main() -> None:
    out = Path(sys.argv[1])
    events = np.fromfile(out / "events.bin", EVENT)
    events = events[np.argsort(events["lat"])]
    centers = json.loads((out / "centers.json").read_text(encoding="utf-8"))
    bench = json.loads((out / (sys.argv[2] if len(sys.argv) > 2 else "bench-index.json")).read_text(encoding="utf-8"))
    cache: dict = {}

    def brute(lon: float, lat: float, radius: float = 500.0):
        if (lon, lat) not in cache:
            # 緯度窗比半徑寬很多，只為了少算；真正的判斷是下面的橢球面近似距離。
            lo, hi = np.searchsorted(events["lat"], [lat - 0.02, lat + 0.02])
            e = events[lo:hi]
            middle = np.radians((e["lat"] + lat) / 2)
            w = 1 - E2 * np.sin(middle) ** 2
            north = np.radians(e["lat"] - lat) * A * (1 - E2) / w**1.5
            east = np.radians(e["lon"] - lon) * A / np.sqrt(w) * np.cos(middle)
            hit = e[np.hypot(north, east) <= radius]
            # 和 JS 的 Math.round／Rust 的 round 一樣，正數四捨五入。
            total = np.floor(hit["lon"] * 1e6 + 0.5).sum() + np.floor(hit["lat"] * 1e6 + 0.5).sum()
            total += sum(int(hit[f].sum(dtype=np.int64)) for f in ("date", "time", "cls", "dead", "inj", "kind", "parties"))
            cache[(lon, lat)] = (len(hit), float(total))
        return cache[(lon, lat)]

    checked = mismatched = 0
    print("meta", json.dumps(bench["meta"]))
    print("delay size source mode n | KB中位 P95 最大 | %檔案中位 最大 | 請求中位 | ms中位 P95 最大 | <5% <500KB <300ms | 目錄KB 退回次數")
    for run in bench["runs"]:
        results = run["results"]
        for (lon, lat), r in zip(centers[run["source"]], results):
            count, total = brute(lon, lat)
            checked += 1
            mismatched += count != r["hits"] or total != r["checksum"]
        size = bench["meta"]["fileBytes"][str(run["size"])]
        # visit 的位元組另加 wasm（瀏覽器解壓後看不到傳輸量，用伺服器送出的 gzip 大小）。
        extra = bench["meta"]["wasmGzipBytes"] if run["mode"] == "visit" else 0
        b = np.array([r["bytes"] + extra for r in results], float)
        t = np.array([r["ms"] for r in results])
        pct = 100 * b / size
        stat = lambda a: f"{np.median(a):.1f} {np.percentile(a, 95):.1f} {a.max():.1f}"
        print(
            run["delay"], run["size"], run["source"], run["mode"], len(results), "|",
            stat(b / 1000), "|", f"{np.median(pct):.2f} {pct.max():.2f}", "|", f"{np.median([r['requests'] for r in results]):.0f}", "|", stat(t), "|",
            " ".join(f"{100 * x.mean():.1f}%" for x in [pct < 5, b < 500_000, t < 300]), "|",
            f"{results[0]['catalogBytes'] / 1000:.1f}", sum(r["fallback"] for r in results),
            # 舊的量測檔沒有分段時間。
            "| 中位 目錄 資料組 解碼 ms " + " ".join(f"{np.median([r[k] for r in results]):.1f}" for k in ("catalogMs", "groupsMs", "scanMs")) if "scanMs" in results[0] else "",
        )
    hits = np.array([brute(*c)[0] for c in centers["school"]])
    print("school hits median/P95/max", np.median(hits), np.percentile(hits, 95), hits.max())
    print(f"brute force: checked {checked}, mismatched {mismatched}")


if __name__ == "__main__":
    main()
