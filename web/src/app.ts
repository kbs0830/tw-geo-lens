import { BoundaryBasemap } from "./basemap.ts";
import { CELL_M, Engine, FIRST_YEAR, NO_FILTER, type Cell, type Filter, type Summary } from "./core.ts";
import { toCard, toCsv, toGeoJson, type Context } from "./export.ts";
import { MapView } from "./map.ts";
import { decodePoints } from "./points.ts";
import { en } from "./english.ts";
import { PlaceIndex, parsePoint, roundPoint, type Place } from "./search.ts";
import { zh, type Strings } from "./strings.ts";
import { inRange } from "./view.ts";

const english = document.documentElement.lang === "en";
const t: Strings = english ? en : zh;

const DEFAULT_SCHOOL = "高雄市旗山區旗山國民小學";
/** 少於這個件數不排集中位置；單格少於 MIN_CELL 件不列。 */
const MIN_RANKED = 30;
const MIN_CELL = 3;
const TOP = 5;

/** 時段五組（互不重疊、合起來是一整天），單位是半小時格。 */
const SLOT_GROUPS: readonly (readonly [from: number, to: number])[] = [[14, 16], [16, 32], [32, 35], [35, 48], [0, 14]];
const slotMask = ([from, to]: readonly [number, number]): number => {
  let mask = 0;
  for (let k = from; k < to; k += 1) mask += 2 ** k; // 超過 32 位元，不能用位移
  return mask;
};
/** 第幾個半小時格 → 原始資料的 HHMMSS 整數。 */
const clockOf = (slot: number): number => Math.floor(slot / 2) * 10_000 + (slot % 2) * 3_000;
const sum = (values: number[]): number => values.reduce((a, b) => a + b, 0);
const slotCounts = (s: Summary): number[] => SLOT_GROUPS.map(([from, to]) => sum(s.slots.slice(from, to)));

type Facet = keyof Filter;
interface Option {
  facet: Facet;
  label: string;
  mask: number;
  count: (s: Summary) => number;
}
const OPTIONS: Option[] = [
  ...SLOT_GROUPS.map((g, k): Option => ({ facet: "slots", label: t.slots[k]!, mask: slotMask(g), count: (s) => slotCounts(s)[k]! })),
  ...t.parties.map((label, k): Option => ({ facet: "parties", label, mask: 2 ** k, count: (s) => s.parties[k]! })),
  ...[1, 2, 3, 4].map((k): Option => ({ facet: "kinds", label: t.kinds[k]!, mask: 2 ** k, count: (s) => s.kinds[k]! })),
  ...Array.from({ length: 8 }, (_, k): Option => ({ facet: "years", label: t.year(FIRST_YEAR + k), mask: 2 ** k, count: (s) => s.years[k]! })),
];
// 遮罩最多 48 位元，用加減不用位元運算。各選項互不重疊，所以可以這樣算。
function has(f: Filter, o: Option): boolean {
  let bit = 1;
  while (o.mask % (bit * 2) === 0) bit *= 2;
  return Math.floor(f[o.facet] / bit) % 2 === 1;
}

const $ = <T extends Element = HTMLElement>(id: string): T => {
  const found = document.getElementById(id);
  if (!found) throw new Error(`#${id}`);
  return found as unknown as T;
};
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

interface Provenance {
  license: { id: string; title: string; url: string; statement: string[] };
  attribution: string[];
  outputs: { name: string; file: string; records: number | null; bytes: number }[];
}

const base = document.documentElement.dataset["source"] ?? "./data/";
const json = async <T>(file: string): Promise<T> => {
  const res = await fetch(base + file);
  if (!res.ok) throw new Error(`HTTP ${res.status}：${file}`);
  return (await res.json()) as T;
};

const state: { place: Place | null; filter: Filter; all: Summary | null; current: Summary | null; busy: AbortController | null } = {
  place: null,
  filter: { ...NO_FILTER },
  all: null,
  current: null,
  busy: null,
};
const map = new MapView($("map"), new BoundaryBasemap(`${base}taiwan-admin.pmtiles`, t.county));
let engine: Engine;
let provenance: Provenance;
let index: PlaceIndex;
const output = (name: string) => provenance.outputs.find((o) => o.name === name)!;

/** 自選位置；不在台灣一帶回傳 null。 */
function chosen(lon: number, lat: number): Place | null {
  [lon, lat] = [roundPoint(lon), roundPoint(lat)];
  return inRange(lon, lat) ? { kind: "point", name: t.point(lat, lon), county: "", lon, lat } : null;
}

// ---- 網址：圓心座標與篩選都在 # 後面，可以直接分享；# 後面的內容瀏覽器不會送給伺服器 ----

function readHash(): { place: Place | null | undefined; filter: Filter } {
  const q = new URLSearchParams(location.hash.slice(1));
  const pair = (key: string): [number, number] => {
    const [lon = NaN, lat = NaN] = (q.get(key) ?? "").split(",").map(Number);
    return [lon, lat];
  };
  const masks = (q.get("f") ?? "").split(".").map((v) => (/^\d{1,15}$/.test(v) ? Number(v) : 0));
  const [years = 0, slots = 0, kinds = 0, parties = 0] = masks;
  const asked: Filter = { years, slots, kinds, parties };
  // 只留畫面上真的有的選項，手改的網址不會出現看不見的篩選。
  const filter = { ...NO_FILTER };
  for (const o of OPTIONS) if (has(asked, o)) filter[o.facet] += o.mask;
  return { place: q.has("point") ? chosen(...pair("point")) : index.nearest(...pair("at")), filter };
}

function writeHash(): void {
  if (!state.place) return;
  const { kind, lon, lat } = state.place;
  const { years, slots, kinds, parties } = state.filter;
  const f = [years, slots, kinds, parties];
  const at = kind === "point" ? `point=${lon.toFixed(4)},${lat.toFixed(4)}` : `at=${lon.toFixed(5)},${lat.toFixed(5)}`;
  history.replaceState(null, "", `#${at}${f.some(Boolean) ? `&f=${f.join(".")}` : ""}`);
  $<HTMLAnchorElement>("language").href = `${t.page.otherPage}${location.search}${location.hash}`;
}

// ---- 查詢 ----

/** `visit`：使用者換了圓心，留一筆瀏覽紀錄，按上一頁回得去。 */
async function select(place: Place, { filter = state.filter, visit = false } = {}): Promise<void> {
  state.busy?.abort();
  const mine = new AbortController();
  state.busy = mine;
  state.place = place;
  state.filter = { ...filter };
  $("result").setAttribute("aria-busy", "true");
  $("problem").hidden = true;
  $("search-status").textContent = t.loading(place.name);
  try {
    const traffic = await engine.load([place.lon, place.lat], mine.signal);
    if (state.busy !== mine) return;
    state.busy = null;
    state.all = engine.summary(NO_FILTER);
    $("search-status").textContent = "";
    $("traffic").textContent = t.traffic(traffic.bytes, output("accidents").bytes);
    if (visit) history.pushState(null, "", location.href);
    render();
    $("announce").textContent = t.announce(place.name, state.all.count);
  } catch (error) {
    if (state.busy !== mine) return;
    state.busy = null;
    broken(error);
  }
}

/** 查詢沒成功：收起上一個地點的數字，只留名稱、原因與重試，不讓人看錯或匯出錯的。 */
function broken(error: unknown): void {
  state.all = null;
  if (state.place) $("name").textContent = state.place.name;
  $("result").dataset["empty"] = "";
  $("result").removeAttribute("aria-busy");
  $("bar").hidden = true;
  fail(error);
}

function fail(error: unknown): void {
  console.error(error);
  $("search-status").textContent = "";
  $("problem").hidden = false;
  $("problem").querySelector("span")!.textContent = t.failed;
}

// ---- 畫面 ----

const buttons = OPTIONS.map((o) => {
  const bar = h("i");
  const count = h("span");
  const button = h("button", { type: "button", className: "option" }, h("span", {}, o.label), count, bar);
  button.addEventListener("click", () => {
    state.filter = { ...state.filter, [o.facet]: state.filter[o.facet] + (has(state.filter, o) ? -o.mask : o.mask) };
    render();
  });
  const group = document.querySelector(`[data-facet="${o.facet}"]`)!;
  group.insertBefore(button, group.querySelector("p"));
  return { o, button, count, bar };
});

const svg = (tag: string, attributes: Record<string, number | string>): SVGElement => {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attributes)) node.setAttribute(k, String(v));
  return node;
};
const months = Array.from({ length: 96 }, (_, i) => {
  const bar = svg("rect", { x: i + 0.08, width: 0.84, y: 40, height: 0 });
  const group = svg("g", {});
  // 整欄都能指到，不用對準矮矮的長條。
  group.append(svg("rect", { x: i, width: 1, y: 0, height: 40, class: "hit" }), bar);
  group.addEventListener("pointerenter", () => {
    const value = state.current?.months[i] ?? 0;
    $("peak").textContent = t.month(FIRST_YEAR + Math.floor(i / 12), (i % 12) + 1, value);
  });
  $<SVGElement>("months").append(group);
  return bar;
});
$("months").addEventListener("pointerleave", () => showPeak());
$("axis").append(...Array.from({ length: 8 }, (_, k) => h("li", {}, String(FIRST_YEAR + k))));

function showPeak(): void {
  const values = state.current?.months ?? [];
  const most = Math.max(0, ...values);
  const at = values.indexOf(most);
  $("peak").textContent = most ? t.peak(FIRST_YEAR + Math.floor(at / 12), (at % 12) + 1, most) : t.noMonths;
}

function describeFilter(): string {
  const facets: Facet[] = ["slots", "parties", "kinds", "years"];
  return facets
    .map((facet) => OPTIONS.filter((o) => o.facet === facet && has(state.filter, o)).map((o) => o.label).join(t.or))
    .filter(Boolean)
    .join(t.and);
}

function whereIs(c: Cell, kind: Place["kind"]): string {
  const [x, y] = [(c.column + 0.5) * CELL_M, (c.row + 0.5) * CELL_M];
  return t.place(Math.hypot(x, y), (Math.atan2(y, x) * 180) / Math.PI, kind);
}

function render(): void {
  // 載入中先記住選項，查完會一起畫。
  if (state.busy || !state.place || !state.all) return;
  const { place, all } = state;
  const s = engine.summary(state.filter);
  state.current = s;
  const active = Object.values(state.filter).some(Boolean);

  $("name").textContent = place.name;
  $("name").lang = (place.kind === "point" ? t : zh).page.lang; // 校名、站名在英文頁也是中文
  const words = t.answer(all.count, place.kind);
  $("answer").replaceChildren(words.before, h("strong", {}, words.number), words.after);
  const [morning = 0, , afternoon = 0] = slotCounts(all);
  $("commute").textContent = all.count ? t.commute(morning + afternoon, all.count) : "";
  $("figures").replaceChildren(
    ...([
      [t.figures.dead, t.people(all.dead)],
      [t.figures.injured, t.people(all.injured)],
      [t.figures.walker, t.crashes(all.parties[0]!)],
      [t.figures.bicycle, t.crashes(all.parties[1]!)],
    ] as const).map(([name, value]) => h("div", {}, h("dt", {}, name), h("dd", {}, value))),
  );
  const empty = all.count === 0;
  $("few").hidden = empty ? place.kind !== "point" : all.count >= MIN_RANKED;
  $("few").textContent = empty ? t.emptyPoint : t.few(all.count);

  const most: Record<string, number> = {};
  for (const { o } of buttons) most[o.facet] = Math.max(most[o.facet] ?? 1, o.count(s));
  for (const { o, button, count, bar } of buttons) {
    const value = o.count(s);
    count.textContent = t.n(value);
    bar.style.width = `${(100 * value) / most[o.facet]!}%`;
    button.setAttribute("aria-pressed", String(has(state.filter, o)));
  }
  $("bar").hidden = !active;
  // 上面的死傷數字是全部的；篩選後的要寫在這裡，不然只剩匯出檔看得到。
  $("bar-text").textContent = active ? `${t.filtered(s.count, all.count)}${t.gap}${t.casualties(s.dead, s.injured)}` : "";

  const top = Math.max(1, ...s.months);
  for (const [i, bar] of months.entries()) {
    const height = (38 * s.months[i]!) / top;
    bar.setAttribute("height", String(height));
    bar.setAttribute("y", String(40 - height));
  }
  showPeak();
  const head = h("tr", {}, h("td", {}), ...Array.from({ length: 12 }, (_, m) => h("th", { scope: "col" }, t.monthShort(m + 1))));
  $("table").replaceChildren(
    h("thead", {}, head),
    h("tbody", {}, ...Array.from({ length: 8 }, (_, y) =>
      h("tr", {}, h("th", { scope: "row" }, String(FIRST_YEAR + y)), ...s.months.slice(y * 12, y * 12 + 12).map((v) => h("td", {}, t.n(v))))),
    ),
  );

  const ranked = s.count < MIN_RANKED ? [] : s.cells.slice(0, TOP).filter((c) => c.count >= MIN_CELL);
  $("cells-empty").hidden = ranked.length > 0;
  $("cells-empty").textContent = s.count < MIN_RANKED ? t.cellsFew(s.count) : t.cellsFlat;
  $("cells").replaceChildren(
    ...ranked.map((c, i) => {
      const button = h("button", { type: "button" }, h("span", {}, `${i + 1}`), h("span", {}, whereIs(c, place.kind)), h("span", {}, t.crashes(c.count)), h("small", {}, t.casualties(c.dead, c.injured)));
      button.addEventListener("click", () => {
        map.focusCell(c);
        $("map").scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
      });
      const [lat, lon] = [c.lat.toFixed(6), c.lon.toFixed(6)];
      const link = h("a", { href: `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=19/${lat}/${lon}`, rel: "noreferrer", target: "_blank", ariaLabel: t.openMapLabel(i + 1) }, t.openMap);
      return h("li", {}, button, link);
    }),
  );

  $("export-count").textContent = t.exportCount(s.count);
  $("export-status").textContent = "";
  for (const id of ["csv", "geojson", "card"]) $<HTMLButtonElement>(id).disabled = s.count === 0;
  $("map").setAttribute("aria-label", t.mapLabel(place.name));
  map.setScene({ lon: place.lon, lat: place.lat, accidents: engine.accidents(state.filter), cells: s.cells, ranked });
  $("limits").replaceChildren(...t.limits(place.kind).map((line) => h("li", {}, line)));
  document.title = `${place.name} | ${t.page.title}`;
  delete $("result").dataset["empty"];
  $("result").removeAttribute("aria-busy");
  writeHash();
}

// ---- 搜尋框（ARIA combobox） ----

function setupSearch(): void {
  const input = $<HTMLInputElement>("school");
  const list = $("options");
  let hits: Place[] = [];
  let active = -1;
  const close = (): void => {
    list.hidden = true;
    active = -1;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
  };
  const mark = (next: number): void => {
    active = next;
    for (const [i, item] of [...list.children].entries()) item.setAttribute("aria-selected", String(i === active));
    input.setAttribute("aria-activedescendant", `option-${active}`);
  };
  const choose = (place: Place): void => {
    input.value = "";
    close();
    $("result").focus({ preventScroll: true }); // 收起手機鍵盤，接著按 Tab 從結果開始
    void select(place, { visit: true });
  };
  const update = (): void => {
    const point = parsePoint(input.value);
    hits = point === null ? index.search(input.value) : point === "outside" ? [] : [chosen(point.lon, point.lat)!];
    list.replaceChildren(
      ...hits.map((s, i) => {
        const note = { school: t.county(s.county), station: t.station, point: t.usePoint }[s.kind];
        const item = h("li", { id: `option-${i}`, role: "option" }, h("span", { lang: (s.kind === "point" ? t : zh).page.lang }, s.name), h("small", {}, note));
        // 用 pointerdown 擋掉輸入框失焦，不然清單會先關掉。
        item.addEventListener("pointerdown", (e) => e.preventDefault());
        item.addEventListener("click", () => choose(s));
        return item;
      }),
    );
    const typed = input.value.trim();
    $("search-status").textContent = !typed ? "" : point === "outside" ? t.outside : hits.length ? t.results(hits.length) : t.noResult(typed);
    if (!hits.length) return close();
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
    mark(0);
  };
  input.addEventListener("input", update);
  input.addEventListener("focus", () => input.value && update());
  // 清單收起來，「幾筆結果」也跟著收；找不到的說明留著。
  const leave = (): void => {
    if (!list.hidden) $("search-status").textContent = "";
    close();
  };
  input.addEventListener("blur", leave);
  input.addEventListener("keydown", (e) => {
    if (e.isComposing) return; // 注音選字中的 Enter、方向鍵不攔
    if (e.key === "Escape") leave();
    else if (e.key === "Enter" && !list.hidden) choose(hits[active]!);
    else if (e.key === "ArrowDown" && !list.hidden) mark((active + 1) % hits.length);
    else if (e.key === "ArrowUp" && !list.hidden) mark((active - 1 + hits.length) % hits.length);
    else return;
    e.preventDefault();
  });
}

// ---- 匯出 ----

/** 匯出檔用到的來源：事故八個年度的顯名合成一行，再加圓心的來源（自選位置沒有），都照原文。 */
function credits(lines: string[], kind: Place["kind"]): string[] {
  const centre = { school: "各級學校範圍圖", station: "車站", point: "" }[kind];
  const years = lines.flatMap((l) => /^內政部警政署 (\d+)年 傷亡道路交通事故資料$/.exec(l)?.[1] ?? []);
  return [`內政部警政署 ${years[0]}–${years.at(-1)}年 傷亡道路交通事故資料`, ...(centre ? lines.filter((l) => l.includes(centre)) : [])];
}

function setupExport(): void {
  const save = (blob: Blob, ext: string): void => {
    const url = URL.createObjectURL(blob);
    const file = t.file(state.place!.name, ext);
    h("a", { href: url, download: file }).click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    $("export-status").textContent = t.exported(file);
  };
  const context = (): Context => {
    const now = new Date();
    return {
      name: state.place!.name,
      kind: state.place!.kind,
      center: [state.place!.lon, state.place!.lat],
      filter: describeFilter(),
      filters: OPTIONS.filter((o) => has(state.filter, o)).length,
      today: [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((v) => String(v).padStart(2, "0")).join("-"),
      sources: credits(provenance.attribution, state.place!.kind),
      license: { title: t.license(provenance.license.title, provenance.license.id), url: provenance.license.url },
    };
  };
  const on = (id: string, run: () => void | Promise<void>): void => {
    $(id).addEventListener("click", () => void Promise.resolve(run()).catch(fail));
  };
  on("csv", () => save(new Blob([toCsv(engine.accidents(state.filter), context(), t)], { type: "text/csv;charset=utf-8" }), "csv"));
  on("geojson", () => save(new Blob([toGeoJson(engine.accidents(state.filter), context(), t)], { type: "application/geo+json" }), "geojson"));
  on("card", async () => {
    // 篩選面板上的件數不套用自己那組；圖卡上沒有按鈕，要用全部篩選後的件數。
    const rows = engine.accidents(state.filter);
    const slots = SLOT_GROUPS.map(([from, to]) => rows.filter((a) => a.time >= clockOf(from) && a.time < clockOf(to)).length);
    const parties = t.parties.map((_, k) => rows.filter((a) => (a.parties >> k) & 1).length);
    save(await toCard(state.current!, slots, parties, context(), t, getComputedStyle(document.body).fontFamily), "png");
  });
}

// ---- 全台點位：三百萬點約 3 MB，按了才下載 ----

function setupTaiwan(): void {
  const button = $<HTMLButtonElement>("taiwan");
  const file = output("accidents-overview");
  button.textContent = t.taiwan(file.records ?? 0, file.bytes);
  map.pointsChanged = (kind) => ($("drawn").textContent = t.drawn(file.records ?? 0, kind));
  button.addEventListener("click", async () => {
    if (map.renderer) return map.showTaiwan();
    button.disabled = true;
    button.textContent = t.taiwanLoading;
    try {
      const res = await fetch(base + file.file);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const points = await decodePoints(new Uint8Array(await res.arrayBuffer()));
      await map.setPoints(points, new URLSearchParams(location.search).get("renderer") === "canvas2d");
      button.textContent = t.taiwanShow;
      map.showTaiwan();
    } catch (error) {
      button.textContent = t.taiwan(file.records ?? 0, file.bytes);
      fail(error);
    }
    button.disabled = false;
  });
}

// ---- 啟動 ----

async function start(): Promise<void> {
  $("problem").hidden = true;
  const lists = Promise.all([json<GeoJSON>("schools.geojson"), json<GeoJSON>("stations.geojson")]);
  provenance = await json<Provenance>("provenance.json");
  engine = await Engine.create(fetch(new URL("query.wasm", import.meta.url)), base + output("accidents").file, base + output("accidents-index").file);
  void engine.ready().catch(() => {}); // 先抓索引；真的失敗時 select 會再報一次
  const places = (await lists).flatMap(({ features }, i) =>
    features
      .filter((f) => !f.properties.exit) // 捷運出入口不當圓心
      .map((f): Place => {
        const [lon, lat] = f.geometry.coordinates;
        return { kind: i ? "station" : "school", name: f.properties.name.replaceAll("_", " "), county: f.properties.county ?? "", lon, lat };
      }),
  );
  index = new PlaceIndex(places, (p) => (english ? t.county(p.county) : ""));
  $("sources").replaceChildren(...provenance.attribution.map((line) => h("li", {}, line)));
  setupSearch();
  setupExport();
  setupTaiwan();
  const open = (): void => {
    const { place, filter } = readHash();
    void select(place ?? index.places.find((p) => p.name === DEFAULT_SCHOOL) ?? index.places[0]!, { filter });
  };
  map.picked = (lon, lat) => {
    const place = chosen(lon, lat);
    if (place) void select(place, { visit: true });
  };
  addEventListener("hashchange", open);
  open();
}

interface GeoJSON {
  features: { geometry: { coordinates: [number, number] }; properties: { name: string; county?: string; exit?: boolean } }[];
}

$("caution").textContent = t.caution;
$("retry").textContent = t.retry;
$("retry").addEventListener("click", () => (state.place ? void select(state.place) : void start().catch(broken)));
$("clear").addEventListener("click", () => {
  state.filter = { ...NO_FILTER };
  render();
  $("filters-title").focus({ preventScroll: true }); // 按鈕收起來了，焦點留在篩選這一區
});
$("zoom-in").addEventListener("click", () => map.zoom(1.6));
$("zoom-out").addEventListener("click", () => map.zoom(1 / 1.6));
$("home").addEventListener("click", () => map.showScene());
start().catch(broken);
