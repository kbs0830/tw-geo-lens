"""合成來源檔（全部是造出來的，不取自任何真資料）：事故 ZIP 八年、兩個縣市、幾所學校與車站。"""

import csv
import hashlib
import io
import json
import random
import struct
import zipfile
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
YEARS = range(107, 115)
PER_YEAR = 80
GEOGRAPHIC = 'GEOGCS["GCS_TWD97",DATUM["D_TWD_1997"]]'
TM2 = 'PROJCS["TWD97_TM2_121",PARAMETER["False_Easting",250000.0],PARAMETER["Central_Meridian",121.0],PARAMETER["Scale_Factor",0.9999]]'


def add(z: zipfile.ZipFile, name: str, data: bytes) -> None:
    info = zipfile.ZipInfo(name, (2027, 1, 1, 0, 0, 0))
    info.compress_type = zipfile.ZIP_DEFLATED
    z.writestr(info, data)


def shape_zip(path: Path, prj: str, fields: list[str], records: list[tuple[dict, object]], stem: str = "layer", append: bool = False) -> None:
    """records：(屬性, 點 (x, y) 或環清單)。"""
    shp, shx = bytearray(100), bytearray(100)
    for i, (_, shape) in enumerate(records, 1):
        if isinstance(shape, tuple):
            body = struct.pack("<i2d", 1, *shape)
        else:
            points = [p for ring in shape for p in ring]
            starts = [sum(len(r) for r in shape[:k]) for k in range(len(shape))]
            xs, ys = zip(*points)
            body = struct.pack("<i4d2i", 5, min(xs), min(ys), max(xs), max(ys), len(shape), len(points))
            body += struct.pack(f"<{len(starts)}i", *starts) + b"".join(struct.pack("<2d", *p) for p in points)
        shx += struct.pack(">2I", len(shp) // 2, len(body) // 2)
        shp += struct.pack(">2I", i, len(body) // 2) + body
    width = 30
    header = struct.pack("<4BIHH20x", 3, 127, 1, 1, len(records), 33 + 32 * len(fields), 1 + width * len(fields))
    dbf = header + b"".join(struct.pack("<11sc4xBB14x", f.encode(), b"C", width, 0) for f in fields) + b"\r"
    for row, _ in records:
        dbf += b" " + b"".join(row[f].encode().ljust(width) for f in fields)
    path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(path, "a" if append else "w") as z:
        for ext, data in (("shp", bytes(shp)), ("shx", bytes(shx)), ("dbf", dbf), ("prj", prj.encode()), ("cpg", b"UTF-8")):
            add(z, f"{stem}.{ext}", data)


def square(x0, y0, x1, y1, hole=False) -> list[tuple[float, float]]:
    """SHP 慣例：外環順時針、內環逆時針（y 向上）。"""
    ring = [(x0, y0), (x0, y1), (x1, y1), (x1, y0), (x0, y0)]
    return ring[::-1] if hole else ring


# 瀏覽器測試要一所「事故很少」的學校：在群聚點西邊 10 公里，周邊只放 FEW 件。
SMALL_SCHOOL, FEW, FEW_AT = "合成小校", 3, (120.2027, 22.6436)


def make(root: Path, per_year: int = PER_YEAR, small: bool = False) -> dict:
    """在 root 底下寫 raw/、accidents/、sources.json，回傳來源清單。

    預設值是管線測試用的；瀏覽器測試（tests/synthetic_site.py）調高件數並加 SMALL_SCHOOL。
    """
    rng = random.Random(20270101)
    for year in YEARS:
        text = io.StringIO()
        w = csv.writer(text, lineterminator="\n")
        w.writerow(["發生日期", "發生時間", "發生地點", "事故類別名稱", "死亡受傷人數", "經度", "緯度",
                    "事故類型及型態大類別名稱", "當事者區分-類別-大類別名稱-車種", "當事者區分-類別-子類別名稱-車種"])  # fmt: skip
        for i in range(per_year):
            lon, lat = rng.gauss(120.30, 0.01), rng.gauss(22.65, 0.01)
            kind = ("車與車", "人與車", "車輛本身")[i % 3]
            event = [f"{year + 1911}0101", f"{i % 24:02}0000", f"合成路{i}", "A2", f"死亡0;受傷{i % 3 + 1}", f"{lon:.6f}", f"{lat:.6f}"]
            # 一起事故兩位當事者：合併後仍算一起。
            first = [*event, kind, "機車", "普通重型"]
            w.writerows([first, [*event, kind, "人", "行人"]] if i % 10 == 0 else [first])
        if small and year == YEARS[0]:
            lon, lat = FEW_AT
            w.writerows([[f"{year + 1911}0101", f"{i:02}0000", f"合成巷{i}", "A2", "死亡0;受傷1", f"{lon:.6f}", f"{lat:.6f}", "車與車", "機車", "普通重型"] for i in range(FEW)])
        w.writerow(["資料提供日期：合成"])
        path = root / "accidents" / f"y{year}" / f"a{year}.zip"
        path.parent.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(path, "w") as z:
            add(z, "synthetic.csv", text.getvalue().encode("utf-8-sig"))

    raw = root / "raw"
    inner = (120.28, 22.63, 120.32, 22.67)
    shape_zip(
        raw / "counties.zip",
        GEOGRAPHIC,
        ["COUNTYNAME", "COUNTYCODE"],
        [
            ({"COUNTYNAME": "甲縣", "COUNTYCODE": "00001"}, [square(120.15, 22.50, 120.45, 22.80), square(*inner, hole=True)]),
            ({"COUNTYNAME": "乙市", "COUNTYCODE": "00002"}, [square(*inner)]),
        ],
    )
    # 鄉鎮、村里：和縣市同一塊範圍；壓縮檔另附一個小圖層，應該被忽略。
    for name, code, column in (("towns", "TOWNCODE", "TOWNNAME"), ("villages", "VILLCODE", "VILLNAME")):
        fields = ["COUNTYNAME", code, column]
        west = {"COUNTYNAME": "甲縣", code: "1", column: "合成西"}
        east = {"COUNTYNAME": "甲縣", code: "2", column: "合成東"}
        shape_zip(raw / f"{name}.zip", GEOGRAPHIC, fields, [(west, [square(120.15, 22.50, 120.30, 22.80)]), (east, [square(120.30, 22.50, 120.45, 22.80)])])
        extra = [({"COUNTYNAME": "補充", code: "9", column: "補充"}, [square(120.20, 22.55, 120.21, 22.56)])]
        shape_zip(raw / f"{name}.zip", GEOGRAPHIC, fields, extra, stem="extra", append=True)

    e, n = 178_000.0, 2_505_000.0
    shape_zip(
        raw / "schools.zip",
        TM2,
        ["BLOCKNAME"],
        [({"BLOCKNAME": f"合成國小{i}"}, [square(e + i * 900, n, e + i * 900 + 100, n + 80)]) for i in range(3)]
        + ([({"BLOCKNAME": SMALL_SCHOOL}, [square(e - 10_000, n, e - 9_900, n + 80)])] if small else []),
    )
    # 119 分帶：一所澎湖附近的學校。
    e9, n9 = 310_000.0, 2_605_000.0
    shape_zip(raw / "schools-119.zip", TM2.replace("121.0", "119.0"), ["BLOCKNAME"], [({"BLOCKNAME": "合成離島國小"}, [square(e9, n9, e9 + 100, n9 + 80)])])
    for k, kind in enumerate(("hsr", "tra", "metro")):
        records = [({"MARKNAME1": f"{kind}合成站"}, (e + k * 500, n)), ({"MARKNAME1": f"{kind}合成站出入口1"}, (e + k * 500, n + 50))]
        shape_zip(raw / f"{kind}.zip", TM2, ["MARKNAME1"], records)

    manifest = json.loads((REPO / "pipeline" / "sources.json").read_text(encoding="utf-8"))
    for s in manifest["sources"]:
        if s["root"] == "raw":
            s["path"] = f"{s['id']}.zip"
        s["sha256"] = hashlib.sha256((root / s["root"] / s["path"]).read_bytes()).hexdigest()
        s["title"], s["url"], s["attribution"], s["retrieved"] = f"合成 {s['id']}", "https://example.com/synthetic", [f"合成資料 {s['id']}"], None
    (root / "sources.json").write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
    return manifest
