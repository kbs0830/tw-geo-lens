#!/usr/bin/env python3
"""瀏覽器端分析結果對照暴力法，任何一個數字不同就失敗。

用法：python3 scripts/verify_analysis.py --accidents <事故 ZIP 根目錄> --dist data/out/build/dist --wasm <query.wasm> [--schools 300] [--seed 20270102]

暴力法另外寫，不用管線的中間檔，也不用 Rust 的任何程式：直接讀警政署 ZIP 的每一列、自己合併成事故、
距離用 Vincenty 反算（GRS80），逐筆篩選與加總。要對的有件數、死傷、每月、各篩選面向、熱點格與每一筆明細。
另一邊是頁面實際用的 core.ts＋wasm（在 Node 裡跑，走 HTTP Range）。
"""

import argparse
import concurrent.futures
import csv
import io
import json
import math
import random
import subprocess
import tempfile
import zipfile
from collections import Counter, defaultdict
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
A, F = 6378137.0, 1 / 298.257222101
YEARS = range(107, 115)  # 民國年
RADIUS, CELL, GRID = 500.0, 50.0, 0.01
KIND = {"人與汽(機)車": 1, "人與車": 1, "車與車": 2, "汽(機)車本身": 3, "車輛本身": 3, "平交道事故": 4}
COMMUTE = sum(1 << s for s in (14, 15, 32, 33, 34))  # 07:00–08:00、16:00–17:30


def vincenty(lon1: float, lat1: float, lon2: float, lat2: float) -> float:
    if (lon1, lat1) == (lon2, lat2):
        return 0.0
    b = A * (1 - F)
    u1, u2 = (math.atan((1 - F) * math.tan(math.radians(v))) for v in (lat1, lat2))
    dl = lam = math.radians(lon2 - lon1)
    for _ in range(100):
        ss = math.hypot(math.cos(u2) * math.sin(lam), math.cos(u1) * math.sin(u2) - math.sin(u1) * math.cos(u2) * math.cos(lam))
        cs = math.sin(u1) * math.sin(u2) + math.cos(u1) * math.cos(u2) * math.cos(lam)
        sigma = math.atan2(ss, cs)
        sa = math.cos(u1) * math.cos(u2) * math.sin(lam) / ss
        c2 = 1 - sa * sa
        cm = cs - 2 * math.sin(u1) * math.sin(u2) / c2
        c = F / 16 * c2 * (4 + F * (4 - 3 * c2))
        last, lam = lam, dl + (1 - c) * F * sa * (sigma + c * ss * (cm + c * cs * (2 * cm * cm - 1)))
        if abs(lam - last) < 1e-14:
            break
    u = c2 * (A * A - b * b) / (b * b)
    big_a = 1 + u / 16384 * (4096 + u * (u * (320 - 175 * u) - 768))
    big_b = u / 1024 * (256 + u * (u * (74 - 47 * u) - 128))
    ds = big_b * ss * (cm + big_b / 4 * (cs * (2 * cm * cm - 1) - big_b / 6 * cm * (4 * ss * ss - 3) * (4 * cm * cm - 3)))
    return b * big_a * (sigma - ds)


def party(major: str, minor: str) -> int:
    match major:
        case "人":
            return 1 if minor in {"行人", "輔助代步器材"} else 0
        case "慢車":
            return 2 if "自行車" in minor else 4
        case "機車":
            return 8
        case "":
            return 0
    if major.startswith(("小客車", "小貨車")):
        return 16
    return 32 if major in {"大客車", "大貨車", "曳引車", "全聯結車", "半聯結車"} else 64


def near(task: tuple[str, list]) -> dict[int, list]:
    """一年的 ZIP → 每個圓心 500 m 內的事故。"""
    path, centers = task
    lookup = defaultdict(list)
    for k, (lon, lat) in enumerate(centers):
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                lookup[math.floor(lon / GRID) + dx, math.floor(lat / GRID) + dy].append(k)
    groups: dict[tuple, list] = {}
    with zipfile.ZipFile(path) as z:
        for name in z.namelist():
            if not name.lower().endswith(".csv") or name.lower().startswith(("file", "manifest", "schema")):
                continue
            for row in csv.DictReader(io.TextIOWrapper(z.open(name), encoding="utf-8-sig", newline="")):
                if row["事故類別名稱"] not in ("A1", "A2") or not row["經度"]:
                    continue
                if (math.floor(float(row["經度"]) / GRID), math.floor(float(row["緯度"]) / GRID)) not in lookup:
                    continue
                key = tuple(row[c] for c in ("發生日期", "發生時間", "發生地點", "經度", "緯度", "事故類別名稱"))
                groups.setdefault(key, []).append(row)
    found = defaultdict(list)
    for (date, time, _, x, y, cls), rows in groups.items():
        lon, lat = float(x), float(y)
        for k in lookup[math.floor(lon / GRID), math.floor(lat / GRID)]:
            d = vincenty(*centers[k], lon, lat)
            if d > RADIUS:
                continue
            dead, hurt = (int(part[2:]) for part in rows[0]["死亡受傷人數"].split(";"))
            mask = 0
            for r in rows:
                mask |= party(r["當事者區分-類別-大類別名稱-車種"], r["當事者區分-類別-子類別名稱-車種"])
            found[k].append((d, [lon, lat, int(date), int(time), int(cls[1]), dead, hurt, KIND[rows[0]["事故類型及型態大類別名稱"]], mask]))
    return found


def cell(center: list, e: list) -> tuple[int, int]:
    middle = math.radians((center[1] + e[1]) / 2)
    w = 1 - F * (2 - F) * math.sin(middle) ** 2
    north = math.radians(e[1] - center[1]) * A * (1 - F) ** 2 / w**1.5
    east = math.radians(e[0] - center[0]) * A * math.cos(middle) / w**0.5
    return math.floor(north / CELL), math.floor(east / CELL)


def expect(center: list, events: list, f: dict) -> dict:
    years = lambda e: {e[2] // 10000 - 2018}
    slots = lambda e: {e[3] // 10000 * 2 + (e[3] // 100 % 100 >= 30)}
    kinds = lambda e: {e[7]}
    parties = lambda e: {k for k in range(7) if e[8] >> k & 1}
    facets = {"years": (years, 8), "slots": (slots, 48), "kinds": (kinds, 5), "parties": (parties, 7)}
    chosen = {n: {k for k in range(size) if f[n] >> k & 1} for n, (_, size) in facets.items()}
    ok = lambda e, skip=None: all(n == skip or not chosen[n] or chosen[n] & get(e) for n, (get, _) in facets.items())
    kept = [e for e in events if ok(e)]
    out = {"count": len(kept), "fatal": sum(e[4] == 1 for e in kept), "dead": sum(e[5] for e in kept), "injured": sum(e[6] for e in kept), "unparsed": 0}
    months = Counter((e[2] // 10000 - 2018) * 12 + e[2] // 100 % 100 - 1 for e in kept)
    out["months"] = [months[k] for k in range(96)]
    for n, (get, size) in facets.items():
        c = Counter(k for e in events if ok(e, n) for k in get(e))
        out[n] = [c[k] for k in range(size)]
    cells = defaultdict(lambda: [0, 0, 0])
    for e in kept:
        cells[cell(center, e)] = [a + b for a, b in zip(cells[cell(center, e)], (1, e[5], e[6]))]
    out["cells"] = sorted(([*k, *v] for k, v in cells.items()), key=lambda c: (-c[2], c[0], c[1]))
    out["accidents"] = sorted(kept)
    return out


def archives(root: Path) -> list[Path]:
    """每一年的 ZIP。少任何一年就停：拿不完整的來源去比，只會印出一堆誤導人的「不符」。"""
    found = {year: sorted((root / f"y{year}").glob("a*.zip")) for year in YEARS}
    missing = [str(year) for year, paths in found.items() if not paths]
    if missing:
        raise SystemExit(f"{root} 缺 {'、'.join(missing)} 年的 ZIP（要有 y{YEARS[0]}…y{YEARS[-1]} 資料夾，裡面是 a*.zip）")
    return [path for paths in found.values() for path in paths]


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--accidents", type=Path, required=True)
    ap.add_argument("--dist", type=Path, default=REPO / "data" / "out" / "build" / "dist")
    ap.add_argument("--wasm", type=Path, default=REPO / "target" / "wasm32-unknown-unknown" / "release" / "tw_geo_query.wasm")
    ap.add_argument("--schools", type=int, default=300)
    ap.add_argument("--seed", type=int, default=20270102, help="抽學校與隨機篩選的亂數種子")
    ap.add_argument("--jobs", type=int, default=4)
    args = ap.parse_args()
    zips = archives(args.accidents)

    rng = random.Random(args.seed)
    schools = json.loads((args.dist / "schools.geojson").read_text(encoding="utf-8"))["features"]
    picked = rng.sample(schools, min(args.schools, len(schools)))
    pick = lambda n: sum(1 << k for k in rng.sample(range(n), rng.randint(1, n // 2)))
    none = {"years": 0, "slots": 0, "kinds": 0, "parties": 0}
    cases = [
        {
            "center": s["geometry"]["coordinates"],
            "filters": [
                none,
                {**none, "slots": COMMUTE},
                {**none, "slots": COMMUTE, "parties": 0b11},
                {"years": pick(8), "slots": pick(48), "kinds": pick(5), "parties": pick(7)},
            ],
        }
        for s in picked
    ]
    with tempfile.TemporaryDirectory() as temp:
        (Path(temp) / "cases.json").write_text(json.dumps(cases), encoding="utf-8")
        tool = REPO / "web" / "tools" / "query.mjs"
        subprocess.run(["node", tool, args.wasm, args.dist, Path(temp) / "cases.json", Path(temp) / "out.json"], check=True)
        results = json.loads((Path(temp) / "out.json").read_text(encoding="utf-8"))

    centers = [c["center"] for c in cases]
    events = defaultdict(list)
    with concurrent.futures.ProcessPoolExecutor(args.jobs) as ex:
        tasks = [(str(p), centers) for p in zips]
        for found in ex.map(near, tasks):
            for k, rows in found.items():
                events[k] += rows

    compared = total = wrong = 0
    for k, (case, result) in enumerate(zip(cases, results)):
        rows = [e for _, e in events[k]]
        total += len(rows)
        for f, got in zip(case["filters"], result["answers"]):
            want = expect(case["center"], rows, f)
            summary = got["summary"]
            summary["cells"] = [[c[n] for n in ("row", "column", "count", "dead", "injured")] for c in summary["cells"]]
            summary["accidents"] = sorted(got["accidents"])
            compared += 1
            bad = [n for n in want if want[n] != summary[n]]
            if bad:
                wrong += 1
                print("不符", picked[k]["properties"]["name"], f, bad, [(want[n], summary[n]) for n in bad[:1]] if bad[0] in ("count", "dead", "injured") else "")
    edge = min((RADIUS - d for rows in events.values() for d, _ in rows), default=math.nan)
    counts = sorted(len(events[k]) for k in range(len(cases)))
    size = sorted(r["traffic"]["bytes"] for r in results[1:])
    print(f"種子 {args.seed}、學校 {len(cases)} 所、查詢 {compared} 次、圓內事故合計 {total}（每所中位 {counts[len(counts) // 2]}、最多 {counts[-1]}）")
    print(f"離 500 m 邊界最近的一筆在內側 {edge * 1000:.3f} mm")
    print(f"每次查詢下載（索引已載入）中位 {size[len(size) // 2] / 1000:.1f} KB、最大 {size[-1] / 1000:.1f} KB")
    print(f"不符 {wrong}")
    raise SystemExit(wrong > 0)


if __name__ == "__main__":
    main()
