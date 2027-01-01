"""管線端對端：合成來源跑兩次，比對雜湊、schema、PMTiles 內容；剪枝對照全表掃描由 build.py 內的 verify_query 執行。

python3 -m unittest discover -s tests -v
"""

import gzip
import hashlib
import json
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

FILES = {"accidents-64.parquet", "accidents-64.idx", "schools.geojson", "stations.geojson", "taiwan-admin.pmtiles",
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


def read_pmtiles(path: Path) -> tuple[dict, dict, dict[int, bytes]]:
    data = path.read_bytes()
    assert data[:8] == b"PMTiles\x03"
    v = struct.unpack("<11Q6B4iB2i", data[8:127])
    names = ("root_at", "root_len", "meta_at", "meta_len", "leaf_at", "leaf_len", "data_at", "data_len", "addressed", "entries",
             "contents", "clustered", "internal", "tile_compression", "tile_type", "min_zoom", "max_zoom")  # fmt: skip
    head = dict(zip(names, v))
    meta = json.loads(gzip.decompress(data[head["meta_at"] : head["meta_at"] + head["meta_len"]]))
    directory = gzip.decompress(data[head["root_at"] : head["root_at"] + head["root_len"]])
    count, at = varint(directory, 0)
    columns = []
    for _ in range(4):
        column = []
        for _ in range(count):
            n, at = varint(directory, at)
            column.append(n)
        columns.append(column)
    found, tid, offset, length = {}, 0, 0, 0
    for delta, run, size, packed in zip(*columns):
        tid += delta
        offset = packed - 1 if packed else offset + length
        length = size
        blob = data[head["data_at"] + offset :][:size]
        for k in range(run):
            found[tid + k] = gzip.decompress(blob)
    return head, meta, found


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
        self.assertEqual(len(schools), 3)
        self.assertEqual(len(self.load("stations.geojson")["features"]), 6)
        for f in schools:
            lon, lat = f["geometry"]["coordinates"]
            self.assertTrue(120.15 < lon < 120.45 and 22.5 < lat < 22.8)
            self.assertIn(f["properties"]["county"], {"甲縣", "乙市"})

    def test_pmtiles(self):
        head, meta, found = read_pmtiles(self.dist / "taiwan-admin.pmtiles")
        self.assertEqual((head["tile_type"], head["tile_compression"], head["min_zoom"], head["max_zoom"]), (1, 2, 4, 10))
        self.assertEqual(head["addressed"], len(found))
        self.assertEqual(head["data_at"] + head["data_len"], (self.dist / "taiwan-admin.pmtiles").stat().st_size)
        self.assertEqual(meta["vector_layers"][0]["id"], "counties")
        # 每個層級在乙市中心那格：甲縣是外環＋挖洞，乙市是外環。
        for z in range(4, 11):
            center = tiles.mercator(np.array([[120.30, 22.65]]))[0] * (1 << z)
            layer = message(message(found[tiles.tile_id(z, int(center[0]), int(center[1]))])[0][1])
            self.assertIn((15, 2), layer)
            signs = []
            for number, value in layer:
                if number == 2:
                    feature = dict(message(value))
                    signs.append([tiles.area2(r) > 0 for r in rings(feature[4])])
            if z >= 9:
                self.assertEqual(signs, [[True, False], [True]], f"z{z}")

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


if __name__ == "__main__":
    unittest.main()
