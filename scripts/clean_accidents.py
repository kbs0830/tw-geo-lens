#!/usr/bin/env python3
"""把警政署年度傷亡事故 ZIP（一列一位當事者）合併成事故點位。只讀 ZIP、不解壓到磁碟。

用法：python3 scripts/clean_accidents.py <zip 根目錄（底下 y107/a107.zip…）> <輸出目錄> [--jobs 4]

輸出：events.bin（每筆 36 bytes：lon f64、lat f64、date i32、time i32、class i32、dead i32、injured i32，
little-endian）與 clean_report.json（各年筆數）。只保留這些欄位，不帶當事者屬性與地點文字。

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
RECORD = struct.Struct("<ddiiiii")
NEEDED = ("發生日期", "發生時間", "發生地點", "事故類別名稱", "死亡受傷人數", "經度", "緯度")


def one_year(task: tuple[int, str]) -> tuple[int, bytes, dict]:
    roc, path = task
    seen: dict[tuple, tuple] = {}
    rows = non_data = bad_casualty = 0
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
                    date, time, place, cls, casualty, lon, lat = (row[i] for i in col)
                    if cls not in ("A1", "A2") or not date.isdigit():
                        non_data += 1
                        continue
                    rows += 1
                    key = (date, time, place, lon, lat, cls)
                    if key not in seen:
                        seen[key] = casualty
    out = bytearray()
    missing = outside = 0
    for (date, time, _place, lon, lat, cls), casualty in seen.items():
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
        out += RECORD.pack(x, y, int(date), int(time or 0), int(cls[1]), dead, injured)
    report = {
        "year": roc + 1911,
        "party_rows": rows,
        "non_data_rows": non_data,
        "accidents": len(seen),
        "coord_missing": missing,
        "coord_outside": outside,
        "kept": len(out) // RECORD.size,
        "casualty_unparsed": bad_casualty,
    }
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
