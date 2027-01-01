#!/usr/bin/env python3
"""對照暴力搜尋（直接讀 events.bin）並彙整 bench.json。

用法：python3 bench/report.py <data/out> [bench 結果檔名，預設 bench.json]
"""

import json
import sys
from pathlib import Path

import numpy as np

sys.stdout.reconfigure(encoding="utf-8")
EVENT = np.dtype([("lon", "<f8"), ("lat", "<f8"), ("date", "<i4"), ("time", "<i4"), ("cls", "<i4"), ("dead", "<i4"), ("inj", "<i4")])
R = 6_371_008.8


def main() -> None:
    out = Path(sys.argv[1])
    events = np.fromfile(out / "events.bin", EVENT)
    events = events[np.argsort(events["lat"])]
    centers = json.loads((out / "centers.json").read_text(encoding="utf-8"))
    bench = json.loads((out / (sys.argv[2] if len(sys.argv) > 2 else "bench.json")).read_text(encoding="utf-8"))
    cache: dict = {}

    def brute(lon: float, lat: float, radius: float = 500.0):
        if (lon, lat) not in cache:
            # 緯度窗比半徑寬很多，只為了少算；真正的判斷是下面的球面距離。
            lo, hi = np.searchsorted(events["lat"], [lat - 0.02, lat + 0.02])
            e = events[lo:hi]
            p1, p2 = np.radians(lat), np.radians(e["lat"])
            a = np.sin((p2 - p1) / 2) ** 2 + np.cos(p1) * np.cos(p2) * np.sin(np.radians(e["lon"] - lon) / 2) ** 2
            hit = e[2 * R * np.arcsin(np.sqrt(a)) <= radius]
            # 和 JS 的 Math.round／Rust 的 round 一樣，正數四捨五入。
            total = np.floor(hit["lon"] * 1e6 + 0.5).sum() + np.floor(hit["lat"] * 1e6 + 0.5).sum()
            total += sum(int(hit[f].sum(dtype=np.int64)) for f in ("date", "time", "cls", "dead", "inj"))
            cache[(lon, lat)] = (len(hit), float(total))
        return cache[(lon, lat)]

    checked = mismatched = 0
    print("meta", json.dumps(bench["meta"]))
    print("delay size source cache n | KB中位 P95 最大 | %檔案中位 P95 最大 | 請求中位 P95 | ms中位 P95 最大 | 組數中位 | 過<5% 過<500KB 過<300ms 全過 | footerKB")
    for run in bench["runs"]:
        results = run["results"]
        for (lon, lat), r in zip(centers[run["source"]], results):
            count, total = brute(lon, lat)
            checked += 1
            mismatched += count != r["hits"] or total != r["checksum"]
        size = bench["meta"]["fileBytes"][str(run["size"])]
        b = np.array([r["bytes"] for r in results], float)
        t = np.array([r["ms"] for r in results])
        q = np.array([r["requests"] for r in results])
        g = np.array([r["groups"] for r in results])
        pct = 100 * b / size
        gates = [pct < 5, b < 500_000, t < 300]
        stat = lambda a: f"{np.median(a):.1f} {np.percentile(a, 95):.1f} {a.max():.1f}"
        print(
            run["delay"], run["size"], run["source"], "first" if run["cold"] else "cached", len(results), "|",
            stat(b / 1000), "|", stat(pct), "|", f"{np.median(q):.0f} {np.percentile(q, 95):.0f}", "|", stat(t), "|", f"{np.median(g):.0f}", "|",
            " ".join(f"{100 * x.mean():.1f}%" for x in [*gates, gates[0] & gates[1] & gates[2]]), "|",
            f"{results[0]['footerBytes'] / 1000:.0f}",
        )
    hits = np.array([brute(*c)[0] for c in centers["school"]])
    print("school hits median/P95/max", np.median(hits), np.percentile(hits, 95), hits.max())
    print(f"brute force: checked {checked}, mismatched {mismatched}")


if __name__ == "__main__":
    main()
