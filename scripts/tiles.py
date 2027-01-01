"""多邊形 → Mapbox Vector Tile 2.1 → PMTiles v3。只用標準庫與 numpy，同樣輸入產出同樣位元組。

規格：https://github.com/protomaps/PMTiles/blob/main/spec/v3/spec.md
      https://github.com/mapbox/vector-tile-spec/tree/master/2.1

限制：每個環各自簡化，相鄰行政區的共用邊在低縮放層級可能出現細縫或重疊。
"""

import concurrent.futures
import gzip
import json
import math
import struct

import numpy as np

EXTENT = 4096
BUFFER = 64
# 簡化容許差（圖磚座標單位）；圖磚以 512 px 顯示時 4 單位約半個像素。
TOLERANCE = 4.0


def mercator(lonlat: np.ndarray) -> np.ndarray:
    """經緯度 → Web Mercator 世界座標（0–1，y 向下）。"""
    x = (lonlat[:, 0] + 180.0) / 360.0
    s = np.sin(np.radians(lonlat[:, 1]))
    y = 0.5 - np.log((1 + s) / (1 - s)) / (4 * math.pi)
    return np.column_stack([x, y])


def area2(r: np.ndarray) -> float:
    """兩倍有號面積（surveyor's formula）；y 向下時正值是外環。"""
    x, y = r[:, 0] - r[0, 0], r[:, 1] - r[0, 1]
    return float((x * np.roll(y, -1) - np.roll(x, -1) * y).sum())


def simplify(ring: np.ndarray, tolerance: float) -> np.ndarray:
    """Douglas-Peucker；ring 首尾相同。"""
    keep = np.zeros(len(ring), dtype=bool)
    keep[0] = keep[-1] = True
    # 封閉環首尾重合，先以離起點最遠的點切成兩段。
    far = int(np.argmax(((ring - ring[0]) ** 2).sum(axis=1)))
    keep[far] = True
    stack = [(0, far), (far, len(ring) - 1)]
    while stack:
        a, b = stack.pop()
        if b - a < 2:
            continue
        d, p = ring[b] - ring[a], ring[a + 1 : b] - ring[a]
        length = math.hypot(*d)
        if length:
            off = np.abs(p[:, 0] * d[1] - p[:, 1] * d[0]) / length
        else:
            off = np.hypot(p[:, 0], p[:, 1])
        i = int(np.argmax(off))
        if off[i] > tolerance:
            m = a + 1 + i
            keep[m] = True
            stack += [(a, m), (m, b)]
    return ring[keep]


def clip(ring: np.ndarray, lo: float, hi: float) -> np.ndarray:
    """Sutherland-Hodgman 裁到正方形 [lo, hi]；ring 不重複首點。"""
    for axis, bound, sign in ((0, lo, 1), (0, hi, -1), (1, lo, 1), (1, hi, -1)):
        if not len(ring):
            break
        nxt = np.roll(ring, -1, axis=0)
        here = (ring[:, axis] - bound) * sign >= 0
        cross = here != ((nxt[:, axis] - bound) * sign >= 0)
        span = nxt[:, axis] - ring[:, axis]
        t = (bound - ring[:, axis]) / np.where(span == 0, 1, span)
        cut = ring + (nxt - ring) * t[:, None]
        pairs = np.stack([ring, cut], axis=1).reshape(-1, 2)
        ring = pairs[np.column_stack([here, cross]).reshape(-1)]
    return ring


def snap(ring: np.ndarray) -> np.ndarray | None:
    r = np.rint(ring).astype(np.int64)
    if len(r):
        r = r[(r != np.roll(r, 1, axis=0)).any(axis=1)]
    return r if len(r) >= 3 and area2(r) != 0 else None


def varint(n: int) -> bytes:
    out = bytearray()
    while n > 127:
        out.append(n & 127 | 128)
        n >>= 7
    out.append(n)
    return bytes(out)


def field(number: int, value: int | bytes) -> bytes:
    if isinstance(value, int):
        return varint(number << 3) + varint(value)
    return varint(number << 3 | 2) + varint(len(value)) + value


def geometry(rings: list[np.ndarray]) -> bytes:
    zig = lambda v: v << 1 if v >= 0 else (-v << 1) - 1
    out, cx, cy = bytearray(), 0, 0
    for ring in rings:
        for i, (x, y) in enumerate(ring.tolist()):
            if i == 0:
                out += varint(1 | 1 << 3)
            elif i == 1:
                out += varint(2 | (len(ring) - 1) << 3)
            out += varint(zig(x - cx)) + varint(zig(y - cy))
            cx, cy = x, y
        out += varint(7 | 1 << 3)
    return bytes(out)


def encode_tile(layer: str, features: list[tuple[int, dict, list[np.ndarray]]]) -> bytes:
    keys: dict[str, int] = {}
    values: dict[str, int] = {}
    body = b""
    for fid, props, rings in features:
        tags = b"".join(varint(keys.setdefault(k, len(keys))) + varint(values.setdefault(v, len(values))) for k, v in props.items())
        body += field(2, field(1, fid) + field(2, tags) + field(3, 3) + field(4, geometry(rings)))
    body = field(15, 2) + field(1, layer.encode()) + body
    body += b"".join(field(3, k.encode()) for k in keys)
    body += b"".join(field(4, field(1, v.encode())) for v in values)
    return field(3, body + field(5, EXTENT))


def tile_id(z: int, x: int, y: int) -> int:
    d, s = 0, (1 << z) >> 1
    while s:
        rx, ry = int(x & s > 0), int(y & s > 0)
        d += s * s * ((3 * rx) ^ ry)
        if not ry:
            if rx:
                x, y = s - 1 - x, s - 1 - y
            x, y = y, x
        s >>= 1
    return ((1 << 2 * z) - 1) // 3 + d


def reduce(ring: np.ndarray) -> np.ndarray:
    """簡化後回傳不重複首點的環。小到會被簡化掉的小島改用原形狀，圖磚上還有面積就留著。"""
    out = simplify(ring, TOLERANCE)
    return (out if len(out) > 3 else ring)[:-1]


def zoom_tiles(task: tuple) -> list[tuple[int, bytes]]:
    """一個縮放層級的所有圖磚，每格把該層級有的圖層接在一起。

    layers：(名稱, features)；features：(屬性, [(外環, [內環…])…])，世界座標。
    """
    z, layers = task
    found: dict[tuple[int, int], bytes] = {}
    for name, features in layers:
        for xy, by_feature in cut_layer(z, features).items():
            tile = encode_tile(name, [(f, features[f - 1][0], r) for f, r in by_feature.items()])
            found[xy] = found.get(xy, b"") + tile
    return [(tile_id(z, x, y), gzip.compress(tile, 9, mtime=0)) for (x, y), tile in found.items()]


def cut_layer(z: int, features: list) -> dict[tuple[int, int], dict[int, list[np.ndarray]]]:
    """(x, y) → {feature 序號: 裁好的環}。"""
    scale = EXTENT << z
    tiles: dict[tuple[int, int], dict[int, list[np.ndarray]]] = {}
    for fid, (_props, polygons) in enumerate(features, 1):
        for outer, holes in polygons:
            rings = [reduce(r * scale) for r in (outer, *holes)]
            if len(rings[0]) < 3:
                continue
            low = np.floor((rings[0].min(axis=0) - BUFFER) / EXTENT).astype(int)
            high = np.floor((rings[0].max(axis=0) + BUFFER) / EXTENT).astype(int)
            for tx in range(max(low[0], 0), min(high[0], (1 << z) - 1) + 1):
                for ty in range(max(low[1], 0), min(high[1], (1 << z) - 1) + 1):
                    origin = np.array([tx, ty]) * EXTENT
                    cut = [snap(clip(r - origin, -BUFFER, EXTENT + BUFFER)) for r in rings if len(r) >= 3]
                    if cut[0] is None:
                        continue
                    kept = [cut[0] if area2(cut[0]) > 0 else cut[0][::-1]]
                    kept += [h if area2(h) < 0 else h[::-1] for h in cut[1:] if h is not None]
                    tiles.setdefault((tx, ty), {}).setdefault(fid, []).extend(kept)
    return tiles


def directory(entries: list[list[int]]) -> bytes:
    """entries：[tile_id, offset, length, run_length]，依 tile_id 排序。"""
    out = bytearray(varint(len(entries)))
    last = 0
    for e in entries:
        out += varint(e[0] - last)
        last = e[0]
    for e in entries:
        out += varint(e[3])
    for e in entries:
        out += varint(e[2])
    for i, e in enumerate(entries):
        follows = i and e[1] == entries[i - 1][1] + entries[i - 1][2]
        out += varint(0 if follows else e[1] + 1)
    return gzip.compress(bytes(out), 9, mtime=0)


# 規格：127 bytes 的檔頭加根目錄要在前 16,384 bytes 內。
ROOT_LIMIT = 16_384 - 127


def split_directory(entries: list[list[int]], limit: int) -> tuple[bytes, bytes]:
    """回傳 (根目錄, 葉目錄區)。放得進根目錄就不分葉；放不下就把葉目錄加大到根目錄塞得下。"""
    root = directory(entries)
    if len(root) <= limit:
        return root, b""
    size = 4096
    while True:
        leaves = bytearray()
        pointers = []
        for i in range(0, len(entries), size):
            leaf = directory(entries[i : i + size])
            # run_length 0 表示指向葉目錄，offset 相對於葉目錄區。
            pointers.append([entries[i][0], len(leaves), len(leaf), 0])
            leaves += leaf
        root = directory(pointers)
        if len(root) <= limit:
            return root, bytes(leaves)
        if len(pointers) == 1:
            raise SystemExit("PMTiles 根目錄放不進上限")
        size *= 2


def write_pmtiles(path, layers: list[tuple], attribution: str, jobs: int, root_limit: int = ROOT_LIMIT) -> int:
    """寫出 PMTiles，回傳圖磚數。

    layers：(名稱, features, 屬性欄, zooms)。bounds 取第一個圖層所有外環的外框。
    """
    zooms = range(min(z[0] for *_, z in layers), max(z[-1] for *_, z in layers) + 1)
    tasks = [(z, [(name, features) for name, features, _, wanted in layers if z in wanted]) for z in zooms]
    if jobs > 1:
        with concurrent.futures.ProcessPoolExecutor(jobs) as ex:
            tiles = [t for batch in ex.map(zoom_tiles, tasks) for t in batch]
    else:
        tiles = [t for task in tasks for t in zoom_tiles(task)]
    tiles.sort()
    data = bytearray()
    entries: list[list[int]] = []
    offsets: dict[bytes, int] = {}
    for tid, blob in tiles:
        if blob not in offsets:
            offsets[blob] = len(data)
            data += blob
        prev = entries[-1] if entries else None
        if prev and prev[0] + prev[3] == tid and prev[1] == offsets[blob]:
            prev[3] += 1
        else:
            entries.append([tid, offsets[blob], len(blob), 1])
    root, leaves = split_directory(entries, root_limit)
    meta = {
        "name": path.stem,
        "attribution": attribution,
        "vector_layers": [
            {"id": name, "fields": {f: "String" for f in fields}, "minzoom": wanted[0], "maxzoom": wanted[-1]}
            for name, _, fields, wanted in layers
        ],
    }
    metadata = gzip.compress(json.dumps(meta, ensure_ascii=False, separators=(",", ":")).encode(), 9, mtime=0)
    corners = np.concatenate([outer for _, polygons in layers[0][1] for outer, _ in polygons])
    (x0, y0), (x1, y1) = corners.min(axis=0), corners.max(axis=0)
    lon = lambda x: round((x * 360 - 180) * 1e7)
    lat = lambda y: round(math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y)))) * 1e7)
    meta_at = 127 + len(root)
    leaf_at = meta_at + len(metadata)
    data_at = leaf_at + len(leaves)
    header = b"PMTiles\x03" + struct.pack(
        "<11Q6B4iB2i",
        127, len(root), meta_at, len(metadata), leaf_at, len(leaves), data_at, len(data),
        sum(e[3] for e in entries), len(entries), len(offsets),
        1, 2, 2, 1, zooms[0], zooms[-1],
        lon(x0), lat(y1), lon(x1), lat(y0),
        zooms[0], (lon(x0) + lon(x1)) // 2, (lat(y0) + lat(y1)) // 2,
    )  # fmt: skip
    assert len(header) == 127
    path.write_bytes(header + root + metadata + leaves + bytes(data))
    return len(tiles)
