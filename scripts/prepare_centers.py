#!/usr/bin/env python3
"""讀 data/raw 的圖資（只在記憶體裡解 zip），做出界檢查與查詢圓心。

用法：python3 -I scripts/prepare_centers.py <data/raw> <data/out> <tm2_inverse 執行檔>

下載來的檔案當不可信資料：只解析 .shp／.dbf／.prj／CSV，不執行、不解壓到磁碟。
輸出 centers.json（school／data／uniform 三組圓心）與 geo_report.json。
"""

import collections
import csv
import io
import json
import random
import re
import struct
import subprocess
import sys
import zipfile
from pathlib import Path

import numpy as np

sys.stdout.reconfigure(encoding="utf-8")
SEED = 20270101
EVENT = np.dtype([("lon", "<f8"), ("lat", "<f8"), ("date", "<i4"), ("time", "<i4"), ("cls", "<i4"), ("dead", "<i4"), ("inj", "<i4")])


def read_layer(path: Path) -> dict:
    """回傳 prj、屬性列與幾何（點是 (x, y)，面是環的清單）。"""
    with zipfile.ZipFile(path) as z:
        # 一個 zip 可能附第二個小圖層（鄉鎮、村里界附的三和村補充圖），只讀 .shp 最大的那個。
        stem = max((i for i in z.infolist() if i.filename.lower().endswith(".shp")), key=lambda i: i.file_size).filename[:-4]
        names = {n.rsplit(".", 1)[1].lower(): n for n in z.namelist() if n.rsplit(".", 1)[0] == stem}
        prj = z.read(names["prj"]).decode("utf-8", "replace")
        encoding = z.read(names["cpg"]).decode().strip()
        shp, shx, dbf = (z.read(names[k]) for k in ("shp", "shx", "dbf"))
    count, header_len, record_len = struct.unpack("<IHH", dbf[4:12])
    fields, o = [], 32
    while dbf[o] != 13:
        fields.append((dbf[o : o + 11].split(b"\0")[0].decode("ascii", "replace"), dbf[o + 16]))
        o += 32
    rows = []
    for i in range(count):
        record, k, row = dbf[header_len + i * record_len :], 1, {}
        for name, length in fields:
            row[name] = record[k : k + length].decode(encoding, "replace").strip()
            k += length
        rows.append(row)
    shapes = []
    # 用 .shx 的位移取記錄：臺鐵那份 .shp 的記錄長度欄比實際少 8 bytes，照順序讀會錯位。
    for entry in range(100, len(shx), 8):
        o, words = struct.unpack(">2I", shx[entry : entry + 8])
        body = shp[o * 2 + 8 : o * 2 + 8 + words * 2]
        kind = struct.unpack("<i", body[:4])[0]
        if kind in (1, 11, 21):
            shapes.append(struct.unpack("<2d", body[4:20]))
        elif kind in (5, 15, 25):
            parts, points = struct.unpack("<2i", body[36:44])
            starts = [*struct.unpack(f"<{parts}i", body[44 : 44 + 4 * parts]), points]
            xy = np.frombuffer(body, "<f8", points * 2, 44 + 4 * parts).reshape(-1, 2)
            shapes.append([xy[a:b] for a, b in zip(starts, starts[1:])])
        else:
            shapes.append(None)
    assert len(shapes) == len(rows), path.name
    return {"prj": prj, "rows": rows, "shapes": shapes}


def to_lonlat(points, tool: str, zone: int = 121) -> np.ndarray:
    text = "".join(f"{x!r} {y!r}\n" for x, y in points)
    done = subprocess.run([tool, str(zone)], input=text, capture_output=True, text=True, check=True)
    return np.array([line.split() for line in done.stdout.splitlines()], dtype=float)


def require_tm2(layer: dict, zone: int = 121) -> None:
    prj = layer["prj"]
    for key, value in (("central_meridian", float(zone)), ("false_easting", 250000.0), ("scale_factor", 0.9999)):
        m = re.search(rf'PARAMETER\["{key}",([\d.]+)\]', prj, re.I)
        assert m and float(m[1]) == value, prj


def edges_of(rings) -> np.ndarray:
    return np.concatenate([np.hstack([r[:-1], r[1:]]) for r in rings])


def inside(x: np.ndarray, y: np.ndarray, edges: np.ndarray) -> np.ndarray:
    """even-odd 射線法；點先依 y 排序，每條邊只看落在它 y 範圍的點。"""
    order = np.argsort(y)
    sx, sy = x[order], y[order]
    parity = np.zeros(len(x), dtype=bool)
    lo = np.searchsorted(sy, np.minimum(edges[:, 1], edges[:, 3]), "left")
    hi = np.searchsorted(sy, np.maximum(edges[:, 1], edges[:, 3]), "left")
    for i in np.nonzero(hi > lo)[0]:
        x1, y1, x2, y2 = edges[i]
        s = slice(lo[i], hi[i])
        parity[s] ^= sx[s] < (x2 - x1) * (sy[s] - y1) / (y2 - y1) + x1
    out = np.empty(len(x), dtype=bool)
    out[order] = parity
    return out


def edge_distance_m(lon: float, lat: float, edges: np.ndarray) -> float:
    """點到最近界線的距離（局部平面近似）。"""
    kx, ky = 111_320.0 * np.cos(np.radians(lat)), 110_600.0
    ax, ay = (edges[:, 0] - lon) * kx, (edges[:, 1] - lat) * ky
    dx, dy = (edges[:, 2] - edges[:, 0]) * kx, (edges[:, 3] - edges[:, 1]) * ky
    t = np.clip(-(ax * dx + ay * dy) / np.maximum(dx * dx + dy * dy, 1e-12), 0, 1)
    return float(np.sqrt(((ax + t * dx) ** 2 + (ay + t * dy) ** 2).min()))


def representative(rings) -> tuple[float, float]:
    """面積最大那個環的形心；不在面內就取同一緯線上最寬內部線段的中點。"""
    def area(r):
        x, y = r[:, 0] - r[0, 0], r[:, 1] - r[0, 1]
        return float((x[:-1] * y[1:] - x[1:] * y[:-1]).sum()) / 2

    ring = max(rings, key=lambda r: abs(area(r)))
    x0, y0 = ring[0]
    x, y = ring[:, 0] - x0, ring[:, 1] - y0
    cross = x[:-1] * y[1:] - x[1:] * y[:-1]
    a = cross.sum() / 2
    cx = x0 + ((x[:-1] + x[1:]) * cross).sum() / (6 * a)
    cy = y0 + ((y[:-1] + y[1:]) * cross).sum() / (6 * a)
    edges = edges_of(rings)
    if inside(np.array([cx]), np.array([cy]), edges)[0]:
        return float(cx), float(cy)
    e = edges[(edges[:, 1] > cy) != (edges[:, 3] > cy)]
    xs = np.sort(e[:, 0] + (cy - e[:, 1]) * (e[:, 2] - e[:, 0]) / (e[:, 3] - e[:, 1]))
    widths = xs[1::2] - xs[0::2]
    i = int(np.argmax(widths)) * 2
    return float((xs[i] + xs[i + 1]) / 2), float(cy)


def norm(name: str) -> str:
    s = re.sub(r"\s", "", name).replace("臺", "台").replace("（", "(").replace("）", ")")
    # 只收系統性的寫法差異：九年一貫、實驗小學的兩套簡稱。
    for old, new in (("國民中小學", "國中小"), ("國(中)小", "國中小"), ("國民小學", "國小"), ("實驗小學", "實小"), ("實驗國小", "實小")):
        s = s.replace(old, new)
    return s


def core(name: str, county: str, districts: set[str]) -> tuple[str, str | None]:
    """學校全名 → (去掉縣市、鄉鎮區、設立別的名稱, 名稱裡寫的鄉鎮區)。"""
    s = norm(name)
    district = None
    for _ in range(3):
        s = re.sub(r"^(國立|市立|縣立|鄉立|鎮立|區立|公立|私立)", "", s)
        # 「新北市立○○」是縣市名加「立」；剩下的名稱夠長才去掉「立」，免得切到「立人」。
        if s.startswith(county + "立") and len(s) - len(county) - 1 > 3:
            s = s[len(county) + 1 :]
        elif s.startswith(county):
            s = s[len(county) :]
        for d in districts:
            if s.startswith(d) and len(s) - len(d) > 3:
                district, s = d, s[len(d) :]
                break
    return s, district


def main() -> None:
    raw, out, tool = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3]
    report: dict = {}

    counties = read_layer(raw / "counties" / "counties_1140318.zip")
    county_edges = [edges_of(s) for s in counties["shapes"]]
    county_names = [norm(r["COUNTYNAME"]) for r in counties["rows"]]
    all_edges = np.concatenate(county_edges)

    def county_of(lonlat: np.ndarray) -> list[str | None]:
        found: list[str | None] = [None] * len(lonlat)
        for name, edges in zip(county_names, county_edges):
            for i in np.nonzero(inside(lonlat[:, 0], lonlat[:, 1], edges))[0]:
                found[i] = name
        return found

    # 事故點出界
    events = np.fromfile(out / "events.bin", EVENT)
    within = inside(events["lon"], events["lat"], all_edges)
    outside = np.nonzero(~within)[0]
    unique = {(events["lon"][i], events["lat"][i]) for i in outside}
    distance = {p: edge_distance_m(*p, all_edges) for p in unique}
    buckets = collections.Counter()
    for i in outside:
        d = distance[(events["lon"][i], events["lat"][i])]
        buckets["100 m 內" if d <= 100 else "100 m–1 km" if d <= 1000 else "超過 1 km"] += 1
    years = collections.Counter(int(events["date"][i]) // 10000 for i in outside)
    report["accidents_outside_counties"] = {
        "total_checked": len(events),
        "outside": len(outside),
        "by_distance": dict(buckets),
        "by_year": dict(sorted(years.items())),
    }
    offshore = {}
    for name, edges in zip(county_names, county_edges):
        if name in ("澎湖縣", "金門縣", "連江縣"):
            offshore[name] = int(inside(events["lon"], events["lat"], edges).sum())
    report["accidents_offshore"] = offshore

    # 車站
    stations = {}
    for key, path in (("高鐵", "hsr/hsr_1101208.zip"), ("臺鐵", "tra/tra.zip"), ("捷運", "metro/metro.zip")):
        layer = read_layer(raw / path)
        require_tm2(layer)
        lonlat = to_lonlat(layer["shapes"], tool)
        ok = inside(lonlat[:, 0], lonlat[:, 1], all_edges)
        stations[key] = {
            "records": len(layer["rows"]),
            "outside": [
                {"name": layer["rows"][i].get("MARKNAME1"), "distance_m": round(edge_distance_m(*lonlat[i], all_edges))}
                for i in np.nonzero(~ok)[0]
            ],
            "exits": sum("出入口" in r.get("MARKNAME1", "") for r in layer["rows"]),
            "prj": layer["prj"].split('"')[1],
        }
    report["stations"] = stations

    # 學校
    schools = read_layer(raw / "schools-121" / "schools_121_1151110.zip")
    require_tm2(schools)
    points = to_lonlat([representative(s) for s in schools["shapes"]], tool)
    where = county_of(points)
    text = (raw / "elementary-115" / "e1_new.csv").read_text(encoding="utf-8-sig")
    listing = list(csv.DictReader(io.StringIO(text)))
    districts: dict[str, set[str]] = collections.defaultdict(set)
    parsed = []
    for row in listing:
        county = norm(re.sub(r"^\[\d+\]", "", row["縣市名稱"]))
        address = norm(re.sub(r"^\[\d+\]", "", row["地址"])).removeprefix(county)
        m = re.match(r"(.{1,3}?區|.{1,3}?[鄉鎮市])", address)
        district = m[1] if m else None
        if district:
            districts[county].add(district)
        parsed.append((county, district, row["學校名稱"]))
    polygons: dict[tuple[str, str], list[tuple[int, str | None]]] = collections.defaultdict(list)
    for i, (row, county) in enumerate(zip(schools["rows"], where)):
        if county:
            name, district = core(row["BLOCKNAME"], county, districts[county])
            polygons[(county, name)].append((i, district))
    keys = collections.Counter((c, core(n, c, districts[c])[0]) for c, _, n in parsed)

    def size(i: int) -> float:
        return sum(float(np.ptp(r[:, 0]) * np.ptp(r[:, 1])) for r in schools["shapes"][i])

    matched, unmatched, ambiguous, multi = [], [], [], 0
    used: set[int] = set()
    for county, district, full in parsed:
        key = (county, core(full, county, districts[county])[0])
        candidates = polygons.get(key, [])
        if keys[key] > 1:
            # 同縣同名：只認名稱裡寫了同一鄉鎮區的多邊形。
            candidates = [c for c in candidates if c[1] == district]
        else:
            candidates = [c for c in candidates if c[1] in (None, district)] or candidates
        label = f"{county}{district or ''} {full}"
        if not candidates:
            (ambiguous if keys[key] > 1 and polygons.get(key) else unmatched).append(label)
            continue
        multi += len(candidates) > 1
        best = max(candidates, key=lambda c: size(c[0]))[0]
        assert best not in used, f"一個多邊形配到兩所學校：{label}"
        used.add(best)
        matched.append((label, points[best]))
    zone119 = {"澎湖縣", "金門縣"}
    report["schools"] = {
        "polygons": len(schools["rows"]),
        "polygons_outside_counties": sum(c is None for c in where),
        "polygon_counties_with_none": sorted(set(county_names) - set(where)),
        "listing": len(listing),
        "matched": len(matched),
        "matched_with_several_polygons": multi,
        "same_name_unresolved": ambiguous,
        "unmatched": len(unmatched),
        "unmatched_in_119_zone": sum(u.startswith(tuple(zone119)) for u in unmatched),
        "unmatched_names": unmatched,
        "same_name_groups_in_county": sum(v > 1 for v in keys.values()),
    }

    rng = random.Random(SEED)
    school = [[float(x), float(y)] for _, (x, y) in matched]
    rng.shuffle(school)
    data = [[float(events["lon"][i]), float(events["lat"][i])] for i in rng.sample(range(len(events)), 100)]
    uniform = [[rng.uniform(120.0, 122.0), rng.uniform(21.9, 25.3)] for _ in range(100)]
    (out / "centers.json").write_text(json.dumps({"school": school, "data": data, "uniform": uniform}), encoding="utf-8")
    (out / "geo_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
    brief = json.loads(json.dumps(report))
    brief["schools"]["unmatched_names"] = brief["schools"]["unmatched_names"][:40]
    brief["schools"]["same_name_unresolved"] = [len(ambiguous), *ambiguous[:10]]
    print(json.dumps(brief, ensure_ascii=False))


if __name__ == "__main__":
    main()
