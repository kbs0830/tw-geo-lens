#!/usr/bin/env python3
"""用合成資料產出一套網站資料，讓沒有真資料的地方（CI）也能跑瀏覽器測試。

python3 tests/synthetic_site.py [輸出資料夾，預設 data/out/synthetic]
GEO_DATA=data/out/synthetic/build/dist node web/tests/e2e.mjs <playwright 套件資料夾>
"""

import shutil
import subprocess
import sys
from pathlib import Path

import fixture

PER_YEAR = 800


def main() -> None:
    root = Path(sys.argv[1] if len(sys.argv) > 1 else fixture.REPO / "data" / "out" / "synthetic").resolve()
    shutil.rmtree(root / "build", ignore_errors=True)
    fixture.make(root, per_year=PER_YEAR, small=True)
    subprocess.run([sys.executable, str(fixture.REPO / "scripts" / "build.py"), "--raw", str(root / "raw"), "--accidents", str(root / "accidents"),
                    "--sources", str(root / "sources.json"), "--out", str(root / "build"), "--jobs", "4"], check=True)  # fmt: skip


if __name__ == "__main__":
    main()
