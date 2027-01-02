// node --test web/tests/unit.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { readDirectory, tileId } from "../src/basemap.ts";
import { safeText, toCsv, toGeoJson } from "../src/export.ts";
import { decodePoints } from "../src/points.ts";
import { siteHeaders } from "../headers.mjs";
import { en } from "../src/english.ts";
import { PlaceIndex, parsePoint } from "../src/search.ts";
import { zh as t } from "../src/strings.ts";

const context = {
  name: '=HYPERLINK("x"),合成國小',
  kind: "school",
  center: [120.3, 22.65],
  filter: "行人、自行車",
  filters: 2,
  today: "2027-01-02",
  sources: ["合成來源"],
  license: { title: "合成授權", url: "https://example.com/license" },
};
const rows = [
  { lon: 120.3001, lat: 22.6502, date: 20180105, time: 70500, class: 2, dead: 0, injured: 1, kind: 1, parties: 0b1001 },
  { lon: 120.3002, lat: 22.6503, date: 20251231, time: 5, class: 1, dead: 1, injured: -1, kind: 0, parties: 0 },
];

test("CSV：BOM、說明行只有一欄、欄數固定、無法解析的死傷留白", () => {
  const text = toCsv(rows, context, t);
  assert.equal(text.charCodeAt(0), 0xfeff);
  const lines = text.slice(1).trimEnd().split("\r\n");
  const notes = lines.filter((l) => l.startsWith("# "));
  assert.ok(notes.every((l) => !/[",]/.test(l)));
  for (const part of [t.caution, "合成來源", "合成授權", "2018–2025", "行人、自行車", "2027-01-02", "共 2 件"]) {
    assert.ok(notes.some((l) => l.includes(part)), part);
  }
  const body = lines.slice(notes.length);
  assert.equal(body[0], t.columns.join(","));
  assert.equal(body[1], "2018-01-05,07:05:00,A2,0,1,人與車,行人、機車,120.3001,22.6502");
  assert.equal(body[2], "2025-12-31,00:00:05,A1,1,,未填,,120.3002,22.6503");
  assert.equal(body.length, 3);
});

test("CSV：會被當成公式的文字前面補單引號", () => {
  for (const bad of ["=1+1", "+1", "-1", "@SUM(A1)", "\t=1", "\r1", " =1", "＝1", "＋1", "－1", "＠a"]) assert.equal(safeText(bad), `'${bad}`);
  for (const good of ["人與車", "行人、機車", "A-1", ""]) assert.equal(safeText(good), good);
});

test("GeoJSON：筆數、座標順序、來源與限制都在", () => {
  const g = JSON.parse(toGeoJson(rows, context, t));
  assert.equal(g.features.length, 2);
  assert.equal(g.metadata.count, 2);
  assert.deepEqual(g.features[0].geometry.coordinates, [120.3001, 22.6502]);
  assert.deepEqual(g.features[0].properties.parties, ["行人", "機車"]);
  assert.equal(g.features[1].properties.injured, null);
  assert.equal(g.metadata.caution, t.caution);
  assert.deepEqual([g.metadata.sources, g.metadata.license, g.metadata.years], [context.sources, context.license, [2018, 2025]]);
});

test("搜尋：簡稱、臺台互通、多個關鍵字、短校名在前", () => {
  const school = (name, county, lon = 120) => ({ name, county, lon, lat: 23 });
  const index = new PlaceIndex([
    school("高雄市燕巢區燕巢國民小學尖山分校", "高雄市"),
    school("高雄市燕巢區燕巢國民小學", "高雄市"),
    school("臺北市立建國高級中學", "臺北市", 121),
  ]);
  assert.deepEqual(index.search("燕巢國小").map((s) => s.name), ["高雄市燕巢區燕巢國民小學", "高雄市燕巢區燕巢國民小學尖山分校"]);
  assert.equal(index.search("台北 建國高中").length, 1);
  assert.equal(index.search("  ").length, 0);
  assert.equal(index.search("沒有這所").length, 0);
  assert.equal(index.nearest(121.0001, 23).county, "臺北市");
  assert.equal(index.nearest(119, 23), undefined);
  assert.equal(index.nearest(Number.NaN, 23), undefined);
});

test("座標：兩種順序、全形、取整到小數 4 位；不是座標、不在台灣要分清楚", () => {
  const point = { lon: 120.4831, lat: 22.8881 };
  for (const text of ["22.88812, 120.48306", "120.48306,22.88812", "２２.８８８１，１２０.４８３１", "(22.8881°N 120.4831°E)", " 22.8881 120.4831 "]) assert.deepEqual(parsePoint(text), point, text);
  for (const text of ["旗山國小", "22.8881", "107 年 114 校", "22.8881, 120.4831, 3", ""]) assert.equal(parsePoint(text), null, text);
  for (const text of ["35.68, 139.76", "0, 0", "22.88, 20.48", "999, 999"]) assert.equal(parsePoint(text), "outside", text);
});

test("英文：除了舉例與語言切換沒有漢字；匯出檔說明行沒有逗號", () => {
  const texts = [];
  const walk = (value, key) => {
    if (typeof value === "string") texts.push([key, value]);
    else if (typeof value === "function") walk(key === "limits" ? ["school", "station", "point"].flatMap((k) => value(k)) : value.length === 1 ? value(3) : "", key);
    else for (const [k, v] of Object.entries(value)) walk(v, Number.isNaN(Number(k)) ? k : key);
  };
  walk(en, "");
  assert.ok(texts.length > 90);
  assert.deepEqual(texts.filter(([key, v]) => /\p{Script=Han}/u.test(v) && !["otherName", "noResult"].includes(key)), []);
  const notes = ["school", "station", "point"].flatMap((kind) => toCsv(rows, { ...context, name: en.point(22.8881, 120.4831), kind, filter: "", filters: 0 }, en).slice(1).split("\r\n").filter((l) => l.startsWith("# ")));
  assert.ok(notes.every((l) => !/[",]/.test(l)));
  // 逗號是寫的時候就避開，不是靠替換成分號。
  for (const line of [en.caution, ...en.limits("point"), en.radius("school"), en.countNote(1234), en.exportedOn("2027-01-02")]) assert.ok(!line.includes(","), line);
  const body = toCsv(rows, context, en).trimEnd().split("\r\n").slice(-3);
  assert.equal(body[0], "date,time,class,deaths,injured,crash_type,involved,longitude,latitude");
  assert.equal(body[1], "2018-01-05,07:05:00,A2,0,1,Person and vehicle,Pedestrians; Motorcycles and scooters,120.3001,22.6502");
});

test("標頭設定讀得出來，內容安全政策沒有放寬", () => {
  const headers = siteHeaders();
  const csp = headers["content-security-policy"];
  for (const part of ["default-src 'none'", "frame-ancestors 'none'", "require-trusted-types-for 'script'"]) assert.ok(csp.includes(part), part);
  assert.ok(!/unsafe-inline|'unsafe-eval'|https?:|\*/.test(csp));
  assert.match(headers["permissions-policy"], /geolocation=\(\)/);
  assert.equal(headers["x-content-type-options"], "nosniff");
});

test("圖磚編號照 PMTiles 規格，目錄解碼含相鄰省略", () => {
  assert.equal(tileId(0, 0, 0), 0);
  assert.deepEqual([[0, 0], [0, 1], [1, 1], [1, 0]].map(([x, y]) => tileId(1, x, y)), [1, 2, 3, 4]);
  const all = new Set(Array.from({ length: 64 }, (_, i) => tileId(3, i % 8, i >> 3)));
  assert.deepEqual([...all].sort((a, b) => a - b), Array.from({ length: 64 }, (_, i) => 21 + i));
  // 2 筆：id 5、id 300（差 295 = 0xa7 0x02）；run 1、1；長度 10、20；位移 0（存 1）、緊接（存 0）。
  const raw = Uint8Array.from([2, 5, 0xa7, 2, 1, 1, 10, 20, 1, 0]);
  assert.deepEqual(readDirectory(raw), [{ id: 5, offset: 0, length: 10, run: 1 }, { id: 300, offset: 10, length: 20, run: 1 }]);
});

test("全台點位檔：差值回繞還原、格式不符要報錯", async () => {
  const head = Buffer.alloc(36);
  head.write("TGOV");
  head.writeUInt32LE(1, 4);
  head.writeUInt32LE(3, 8);
  [0.8, 0.4, 1e-7].forEach((v, i) => head.writeDoubleLE(v, 12 + 8 * i));
  const [xs, ys] = [[10, 65535, 3], [300, 0, 40000]];
  const planes = [xs, ys].flatMap((list) => {
    const deltas = list.map((v, i) => (v - (list[i - 1] ?? 0)) & 0xffff);
    return [deltas.map((d) => d & 255), deltas.map((d) => d >> 8)];
  });
  const raw = Buffer.concat([head, ...planes.map((p) => Buffer.from(p))]);
  const data = await decodePoints(new Uint8Array(gzipSync(raw)));
  assert.deepEqual([...data.xy], [10, 300, 65535, 0, 3, 40000]);
  assert.deepEqual([data.x, data.y, data.unit], [0.8, 0.4, 1e-7]);
  await assert.rejects(decodePoints(new Uint8Array(gzipSync(raw.subarray(0, -1)))));
});
