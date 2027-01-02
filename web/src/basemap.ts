// 底圖介面。目前只畫行政界線；裝好 maplibre-gl 之後另寫一個 Basemap 換掉，其他檔不用動。

import { fetchRange, gunzip } from "./core.ts";
import type { View } from "./view.ts";

export interface Basemap {
  /** 畫進 `ctx`（已依像素密度縮放，單位是 CSS 像素）。還沒到的圖磚載入後會呼叫 `changed`。 */
  draw(ctx: CanvasRenderingContext2D, view: View, line: string): void;
  /** 地名另外畫在點位上面。底圖自己會處理地名的話可以什麼都不做。 */
  drawLabels(ctx: CanvasRenderingContext2D, ink: string, halo: string): void;
  changed: () => void;
}

// ---- 最小的 PMTiles v3＋MVT 讀取器，只認得本倉庫 scripts/tiles.py 產生的內容 ----

interface Entry {
  id: number;
  offset: number;
  length: number;
  /** 0 表示指向葉目錄。 */
  run: number;
}

interface Area {
  name: string;
  path: Path2D;
  /** 最大那個環的外框中心與寬（圖磚座標），放名稱用；遠方的小島才不會把名稱拉到海上。 */
  x: number;
  y: number;
  width: number;
}

type Tile = Map<string, Area[]>;

class Reader {
  at = 0;
  data: Uint8Array;
  constructor(data: Uint8Array) {
    this.data = data;
  }

  get done(): boolean {
    return this.at >= this.data.length;
  }

  // 用乘法不用位移：PMTiles 的數值可能超過 32 位元。
  varint(): number {
    let value = 0;
    let weight = 1;
    for (;;) {
      const byte = this.data[this.at++];
      if (byte === undefined) throw new Error("圖磚資料不完整");
      value += (byte & 127) * weight;
      if (byte < 128) return value;
      weight *= 128;
    }
  }

  zigzag(): number {
    const n = this.varint();
    return n % 2 ? -(n + 1) / 2 : n / 2;
  }

  /** 逐一讀 protobuf 的長度型欄位；數值欄位這裡都用不到，略過。 */
  *fields(): Generator<[number, Uint8Array]> {
    while (!this.done) {
      const key = this.varint();
      const value = this.varint();
      if ((key & 7) !== 2) continue;
      this.at += value;
      yield [key >> 3, this.data.subarray(this.at - value, this.at)];
    }
  }
}

export function readDirectory(raw: Uint8Array): Entry[] {
  const r = new Reader(raw);
  const count = r.varint();
  const column = (): number[] => Array.from({ length: count }, () => r.varint());
  const [ids, runs, lengths, offsets] = [column(), column(), column(), column()];
  const out: Entry[] = [];
  let id = 0;
  for (let i = 0; i < count; i += 1) {
    id += ids[i]!;
    const last = out[i - 1];
    const offset = offsets[i] === 0 && last ? last.offset + last.length : offsets[i]! - 1;
    out.push({ id, offset, length: lengths[i]!, run: runs[i]! });
  }
  return out;
}

/** PMTiles 的圖磚編號：各層級依序排，層內走 Hilbert 曲線。 */
export function tileId(z: number, x: number, y: number): number {
  let d = (4 ** z - 1) / 3;
  for (let s = 2 ** (z - 1); s >= 1; s /= 2) {
    const rx = (x & s) > 0 ? 1 : 0;
    const ry = (y & s) > 0 ? 1 : 0;
    d += s * s * ((3 * rx) ^ ry);
    if (!ry) {
      if (rx) [x, y] = [s - 1 - x, s - 1 - y];
      [x, y] = [y, x];
    }
  }
  return d;
}

const LABEL: Record<string, string> = { counties: "COUNTYNAME", towns: "TOWNNAME", villages: "VILLNAME" };
const utf8 = new TextDecoder();

function readTile(raw: Uint8Array): Tile {
  const layers: Tile = new Map();
  for (const [, body] of new Reader(raw).fields()) {
    let layer = "";
    const keys: string[] = [];
    const values: string[] = [];
    const features: Uint8Array[] = [];
    for (const [field, value] of new Reader(body).fields()) {
      if (field === 1) layer = utf8.decode(value);
      if (field === 2) features.push(value);
      if (field === 3) keys.push(utf8.decode(value));
      if (field === 4) for (const [, v] of new Reader(value).fields()) values.push(utf8.decode(v));
    }
    layers.set(layer, features.map((f) => readArea(f, keys, values, LABEL[layer] ?? "")));
  }
  return layers;
}

function readArea(raw: Uint8Array, keys: string[], values: string[], label: string): Area {
  let name = "";
  const path = new Path2D();
  let box = [0, 0, 0, 0];
  let best = { x: 0, y: 0, width: 0 };
  for (const [field, value] of new Reader(raw).fields()) {
    const r = new Reader(value);
    if (field === 2) {
      while (!r.done) {
        const key = keys[r.varint()];
        const tag = values[r.varint()] ?? "";
        if (key === label) name = tag;
      }
    }
    if (field === 4) {
      let [x, y] = [0, 0];
      while (!r.done) {
        const command = r.varint();
        if ((command & 7) === 7) {
          path.closePath();
          const width = box[2]! - box[0]!;
          if (width > best.width) best = { x: box[0]! + width / 2, y: (box[1]! + box[3]!) / 2, width };
          continue;
        }
        for (let n = command >> 3; n > 0; n -= 1) {
          x += r.zigzag();
          y += r.zigzag();
          if ((command & 7) === 1) {
            path.moveTo(x, y);
            box = [x, y, x, y];
          } else {
            path.lineTo(x, y);
            box = [Math.min(box[0]!, x), Math.min(box[1]!, y), Math.max(box[2]!, x), Math.max(box[3]!, y)];
          }
        }
      }
    }
  }
  return { name, path, ...best };
}

const EXTENT = 4096;
const MIN_ZOOM = 4;
const MAX_ZOOM = 12;
/** 記憶體裡最多留幾格圖磚。 */
const KEEP = 96;

export class BoundaryBasemap implements Basemap {
  changed: () => void = () => {};
  #url: string;
  #title: (name: string) => string;
  #root: Promise<{ entries: Entry[]; data: number; leaves: number }> | null = null;
  /** null 表示載入中或那格沒有圖磚（海面）。 */
  #tiles = new Map<number, Tile | null>();
  #labels = new Map<string, { x: number; y: number; width: number }>();

  /** `title`：地名要顯示成什麼，例如英文縣市名。 */
  constructor(url: string, title: (name: string) => string) {
    this.#url = url;
    this.#title = title;
  }

  async #open() {
    // 規格保證檔頭加根目錄在前 16 KiB。
    const { body } = await fetchRange(this.#url, "bytes=0-16383");
    const v = new DataView(body.buffer);
    const u64 = (i: number): number => Number(v.getBigUint64(8 + 8 * i, true));
    const entries = readDirectory(await gunzip(body.slice(u64(0), u64(0) + u64(1))));
    return { entries, leaves: u64(4), data: u64(6) };
  }

  async #load(id: number): Promise<void> {
    try {
      this.#root ??= this.#open();
      const root = await this.#root;
      let entries = root.entries;
      for (;;) {
        const hit = entries.findLast((e) => e.id <= id);
        if (!hit || (hit.run > 0 && id >= hit.id + hit.run)) return;
        const start = (hit.run ? root.data : root.leaves) + hit.offset;
        const { body } = await fetchRange(this.#url, `bytes=${start}-${start + hit.length - 1}`);
        const raw = await gunzip(body);
        if (hit.run > 0) {
          this.#tiles.set(id, readTile(raw));
          this.changed();
          return;
        }
        entries = readDirectory(raw);
      }
    } catch (error) {
      // 底圖畫不出來不影響統計。清掉紀錄，下次移動時會重試。
      this.#root = null;
      this.#tiles.delete(id);
      console.warn("行政界線載入失敗", error);
    }
  }

  draw(ctx: CanvasRenderingContext2D, view: View, line: string): void {
    const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(Math.log2(view.scale / 512))));
    const n = 2 ** zoom;
    const [x0, y0] = view.toWorld(0, 0);
    const [x1, y1] = view.toWorld(view.width, view.height);
    // 越近標越細的一層。
    const named = view.scale > 2 ** 23 ? "villages" : zoom >= 10 ? "towns" : "counties";
    const labels = (this.#labels = new Map());
    for (let tx = Math.floor(x0 * n); tx <= Math.floor(x1 * n); tx += 1) {
      for (let ty = Math.floor(y0 * n); ty <= Math.floor(y1 * n); ty += 1) {
        const id = tileId(zoom, tx, ty);
        const tile = this.#tiles.get(id);
        if (tile === undefined) {
          this.#tiles.set(id, null);
          void this.#load(id);
        }
        if (!tile) continue;
        // 剛用過的移到最後，超量時從最前面丟。
        this.#tiles.delete(id);
        this.#tiles.set(id, tile);

        const k = view.scale / n / EXTENT;
        const [ox, oy] = view.toScreen(tx / n, ty / n);
        ctx.save();
        ctx.beginPath();
        ctx.rect(ox, oy, k * EXTENT, k * EXTENT);
        ctx.clip();
        ctx.translate(ox, oy);
        ctx.scale(k, k);
        ctx.strokeStyle = line;
        for (const [layer, width] of [["villages", 0.5], ["towns", 0.75], ["counties", 1.5]] as const) {
          if (layer === "villages" && zoom < MAX_ZOOM) continue;
          ctx.lineWidth = width / k;
          for (const area of tile.get(layer) ?? []) ctx.stroke(area.path);
        }
        ctx.restore();
        for (const area of tile.get(named) ?? []) {
          const width = area.width * k;
          if (area.name && width > (labels.get(area.name)?.width ?? 0)) {
            labels.set(area.name, { x: ox + area.x * k, y: oy + area.y * k, width });
          }
        }
      }
    }
    for (const id of this.#tiles.keys()) {
      if (this.#tiles.size <= KEEP) break;
      this.#tiles.delete(id);
    }
  }
  drawLabels(ctx: CanvasRenderingContext2D, ink: string, halo: string): void {
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    ctx.lineWidth = 3;
    ctx.strokeStyle = halo;
    ctx.fillStyle = ink;
    for (const [key, p] of this.#labels) {
      const name = this.#title(key);
      // 比字還窄的區域不標，免得疊在一起。
      if (p.width < ctx.measureText(name).width) continue;
      ctx.strokeText(name, p.x, p.y);
      ctx.fillText(name, p.x, p.y);
    }
  }
}
