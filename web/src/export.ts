// 匯出：CSV、GeoJSON 的內容與圖卡。CSV 與 GeoJSON 不碰 DOM，可以在 Node 裡測。

import { FIRST_YEAR, type Accident, type Summary } from "./core.ts";
import type { Strings } from "./strings.ts";

export interface Context {
  name: string;
  center: readonly [number, number];
  /** 目前篩選條件的文字；沒有篩選是空字串。 */
  filter: string;
  /** 匯出日期 yyyy-mm-dd。 */
  today: string;
  sources: string[];
  license: { title: string; url: string };
}

const pad = (value: number, width = 2): string => String(value).padStart(width, "0");
const day = (date: number): string => `${Math.floor(date / 10000)}-${pad(Math.floor(date / 100) % 100)}-${pad(date % 100)}`;
const clock = (time: number): string => `${pad(Math.floor(time / 10000))}:${pad(Math.floor(time / 100) % 100)}:${pad(time % 100)}`;
/** -1 是原始欄位無法解析，留白，不要寫成 0。 */
const known = (value: number): number | null => (value < 0 ? null : value);

function partyNames(mask: number, t: Strings): string[] {
  return t.parties.filter((_, k) => (mask >> k) & 1);
}

/** 文字以這些字元開頭時試算表會當成公式執行，前面補單引號。數值欄位不經過這裡。 */
export function safeText(value: string): string {
  return /^[\s]*[=+\-@＝＋－＠]|^[\t\r\n]/.test(value) ? `'${value}` : value;
}

function field(value: string | number | null): string {
  if (value === null) return "";
  if (typeof value === "number") return String(value);
  const s = safeText(value);
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

/** 開頭的說明行不能有逗號、引號或換行，才不會被切成好幾欄。 */
function notes(c: Context, count: number, t: Strings): string[] {
  return [
    t.scope(c.name),
    `${t.years}　${c.filter || t.noFilter}　${t.countNote(count)}　${t.exportedOn(c.today)}`,
    t.caution,
    ...t.limits,
    ...c.sources.map((s) => `${t.sourceLabel}：${s}`),
    `${t.licenseLabel}：${c.license.title} ${c.license.url}`,
  ].map((line) => `# ${line.replaceAll(",", "，").replaceAll('"', "”").replaceAll(/[\r\n]+/g, " ")}`);
}

export function toCsv(rows: Accident[], c: Context, t: Strings): string {
  const body = rows.map((a) =>
    [day(a.date), clock(a.time), `A${a.class}`, known(a.dead), known(a.injured), t.kinds[a.kind] ?? "", partyNames(a.parties, t).join("、"), a.lon, a.lat]
      .map(field)
      .join(","),
  );
  return `\uFEFF${[...notes(c, rows.length, t), t.columns.join(","), ...body].join("\r\n")}\r\n`;
}

export function toGeoJson(rows: Accident[], c: Context, t: Strings): string {
  return JSON.stringify({
    type: "FeatureCollection",
    metadata: {
      scope: t.scope(c.name),
      center: c.center,
      radius_m: 500,
      years: [FIRST_YEAR, FIRST_YEAR + 7],
      filter: c.filter || t.noFilter,
      count: rows.length,
      exported: c.today,
      caution: t.caution,
      limits: t.limits,
      sources: c.sources,
      license: c.license,
    },
    features: rows.map((a) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [a.lon, a.lat] },
      properties: {
        date: day(a.date),
        time: clock(a.time),
        class: `A${a.class}`,
        dead: known(a.dead),
        injured: known(a.injured),
        kind: t.kinds[a.kind] ?? null,
        parties: partyNames(a.parties, t),
      },
    })),
  });
}

/** 依寬度折行；中文逐字、英數連在一起。 */
function wrap(ctx: CanvasRenderingContext2D, text: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const piece of text.match(/[\w.:/–-]+|./gu) ?? []) {
    if (line && ctx.measureText(line + piece).width > width) {
      // 標點不放行首。
      if (/^[，。、；：）]$/.test(piece)) {
        lines.push(line + piece);
        line = "";
        continue;
      }
      lines.push(line);
      line = "";
    }
    line += piece;
  }
  if (line) lines.push(line);
  return lines;
}

/** 1080×1350 的圖卡。固定用淺色，不跟著深色模式。`slots`、`parties` 是套用全部篩選後的件數。 */
export async function toCard(s: Summary, slots: number[], parties: number[], c: Context, t: Strings, font: string): Promise<Blob> {
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [1080, 1350];
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("瀏覽器不支援 Canvas");
  const [ink, muted, accent, paper, rule] = ["#1a1a1a", "#5f5f5f", "#2d5a8e", "#fafaf8", "#d9d5cd"];
  const [left, right] = [72, 1008];
  const write = (text: string, x: number, y: number, px: number, color = ink, weight = 400, align: CanvasTextAlign = "left"): number => {
    ctx.font = `${weight} ${px}px ${font}`;
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.fillText(text, x, y);
    return ctx.measureText(text).width;
  };
  const line = (y: number): void => {
    ctx.fillStyle = rule;
    ctx.fillRect(left, y, right - left, 2);
  };
  ctx.fillStyle = paper;
  ctx.fillRect(0, 0, 1080, 1350);

  write(t.card.title, left, 104, 30, accent, 600);
  ctx.font = `600 52px ${font}`;
  // 校名太長就縮小到一行放得下。
  write(c.name, left, 176, Math.floor(Math.min(52, (52 * (right - left)) / ctx.measureText(c.name).width)), ink, 600);
  let y = 240;
  const number = write(t.n(s.count), left, y + 112, 148, ink, 600);
  write(t.card.unit, left + number + 20, y + 112, 44);
  write(t.years, right, y + 64, 30, muted, 400, "right");
  write(t.card.casualties(s.dead, s.injured), right, y + 110, 30, ink, 400, "right");
  y += 156;
  write(c.filter || t.noFilter, left, y + 8, 28, muted);
  y += 44;
  line(y);

  const bars = (title: string, labels: string[], values: number[], x: number, width: number, top: number): void => {
    write(title, x, top, 28, ink, 600);
    const most = Math.max(1, ...values);
    for (const [i, label] of labels.entries()) {
      const at = top + 48 + i * 44;
      const value = values[i] ?? 0;
      write(label, x, at, 24);
      write(t.n(value), x + width, at, 24, ink, 400, "right");
      ctx.fillStyle = accent;
      ctx.fillRect(x, at + 9, (width * value) / most, 5);
    }
  };
  bars(t.card.slots, t.slots, slots, left, 440, y + 56);
  bars(t.card.parties, t.parties, parties, 568, 440, y + 56);

  const base = 1036;
  write(t.card.months, left, base - 128, 28, ink, 600);
  const most = Math.max(1, ...s.months);
  const step = (right - left) / s.months.length;
  ctx.fillStyle = accent;
  for (const [i, value] of s.months.entries()) {
    const height = (value / most) * 104;
    ctx.fillRect(left + i * step, base - height, step - 2, height);
  }
  line(base);
  for (let k = 0; k < 8; k += 1) write(String(FIRST_YEAR + k), left + k * 12 * step, base + 32, 22, muted);

  y = base + 84;
  ctx.font = `400 23px ${font}`;
  const foot = [t.caution, `${t.sourceLabel}：${c.sources.join("；")}`, `${t.licenseLabel}：${c.license.title}　${t.exportedOn(c.today)}　${t.scope("").trim()}`];
  for (const [i, text] of foot.entries()) {
    for (const part of wrap(ctx, text, right - left)) {
      write(part, left, y, 23, i ? muted : ink);
      ctx.font = `400 23px ${font}`;
      y += 32;
    }
    y += 6;
  }
  return new Promise((done, fail) => canvas.toBlob((blob) => (blob ? done(blob) : fail(new Error("圖卡產生失敗"))), "image/png"));
}
