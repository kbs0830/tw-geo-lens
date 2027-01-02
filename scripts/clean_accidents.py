#!/usr/bin/env python3
"""把警政署年度傷亡事故 ZIP（一列一位當事者）合併成事故點位。只讀 ZIP、不解壓到磁碟。

用法：python3 scripts/clean_accidents.py <zip 根目錄（底下 y107/a107.zip…）> <輸出目錄> [--jobs 4]

輸出：events.bin（每筆 44 bytes：lon f64、lat f64，接著 date、time、class、dead、injured、kind、parties 各 i32，
little-endian）與 clean_report.json（各年筆數）。只保留這些欄位，不帶性別、年齡等當事者屬性與地點文字。
kind 是事故類型代碼（KINDS），parties 是這起事故出現過的當事者類別位元和（PARTY_BITS）。

合併鍵：發生日期＋時間＋地點＋經度＋緯度＋事故類別（同一起事故的各當事者列這些欄位相同）。
"""

import argparse
import concurrent.futures
import csv
import io
import json
import math
import re
import struct
import zipfile
from pathlib import Path

YEARS = range(107, 115)
# 台灣本島與澎金馬的粗略外框（不是行政界線多邊形；框內仍可能落在海上）
LON = (118.0, 122.1)
LAT = (21.7, 26.5)
RECORD = struct.Struct("<ddiiiiiii")
NEEDED = ("發生日期", "發生時間", "發生地點", "事故類別名稱", "死亡受傷人數", "經度", "緯度",
          "事故類型及型態大類別名稱", "當事者區分-類別-大類別名稱-車種", "當事者區分-類別-子類別名稱-車種")  # fmt: skip

# 名稱在 112 年中改過一次，新舊都收。0 留給沒填或不認得的。
KINDS = {"人與汽(機)車": 1, "人與車": 1, "車與車": 2, "汽(機)車本身": 3, "車輛本身": 3, "平交道事故": 4}
WALKER, BICYCLE, SLOW, MOTORCYCLE, CAR, HEAVY, OTHER = (1 << k for k in range(7))
# 大類別 → 位元。小客車與小貨車合在一起：112 年中起客貨兩用車從小貨車改列小客車，分開算會出現假的消長。
PARTY_BITS = {
    "機車": MOTORCYCLE,
    "小客車": CAR,
    "小客車(含客、貨兩用)": CAR,
    "小貨車": CAR,
    "小貨車(含客、貨兩用)": CAR,
    "大客車": HEAVY,
    "大貨車": HEAVY,
    "曳引車": HEAVY,
    "全聯結車": HEAVY,
    "半聯結車": HEAVY,
    "特種車": OTHER,
    "軍車": OTHER,
    "其他車": OTHER,
}


def party_bit(major: str, minor: str) -> int | None:
    """一位當事者的類別；乘客、沒填的回 0，不認得的名稱回 None。"""
    if major == "人":
        return WALKER if minor in ("行人", "輔助代步器材") else 0
    if major == "慢車":
        return BICYCLE if minor in ("腳踏自行車", "電動輔助自行車") else SLOW
    return PARTY_BITS.get(major) if major else 0


def one_year(task: tuple[int, str]) -> tuple[int, bytes, dict]:
    roc, path = task
    seen: dict[tuple, list] = {}
    rows = non_data = bad_casualty = 0
    unknown: set[str] = set()
    with zipfile.ZipFile(path) as z:
        for info in z.infolist():
            name = info.filename.lower()
            if not name.endswith(".csv") or name.startswith(("file", "manifest", "schema")):
                continue
            with z.open(info) as raw:
                reader = csv.reader(io.TextIOWrapper(raw, encoding="utf-8-sig", newline=""))
                header = next(reader)
                col = [header.index(k) for k in NEEDED]
                for row in reader:
                    if len(row) <= max(col):
                        non_data += 1
                        continue
                    date, time, place, cls, casualty, lon, lat, kind, major, minor = (row[i] for i in col)
                    if cls not in ("A1", "A2") or not date.isdigit():
                        non_data += 1
                        continue
                    rows += 1
                    key = (date, time, place, lon, lat, cls)
                    bit = party_bit(major, minor)
                    if bit is None or (kind and kind not in KINDS):
                        unknown.add(f"{kind}／{major}／{minor}")
                    # 死傷數與事故類型取檔案裡先出現的那一列。
                    event = seen.setdefault(key, [casualty, KINDS.get(kind, 0), 0])
                    event[2] |= bit or 0
    out = bytearray()
    missing = outside = 0
    kind_missing = 0
    for (date, time, _place, lon, lat, cls), (casualty, kind, parties) in seen.items():
        try:
            x, y = float(lon), float(lat)
            if not (math.isfinite(x) and math.isfinite(y)) or x == 0 or y == 0:
                raise ValueError
        except ValueError:
            missing += 1
            continue
        if not (LON[0] <= x <= LON[1] and LAT[0] <= y <= LAT[1]):
            outside += 1
            continue
        m = re.fullmatch(r"死亡(\d+);受傷(\d+)", casualty.strip())
        dead, injured = (int(m[1]), int(m[2])) if m else (-1, -1)
        bad_casualty += m is None
        out += RECORD.pack(x, y, int(date), int(time or 0), int(cls[1]), dead, injured, kind, parties)
        kind_missing += kind == 0
    report = {
        "year": roc + 1911,
        "party_rows": rows,
        "non_data_rows": non_data,
        "accidents": len(seen),
        "coord_missing": missing,
        "coord_outside": outside,
        "kept": len(out) // RECORD.size,
        "casualty_unparsed": bad_casualty,
        "kind_missing": kind_missing,
    }
    if unknown:
        raise SystemExit(f"{roc} 年有不認得的類別名稱，請補進對照表：{sorted(unknown)[:5]}")
    return roc, bytes(out), report


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("zip_dir", type=Path)
    ap.add_argument("out_dir", type=Path)
    ap.add_argument("--jobs", type=int, default=4)
    args = ap.parse_args()
    if args.out_dir.resolve().is_relative_to(args.zip_dir.resolve()):
        ap.error("輸出目錄不可以在輸入資料夾裡")
    args.out_dir.mkdir(parents=True, exist_ok=True)
    tasks = [(y, str(args.zip_dir / f"y{y}" / f"a{y}.zip")) for y in YEARS]
    reports = []
    with concurrent.futures.ProcessPoolExecutor(args.jobs) as ex, open(args.out_dir / "events.bin", "wb") as f:
        for _roc, blob, report in ex.map(one_year, tasks):
            f.write(blob)
            reports.append(report)
            print(report, flush=True)
    total = {k: sum(r[k] for r in reports) for k in reports[0] if k != "year"}
    print("total", total)
    (args.out_dir / "clean_report.json").write_text(json.dumps({"years": reports, "total": total}, indent=1), encoding="utf-8")


if __name__ == "__main__":
    main()
