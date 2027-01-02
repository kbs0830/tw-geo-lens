"""管線端對端：合成來源跑兩次，比對雜湊、schema、PMTiles 內容；剪枝對照全表掃描由 build.py 內的 verify_query 執行。

python3 -m unittest discover -s tests -v
"""

import gzip
import hashlib
import json
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path[:0] = [str(Path(__file__).resolve().parent), str(Path(__file__).resolve().parent.parent / "scripts")]

import numpy as np

import fixture
import tiles

WASM = fixture.REPO / "target" / "wasm32-unknown-unknown" / "release" / "tw_geo_query.wasm"
FILES = {"accidents-64.parquet", "accidents-64.idx", "accidents-overview.bin", "schools.geojson", "stations.geojson", "taiwan-admin.pmtiles",
         "provenance.json", "croissant.json", "datapackage.json"}  # fmt: skip


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def build(root: Path, out: str, jobs: int) -> subprocess.CompletedProcess:
    cmd = [sys.executable, str(fixture.REPO / "scripts" / "build.py"), "--raw", str(root / "raw"), "--accidents", str(root / "accidents"),
           "--sources", str(root / "sources.json"), "--out", str(root / out), "--group-size", "64", "--queries", "300", "--jobs", str(jobs)]  # fmt: skip
    return subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")


def varint(data: bytes, at: int) -> tuple[int, int]:
    n = shift = 0
    while True:
        n |= (data[at] & 127) << shift
        shift += 7
        at += 1
        if data[at - 1] < 128:
            return n, at


def message(data: bytes) -> list[tuple[int, object]]:
    at, out = 0, []
    while at < len(data):
        key, at = varint(data, at)
        value, at = varint(data, at)
        if key & 7 == 2:
            value, at = data[at : at + value], at + value
        out.append((key >> 3, value))
    return out


def rings(geometry: bytes) -> list[np.ndarray]:
    at, x, y, out = 0, 0, 0, []
    while at < len(geometry):
        command, at = varint(geometry, at)
        if command & 7 == 7:
            continue
        for _ in range(command >> 3):
            dx, at = varint(geometry, at)
            dy, at = varint(geometry, at)
            x, y = x + (dx >> 1 ^ -(dx & 1)), y + (dy >> 1 ^ -(dy & 1))
            if command & 7 == 1:
                out.append([])
            out[-1].append((x, y))
    return [np.array(r) for r in out]


def read_directory(data: bytes) -> list[tuple[int, int, int, int]]:
    """回傳 (tile_id, offset, length, run_length)。"""
    raw = gzip.decompress(data)
    count, at = varint(raw, 0)
    columns = []
    for _ in range(4):
        column = []
        for _ in range(count):
            n, at = varint(raw, at)
            column.append(n)
        columns.append(column)
    out, tid, offset, length = [], 0, 0, 0
    for delta, run, size, packed in zip(*columns):
        tid += delta
        offset = packed - 1 if packed else offset + length
        length = size
        out.append((tid, offset, size, run))
    return out


def read_pmtiles(path: Path) -> tuple[dict, dict, dict[int, bytes]]:
    data = path.read_bytes()
    assert data[:8] == b"PMTiles\x03"
    v = struct.unpack("<11Q6B4iB2i", data[8:127])
    names = ("root_at", "root_len", "meta_at", "meta_len", "leaf_at", "leaf_len", "data_at", "data_len", "addressed", "entries",
             "contents", "clustered", "internal", "tile_compression", "tile_type", "min_zoom", "max_zoom")  # fmt: skip
    head = dict(zip(names, v))
    meta = json.loads(gzip.decompress(data[head["meta_at"] : head["meta_at"] + head["meta_len"]]))
    found: dict[int, bytes] = {}

    def walk(entries):
        for tid, offset, size, run in entries:
            if run == 0:
                walk(read_directory(data[head["leaf_at"] + offset :][:size]))
                continue
            blob = gzip.decompress(data[head["data_at"] + offset :][:size])
            for k in range(run):
                found[tid + k] = blob

    walk(read_directory(data[head["root_at"] : head["root_at"] + head["root_len"]]))
    return head, meta, found


def layers_of(tile: bytes) -> dict[str, list]:
    """圖層名稱 → 圖層欄位。"""
    out = {}
    for number, body in message(tile):
        assert number == 3
        fields = message(body)
        out[next(v for n, v in fields if n == 1).decode()] = fields
    return out


class Pipeline(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        cls.root = Path(cls.temp.name)
        cls.manifest = fixture.make(cls.root)
        cls.fixture_bytes = sum(p.stat().st_size for p in cls.root.rglob("*.zip"))
        cls.runs = [build(cls.root, name, jobs) for name, jobs in (("a", 1), ("b", 2))]
        for r in cls.runs:
            if r.returncode:
                raise AssertionError(r.stdout + r.stderr)
        cls.dist = cls.root / "a" / "dist"

    @classmethod
    def tearDownClass(cls):
        cls.temp.cleanup()

    def load(self, name: str) -> dict:
        return json.loads((self.dist / name).read_text(encoding="utf-8"))

    def test_fixture_is_small(self):
        self.assertLess(self.fixture_bytes, 50_000)

    def test_two_runs_are_byte_identical(self):
        again = self.root / "b" / "dist"
        self.assertEqual({p.name for p in self.dist.iterdir()}, FILES)
        self.assertEqual({p.name: sha(p) for p in self.dist.iterdir()}, {p.name: sha(p) for p in again.iterdir()})

    def test_pruned_queries_were_compared(self):
        self.assertIn("不符 0", self.runs[0].stdout)

    def test_provenance(self):
        p = self.load("provenance.json")
        self.assertEqual({s["id"] for s in p["sources"]}, {s["id"] for s in self.manifest["sources"]})
        for s in p["sources"]:
            self.assertEqual(set(s), {"id", "title", "publisher", "url", "retrieved", "sha256", "bytes", "attribution", "records"})
            self.assertIsNone(s["retrieved"])
            self.assertGreater(s["records"], 0)
        for o in p["outputs"]:
            self.assertEqual((o["sha256"], o["bytes"]), (sha(self.dist / o["file"]), (self.dist / o["file"]).stat().st_size))
        self.assertEqual(p["accident_cleaning"]["total"]["kept"], len(fixture.YEARS) * fixture.PER_YEAR)
        self.assertEqual(p["license"]["id"], "OGDL-Taiwan-1.0")
        self.assertTrue(p["attribution"] and p["not_included"])

    def test_croissant(self):
        c = self.load("croissant.json")
        for key in ("@context", "@type", "conformsTo", "name", "description", "license", "url", "creator", "datePublished", "distribution"):
            self.assertIn(key, c)
        self.assertEqual(c["conformsTo"], "http://mlcommons.org/croissant/1.0")
        ids = set()
        for f in c["distribution"]:
            self.assertEqual(f["sha256"], sha(self.dist / f["contentUrl"]))
            self.assertTrue(f["encodingFormat"])
            ids.add(f["@id"])
        for f in c["recordSet"][0]["field"]:
            self.assertIn(f["source"]["fileObject"]["@id"], ids)

    def test_datapackage(self):
        d = self.load("datapackage.json")
        names = [r["name"] for r in d["resources"]]
        self.assertEqual(len(names), len(set(names)))
        for name in [d["name"], *names]:
            self.assertRegex(name, r"^[a-z0-9._-]+$")
        for r in d["resources"]:
            self.assertEqual(r["hash"], "sha256:" + sha(self.dist / r["path"]))
            self.assertEqual(r["bytes"], (self.dist / r["path"]).stat().st_size)

    def test_points(self):
        schools = self.load("schools.geojson")["features"]
        self.assertEqual(len(schools), 4)
        self.assertEqual(len(self.load("stations.geojson")["features"]), 6)
        for f in schools[:3]:
            lon, lat = f["geometry"]["coordinates"]
            self.assertTrue(120.15 < lon < 120.45 and 22.5 < lat < 22.8)
            self.assertIn(f["properties"]["county"], {"甲縣", "乙市"})
        # 119 分帶那一所要落在澎湖一帶，代表用對了中央經線。
        lon, lat = schools[3]["geometry"]["coordinates"]
        self.assertTrue(119.4 < lon < 119.8 and 23.3 < lat < 23.8, (lon, lat))

    def test_pmtiles(self):
        head, meta, found = read_pmtiles(self.dist / "taiwan-admin.pmtiles")
        self.assertEqual((head["tile_type"], head["tile_compression"], head["min_zoom"], head["max_zoom"]), (1, 2, 4, 12))
        self.assertEqual(head["addressed"], len(found))
        self.assertEqual(head["data_at"] + head["data_len"], (self.dist / "taiwan-admin.pmtiles").stat().st_size)
        self.assertEqual([v["id"] for v in meta["vector_layers"]], ["counties", "towns", "villages"])
        for z in range(4, 13):
            center = tiles.mercator(np.array([[120.30, 22.65]]))[0] * (1 << z)
            layers = layers_of(found[tiles.tile_id(z, int(center[0]), int(center[1]))])
            self.assertEqual(list(layers), ["counties", "towns", "villages"][: 1 + (z >= 7) + (z >= 10)], f"z{z}")
            for layer in layers.values():
                self.assertIn((15, 2), layer)
            # 每個層級在乙市中心那格：甲縣是外環＋挖洞，乙市是外環。
            signs = [[tiles.area2(r) > 0 for r in rings(dict(message(v))[4])] for n, v in layers["counties"] if n == 2]
            if z >= 9:
                self.assertEqual(signs, [[True, False], [True]], f"z{z}")
        # 附帶的小圖層不能混進來。
        self.assertNotIn("補充".encode(), b"".join(found.values()))
        p = self.load("provenance.json")
        self.assertEqual({k: v["features"] for k, v in p["boundary_layers"].items()}, {"counties": 2, "towns": 2, "villages": 2})

    @unittest.skipUnless(WASM.is_file() and shutil.which("node"), "要先編 wasm，且要有 Node 24 以上")
    def test_browser_analysis_matches_brute_force(self):
        for seed in ("1", "2"):
            result = self.verify(self.root / "accidents", "--schools", "4", "--jobs", "2", "--seed", seed)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertIn("不符 0", result.stdout)
            self.assertRegex(result.stdout, rf"種子 {seed}、.*圓內事故合計 [1-9]")

    def verify(self, accidents, *extra):
        cmd = [sys.executable, str(fixture.REPO / "scripts" / "verify_analysis.py"), "--accidents", str(accidents), "--dist", str(self.dist), "--wasm", str(WASM), *extra]
        return subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")

    def test_comparison_refuses_incomplete_accidents(self):
        with tempfile.TemporaryDirectory() as empty:
            result = self.verify(empty)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("107、108、109、110、111、112、113、114 年", result.stderr)
            self.assertNotIn("不符", result.stdout)
            shutil.copytree(self.root / "accidents", Path(empty) / "part")
            shutil.rmtree(Path(empty) / "part" / "y110")
            result = self.verify(Path(empty) / "part")
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("缺 110 年", result.stderr)

    def test_changed_source_is_rejected(self):
        path = self.root / "raw" / "hsr.zip"
        original = path.read_bytes()
        try:
            path.write_bytes(original + b"x")
            result = build(self.root, "c", 1)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("hsr", result.stderr)
        finally:
            path.write_bytes(original)


class Encoding(unittest.TestCase):
    def test_tile_ids_match_spec(self):
        self.assertEqual(tiles.tile_id(0, 0, 0), 0)
        self.assertEqual([tiles.tile_id(1, x, y) for x, y in ((0, 0), (0, 1), (1, 1), (1, 0))], [1, 2, 3, 4])
        self.assertEqual(sorted(tiles.tile_id(3, x, y) for x in range(8) for y in range(8)), list(range(21, 85)))


class Islets(unittest.TestCase):
    def test_tiny_polygon_survives_at_high_zoom(self):
        # z12 大約 5 個圖磚單位寬，比簡化容許差大不了多少。
        size = 5 / (4096 << 12) * 360
        ring = tiles.mercator(np.array(fixture.square(120.0, 23.0, 120.0 + size, 23.0 + size)))
        self.assertTrue(tiles.cut_layer(12, [({}, [(ring, [])])]))


class LeafDirectories(unittest.TestCase):
    def test_root_over_limit_is_split_into_leaves(self):
        ring = tiles.mercator(np.array(fixture.square(119.0, 21.0, 123.0, 26.0), dtype=float))
        layers = [("box", [({"name": "a"}, [(ring, [])])], ["name"], range(4, 12))]
        with tempfile.TemporaryDirectory() as temp:
            flat, split = Path(temp) / "flat.pmtiles", Path(temp) / "split.pmtiles"
            tiles.write_pmtiles(flat, layers, "", 1)
            tiles.write_pmtiles(split, layers, "", 1, root_limit=40)
            a, b = read_pmtiles(flat), read_pmtiles(split)
        self.assertEqual(a[0]["leaf_len"], 0)
        self.assertGreater(b[0]["leaf_len"], 0)
        self.assertLessEqual(b[0]["root_len"], 40)
        self.assertEqual(b[0]["data_at"], b[0]["leaf_at"] + b[0]["leaf_len"])
        self.assertEqual(a[2], b[2])

    def test_default_limit_with_many_entries(self):
        # 長度與跳號不規則，壓不小：根目錄一定超過 16 KiB。
        rng = np.random.default_rng(1)
        ids = np.cumsum(rng.integers(2, 1000, 60_000)).tolist()
        sizes = rng.integers(20, 5000, 60_000).tolist()
        entries, offset = [], 0
        for tid, size in zip(ids, sizes):
            entries.append([tid, offset, size, 1])
            offset += size
        root, leaves = tiles.split_directory(entries, tiles.ROOT_LIMIT)
        self.assertLessEqual(len(root), tiles.ROOT_LIMIT)
        back = [e for _, at, size, run in read_directory(root) for e in read_directory(leaves[at : at + size]) if run == 0]
        self.assertEqual([list(e) for e in back], entries)


if __name__ == "__main__":
    unittest.main()
