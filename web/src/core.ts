// 查詢核心的瀏覽器端：抓索引與需要的位元組範圍，交給 wasm 解碼、篩選、彙總。
// 不碰 DOM，Node 也能跑（測試與 scripts/verify_analysis.py 的對照就是用這一份）。

export const RADIUS_M = 500;
export const FIRST_YEAR = 2018;
export const CELL_M = 50;

export type LonLat = readonly [lon: number, lat: number];

/** 各面向的位元遮罩；0 表示不篩。位元定義見 crates/query/src/analysis.rs。 */
export interface Filter {
  years: number;
  slots: number;
  kinds: number;
  parties: number;
}

export const NO_FILTER: Filter = { years: 0, slots: 0, kinds: 0, parties: 0 };

export interface Cell {
  row: number;
  column: number;
  count: number;
  dead: number;
  injured: number;
  lon: number;
  lat: number;
}

export interface Summary {
  count: number;
  fatal: number;
  dead: number;
  injured: number;
  unparsed: number;
  months: number[];
  years: number[];
  slots: number[];
  kinds: number[];
  parties: number[];
  cells: Cell[];
}

export interface Accident {
  lon: number;
  lat: number;
  date: number;
  time: number;
  class: number;
  dead: number;
  injured: number;
  kind: number;
  parties: number;
}

export interface Traffic {
  bytes: number;
  requests: number;
}

interface Exports {
  memory: WebAssembly.Memory;
  alloc(length: number): number;
  load_index(ptr: number, length: number): number;
  load_footer(ptr: number, length: number): number;
  plan(lon: number, lat: number, radius: number): number;
  scan(index: number, ptr: number, length: number, lon: number, lat: number, radius: number): number;
  analyze(lon: number, lat: number, years: number, slots: number, kinds: number, parties: number): number;
  rows(years: number, slots: number, kinds: number, parties: number): number;
}

export async function gunzip(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function fetchRange(url: string, range: string, signal?: AbortSignal): Promise<{ body: Uint8Array<ArrayBuffer>; total: number }> {
  const res = await fetch(url, { headers: { range }, signal: signal ?? null });
  // 回 200 表示主機不支援 Range，會把整份一百多 MB 抓下來，寧可停掉。
  if (res.status !== 206) {
    await res.body?.cancel();
    throw new Error(`HTTP ${res.status}：${url} 要支援 Range`);
  }
  const total = Number(res.headers.get("content-range")?.split("/")[1]);
  return { body: new Uint8Array(await res.arrayBuffer()), total };
}

export class Engine {
  #w: Exports;
  #parquet: string;
  #index: string;
  /** 索引記的資料檔大小；0 表示目錄來自 footer。 */
  #size = 0;
  #catalog: Promise<void> | null = null;
  #center: LonLat = [0, 0];
  readonly traffic: Traffic = { bytes: 0, requests: 0 };

  private constructor(wasm: Exports, parquet: string, index: string) {
    this.#w = wasm;
    this.#parquet = parquet;
    this.#index = index;
  }

  static async create(wasm: Promise<Response>, parquet: string, index: string): Promise<Engine> {
    const { instance } = await WebAssembly.instantiateStreaming(wasm, {});
    return new Engine(instance.exports as unknown as Exports, parquet, index);
  }

  #count(bytes: number): void {
    this.traffic.bytes += bytes;
    this.traffic.requests += 1;
  }

  // 交給 wasm 的緩衝區由 wasm 端收回釋放。
  #give(bytes: Uint8Array): number {
    const ptr = this.#w.alloc(bytes.length);
    new Uint8Array(this.#w.memory.buffer, ptr, bytes.length).set(bytes);
    return ptr;
  }

  // 第一個值是後面有幾個 f64。每次都重讀 memory.buffer：wasm 記憶體長大後舊的會失效。
  #list(ptr: number): Float64Array {
    const [length = 0] = new Float64Array(this.#w.memory.buffer, ptr, 1);
    return new Float64Array(this.#w.memory.buffer, ptr + 8, length);
  }

  async #loadIndex(): Promise<boolean> {
    const res = await fetch(this.#index);
    if (!res.ok) return false;
    const body = new Uint8Array(await res.arrayBuffer());
    this.#count(body.length);
    const raw = await gunzip(body);
    this.#size = this.#w.load_index(this.#give(raw), raw.length);
    return this.#size > 0;
  }

  async #loadFooter(): Promise<void> {
    const tail = await fetchRange(this.#parquet, "bytes=-8");
    const length = new DataView(tail.body.buffer).getUint32(0, true);
    const start = tail.total - 8 - length;
    const footer = await fetchRange(this.#parquet, `bytes=${start}-${start + length - 1}`);
    this.#count(8);
    this.#count(length);
    this.#w.load_footer(this.#give(footer.body), footer.body.length);
    this.#size = 0;
  }

  /** 先載入目錄，第一次查詢就不用等。失敗的話下次會重試。 */
  ready(): Promise<void> {
    this.#catalog ??= (async () => {
      if (!(await this.#loadIndex())) await this.#loadFooter();
    })().catch((error: unknown) => {
      this.#catalog = null;
      throw error;
    });
    return this.#catalog;
  }

  // 回傳 false 表示目錄和資料檔對不上。
  async #query([lon, lat]: LonLat, signal?: AbortSignal): Promise<boolean> {
    const ptr = this.#w.plan(lon, lat, RADIUS_M);
    const [groups = 0] = new Float64Array(this.#w.memory.buffer, ptr, 1);
    const plan = Array.from(new Float64Array(this.#w.memory.buffer, ptr + 8, groups * 2));
    const parts = await Promise.all(
      Array.from({ length: groups }, (_, i) => {
        const start = plan[2 * i]!;
        return fetchRange(this.#parquet, `bytes=${start}-${start + plan[2 * i + 1]! - 1}`, signal);
      }),
    );
    for (const part of parts) this.#count(part.body.length);
    signal?.throwIfAborted();
    if (this.#size && parts.some((p) => p.total !== this.#size)) return false;
    // 等待期間可能有別的查詢重設過計畫；從這裡到迴圈結束都是同步的。
    this.#w.plan(lon, lat, RADIUS_M);
    return parts.every(({ body }, i) => this.#w.scan(i, this.#give(body), body.length, lon, lat, RADIUS_M) === 1);
  }

  /** 把圓心 500 m 內的事故讀進 wasm。完成前 summary、accidents 沒有資料可看。 */
  async load(center: LonLat, signal?: AbortSignal): Promise<Traffic> {
    const before = { ...this.traffic };
    await this.ready();
    if (!(await this.#query(center, signal))) {
      // 索引過期：改讀 footer 重查一次。
      this.#catalog = this.#loadFooter();
      await this.#catalog;
      if (!(await this.#query(center, signal))) throw new Error("資料檔讀取失敗");
    }
    this.#center = center;
    return { bytes: this.traffic.bytes - before.bytes, requests: this.traffic.requests - before.requests };
  }

  summary(f: Filter): Summary {
    const [lon, lat] = this.#center;
    let at = this.#w.analyze(lon, lat, f.years, f.slots, f.kinds, f.parties);
    const next = (): number[] => {
      const part = Array.from(this.#list(at));
      at += 8 * (part.length + 1);
      return part;
    };
    const [count = 0, fatal = 0, dead = 0, injured = 0, unparsed = 0] = next();
    const [months, years, slots, kinds, parties, flat] = [next(), next(), next(), next(), next(), next()];
    const v = (i: number, k: number): number => flat[i * 7 + k]!;
    const cells = Array.from({ length: flat.length / 7 }, (_, i) => ({
      row: v(i, 0), column: v(i, 1), count: v(i, 2), dead: v(i, 3), injured: v(i, 4), lon: v(i, 5), lat: v(i, 6),
    }));
    return { count, fatal, dead, injured, unparsed, months, years, slots, kinds, parties, cells };
  }

  /** 符合篩選的每一起事故，依日期時間排序。 */
  accidents(f: Filter): Accident[] {
    const flat = this.#list(this.#w.rows(f.years, f.slots, f.kinds, f.parties));
    const v = (i: number, k: number): number => flat[i * 9 + k]!;
    return Array.from({ length: flat.length / 9 }, (_, i) => ({
      lon: v(i, 0), lat: v(i, 1), date: v(i, 2), time: v(i, 3), class: v(i, 4),
      dead: v(i, 5), injured: v(i, 6), kind: v(i, 7), parties: v(i, 8),
    }));
  }
}
