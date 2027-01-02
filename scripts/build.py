#!/usr/bin/env python3
"""單一入口：本機來源檔 → 事故 GeoParquet＋索引、學校點、車站點、行政界線 PMTiles 與三份中繼資料。

用法：python3 scripts/build.py --raw data/raw --accidents <事故 ZIP 根目錄> [--out data/out/build]

不連網下載任何東西（cargo 以 --locked 編譯本倉庫的程式）。產物在 <out>/dist，中間檔在 <out>/work。
產物裡沒有執行當下的時間；抓取時間與雜湊只取自來源清單（pipeline/sources.json），沒記錄就是 null。
"""

import argparse
import collections
import hashlib
import json
import os
import subprocess
import sys
import time
from contextlib import contextmanager
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import numpy as np

import tiles
from prepare_centers import edges_of, inside, read_layer, representative, require_tm2, to_lonlat

REPO = Path(__file__).resolve().parent.parent
HALF = max(1, (os.cpu_count() or 2) // 2)
PARQUET = "accidents-{}.parquet"
OVERVIEW = "accidents-overview.bin"
BOUNDARIES = "taiwan-admin.pmtiles"
STATIONS = ("hsr", "tra", "metro")
# 學校範圍圖的兩個分帶：來源 id → 中央經線。
SCHOOLS = {"schools": 121, "schools-119": 119}
# 圖層名稱（也是來源 id）、屬性欄、最小縮放層級；都做到 --max-zoom。
BOUNDARY_LAYERS = (
    ("counties", ("COUNTYNAME", "COUNTYENG", "COUNTYCODE"), 4),
    ("towns", ("COUNTYNAME", "TOWNNAME", "TOWNENG", "TOWNCODE"), 7),
    ("villages", ("COUNTYNAME", "TOWNNAME", "VILLNAME", "VILLCODE"), 10),
)


@contextmanager
def step(name: str):
    start = time.perf_counter()
    yield
    print(f"[{name}] {time.perf_counter() - start:.1f} s", flush=True)


def sha256(path: Path) -> str:
    with open(path, "rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def run(*cmd) -> None:
    subprocess.run([str(c) for c in cmd], check=True, cwd=REPO)


def write_json(path: Path, value, indent: int | None = 1) -> None:
    text = json.dumps(value, ensure_ascii=False, indent=indent, separators=None if indent else (",", ":"))
    path.write_bytes((text + "\n").encode("utf-8"))


def check_sources(manifest: dict, roots: dict[str, Path]) -> dict[str, dict]:
    """讀來源檔算雜湊；清單有記雜湊而對不上就停。"""
    found = {}
    for s in manifest["sources"]:
        path = roots[s["root"]] / s["path"]
        if not path.is_file():
            raise SystemExit(f"缺來源檔：{s['root']}/{s['path']}")
        digest = sha256(path)
        if s["sha256"] and digest != s["sha256"]:
            raise SystemExit(f"來源雜湊不符：{s['id']}\n  清單 {s['sha256']}\n  實際 {digest}")
        found[s["id"]] = {**s, "sha256": digest, "bytes": path.stat().st_size, "file": path}
    return found


def point_collection(path: Path, features: list[tuple[float, float, dict]]) -> int:
    write_json(
        path,
        {
            "type": "FeatureCollection",
            "features": [
                {"type": "Feature", "geometry": {"type": "Point", "coordinates": [round(float(x), 7), round(float(y), 7)]}, "properties": p}
                for x, y, p in features
            ],
        },
        indent=None,
    )
    return len(features)


def boundary_layer(source: dict) -> dict:
    layer = read_layer(source["file"])
    if not layer["prj"].lstrip().startswith("GEOGCS") or "TWD97" not in layer["prj"]:
        raise SystemExit(f"{source['id']} 界線不是 TWD97 經緯度")
    return layer


def boundary_features(layer: dict, wanted: tuple[str, ...]) -> tuple[list, list[str], int]:
    """回傳 (features, 屬性欄, 找不到所屬外環而丟掉的內環數)。"""
    fields = [f for f in wanted if f in layer["rows"][0]]
    features, orphans = [], 0
    for row, shape in zip(layer["rows"], layer["shapes"]):
        rings = [(r, tiles.mercator(r)) for r in shape]
        outers = [(edges_of([r]), m, []) for r, m in rings if tiles.area2(m) > 0 and len(r) > 1]
        for r, m in rings:
            if tiles.area2(m) > 0:
                continue
            # 內環可能和外環相切，多試幾個頂點。
            probe = r[:: max(1, len(r) // 8)]
            owner = max(outers, key=lambda o: int(inside(probe[:, 0], probe[:, 1], o[0]).sum()), default=None)
            if owner and inside(probe[:, 0], probe[:, 1], owner[0]).any():
                owner[2].append(m)
            else:
                orphans += 1
        features.append(({f: row[f] for f in fields}, [(m, holes) for _, m, holes in outers]))
    return features, fields, orphans


def schools(sources: dict, counties: dict, tool: Path) -> tuple[list, dict]:
    features, counts = [], {}
    for key, zone in SCHOOLS.items():
        layer = read_layer(sources[key]["file"])
        require_tm2(layer, zone)
        points = to_lonlat([representative(s) for s in layer["shapes"]], tool, zone)
        county = [None] * len(points)
        for row, shape in zip(counties["rows"], counties["shapes"]):
            for i in np.nonzero(inside(points[:, 0], points[:, 1], edges_of(shape)))[0]:
                county[i] = row["COUNTYNAME"]
        counts[key] = len(points)
        features += [(x, y, {"name": row["BLOCKNAME"], "county": c}) for (x, y), row, c in zip(points, layer["rows"], county)]
    return features, counts


def stations(sources: dict, tool: Path) -> tuple[list, dict]:
    features, counts = [], {}
    for kind in STATIONS:
        layer = read_layer(sources[kind]["file"])
        require_tm2(layer)
        counts[kind] = len(layer["rows"])
        for (x, y), row in zip(to_lonlat(layer["shapes"], tool), layer["rows"]):
            name = row.get("MARKNAME1", "")
            features.append((x, y, {"kind": kind, "name": name, "exit": "出入口" in name}))
    return features, counts


def croissant(manifest: dict, outputs: list[dict]) -> dict:
    # @context 取自 Croissant 1.0 官方範例。
    vocab = ("column", "examples", "extract", "field", "fileProperty", "fileObject", "fileSet", "format", "includes",
             "isLiveDataset", "jsonPath", "key", "md5", "parentField", "path", "recordSet", "references", "regex",
             "repeated", "replace", "separator", "source", "subField", "transform")  # fmt: skip
    context = {"@language": "en", "@vocab": "https://schema.org/", "citeAs": "cr:citeAs", "conformsTo": "dct:conformsTo",
               "cr": "http://mlcommons.org/croissant/", "rai": "http://mlcommons.org/croissant/RAI/",
               "dct": "http://purl.org/dc/terms/", "sc": "https://schema.org/", "wd": "https://www.wikidata.org/wiki/",
               "data": {"@id": "cr:data", "@type": "@json"}, "dataType": {"@id": "cr:dataType", "@type": "@vocab"}}  # fmt: skip
    context.update({k: f"cr:{k}" for k in vocab})
    context["examples"] = {"@id": "cr:examples", "@type": "@json"}
    parquet = next(o for o in outputs if o["name"] == "accidents")
    columns = ("date", "time", "class", "dead", "injured", "kind", "parties")
    described = manifest["columns"]
    return {
        "@context": context,
        "@type": "sc:Dataset",
        "conformsTo": "http://mlcommons.org/croissant/1.0",
        **{k: manifest["dataset"][k] for k in ("name", "description", "url", "version", "datePublished")},
        "license": manifest["license"]["url"],
        "creator": {"@type": "sc:Person", **manifest["dataset"]["creator"]},
        "citeAs": manifest["dataset"]["url"],
        "distribution": [
            {
                "@type": "cr:FileObject",
                "@id": o["file"],
                "name": o["file"],
                "contentUrl": o["file"],
                "contentSize": f"{o['bytes']} B",
                "encodingFormat": o["mediatype"],
                "sha256": o["sha256"],
            }
            for o in outputs
        ],
        "recordSet": [
            {
                "@type": "cr:RecordSet",
                "@id": "accidents",
                "name": "accidents",
                "field": [
                    {
                        "@type": "cr:Field",
                        "@id": f"accidents/{c}",
                        "name": c,
                        "description": described[c],
                        "dataType": "sc:Integer",
                        "source": {"fileObject": {"@id": parquet["file"]}, "extract": {"column": c}},
                    }
                    for c in columns
                ],
            }
        ],
    }


def datapackage(manifest: dict, outputs: list[dict]) -> dict:
    licence = manifest["license"]
    return {
        "$schema": "https://datapackage.org/profiles/2.0/datapackage.json",
        "name": manifest["dataset"]["name"],
        "title": manifest["dataset"]["title"],
        "description": manifest["dataset"]["description"],
        "version": manifest["dataset"]["version"],
        "licenses": [{"name": licence["id"], "path": licence["url"], "title": licence["title"]}],
        "sources": [{"title": s["title"], "path": s["url"]} for s in manifest["sources"]],
        "resources": [
            {
                "name": o["name"],
                "path": o["file"],
                "format": o["file"].rsplit(".", 1)[-1],
                "mediatype": o["mediatype"],
                "bytes": o["bytes"],
                "hash": f"sha256:{o['sha256']}",
            }
            for o in outputs
        ],
    }


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--raw", type=Path, default=REPO / "data" / "raw", help="圖資根目錄")
    ap.add_argument("--accidents", type=Path, required=True, help="事故 ZIP 根目錄（y107/a107.zip…）")
    ap.add_argument("--out", type=Path, default=REPO / "data" / "out" / "build")
    ap.add_argument("--sources", type=Path, default=REPO / "pipeline" / "sources.json")
    ap.add_argument("--group-size", type=int, default=1024, help="每個 row group 筆數")
    ap.add_argument("--max-zoom", type=int, default=12, help="界線 PMTiles 的最大縮放層級（10 以上）")
    ap.add_argument("--queries", type=int, default=200, help="剪枝查詢對照全表掃描的次數")
    ap.add_argument("--jobs", type=int, default=min(6, HALF), help="平行數，上限為邏輯核心的一半")
    ap.add_argument("--bin-dir", type=Path, help="已編好的 Rust 執行檔資料夾；不給就用 cargo 編")
    args = ap.parse_args()
    if args.max_zoom < BOUNDARY_LAYERS[-1][2]:
        ap.error(f"--max-zoom 不能小於 {BOUNDARY_LAYERS[-1][2]}")
    jobs = max(1, min(args.jobs, HALF))
    raw, accidents, out = (p.resolve() for p in (args.raw, args.accidents, args.out))
    if out.is_relative_to(raw) or out.is_relative_to(accidents):
        ap.error("輸出目錄不可以在輸入資料夾裡")

    manifest = json.loads(args.sources.read_text(encoding="utf-8"))
    bin_dir = args.bin_dir
    if not bin_dir:
        with step("cargo build"):
            run("cargo", "build", "--release", "--locked", "-j", jobs, "-p", "tw-geo-core", "-p", "tw-geo-query", "--bins")
        bin_dir = REPO / os.environ.get("CARGO_TARGET_DIR", "target") / "release"
    tool = lambda name: bin_dir.resolve() / (name + (".exe" if os.name == "nt" else ""))

    with step("來源雜湊"):
        sources = check_sources(manifest, {"raw": raw, "accidents": accidents})
    work, dist = out / "work", out / "dist"
    work.mkdir(parents=True, exist_ok=True)
    dist.mkdir(parents=True, exist_ok=True)

    parquet = PARQUET.format(args.group_size)
    index = parquet.replace(".parquet", ".idx")
    records: dict[str, int] = {}

    with step("事故清理"):
        run(sys.executable, REPO / "scripts" / "clean_accidents.py", accidents, work, "--jobs", jobs)
        clean = json.loads((work / "clean_report.json").read_text(encoding="utf-8"))
        records[parquet] = records[OVERVIEW] = clean["total"]["kept"]
    with step("GeoParquet＋索引"):
        run(tool("write_geoparquet"), work / "events.bin", dist, args.group_size)
    with step("剪枝查詢對照全表掃描"):
        run(tool("verify_query"), dist / parquet, dist / index, work / "events.bin", args.group_size, args.queries)

    with step("學校與車站"):
        counties = boundary_layer(sources["counties"])
        tm2 = tool("tm2_inverse")
        school_points, per_zone = schools(sources, counties, tm2)
        records["schools.geojson"] = point_collection(dist / "schools.geojson", school_points)
        points, per_station = stations(sources, tm2)
        records["stations.geojson"] = point_collection(dist / "stations.geojson", points)
    with step("行政界線 PMTiles"):
        layers, boundaries = [], {}
        for name, wanted, min_zoom in BOUNDARY_LAYERS:
            layer = counties if name == "counties" else boundary_layer(sources[name])
            features, fields, orphans = boundary_features(layer, wanted)
            layers.append((name, features, fields, range(min_zoom, args.max_zoom + 1)))
            boundaries[name] = {"features": len(features), "min_zoom": min_zoom, "max_zoom": args.max_zoom, "holes_without_outer": orphans}
            print(f"{name}\t{boundaries[name]}")
        credit = "; ".join(line for name in boundaries for line in sources[name]["attribution"])
        records[BOUNDARIES] = tiles.write_pmtiles(dist / BOUNDARIES, layers, credit, jobs)

    with step("中繼資料"):
        outputs = [
            {"name": name, "file": file, "mediatype": mediatype, "records": records.get(file), "bytes": (dist / file).stat().st_size, "sha256": sha256(dist / file)}
            for name, file, mediatype in (
                ("accidents", parquet, "application/vnd.apache.parquet"),
                ("accidents-index", index, "application/octet-stream"),
                ("accidents-overview", OVERVIEW, "application/octet-stream"),
                ("schools", "schools.geojson", "application/geo+json"),
                ("stations", "stations.geojson", "application/geo+json"),
                ("taiwan-admin", BOUNDARIES, "application/vnd.pmtiles"),
            )
        ]
        counts: collections.Counter = collections.Counter(per_station)
        counts.update(per_zone)
        counts.update({f"accidents-{y['year'] - 1911}": y["kept"] for y in clean["years"]})
        counts.update({name: b["features"] for name, b in boundaries.items()})
        keys = ("id", "title", "publisher", "url", "retrieved", "sha256", "bytes", "attribution")
        provenance = {
            "license": manifest["license"],
            "attribution": [line for s in sources.values() for line in s["attribution"]] + manifest["license"]["statement"],
            "parameters": {"row_group_size": args.group_size, "simplify_tile_units": tiles.TOLERANCE},
            "boundary_layers": boundaries,
            "sources": [{**{k: s[k] for k in keys}, "records": counts[s["id"]]} for s in sources.values()],
            "accident_cleaning": clean,
            "outputs": [{**o, "records_unit": "tiles" if o["file"] == BOUNDARIES else "records"} for o in outputs],
            "not_included": manifest["not_included"],
        }
        write_json(dist / "provenance.json", provenance)
        write_json(dist / "croissant.json", croissant(manifest, outputs))
        write_json(dist / "datapackage.json", datapackage(manifest, outputs))

    for path in sorted(dist.iterdir()):
        print(f"{sha256(path)}  {path.stat().st_size:>11}  {path.name}")


if __name__ == "__main__":
    main()
