// 地圖：三層畫布（行政界線、全台點位、圓圈與圓內事故）與拖曳、縮放、鍵盤操作。

import type { Basemap } from "./basemap.ts";
import { CELL_M, RADIUS_M, type Accident, type Cell } from "./core.ts";
import { createPointRenderer, type PointData, type PointRenderer } from "./points.ts";
import { View, worldX, worldY } from "./view.ts";

export interface Scene {
  name: string;
  lon: number;
  lat: number;
  accidents: Accident[];
  cells: Cell[];
  /** 要標號的前幾格。 */
  ranked: Cell[];
}

const TAIWAN = [119.3, 21.8, 122.1, 25.4] as const;

function rgb(value: string): [number, number, number] {
  const n = Number.parseInt(value.trim().slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
}

export class MapView {
  #host: HTMLElement;
  #base: CanvasRenderingContext2D;
  #top: CanvasRenderingContext2D;
  #basemap: Basemap;
  #view = new View();
  #scene: Scene | null = null;
  #points: PointRenderer | null = null;
  #highlight: Cell | null = null;
  #frame = 0;
  #follow: "school" | "taiwan" | "free" = "school";

  constructor(host: HTMLElement, basemap: Basemap) {
    this.#host = host;
    this.#basemap = basemap;
    const layer = (): CanvasRenderingContext2D => {
      const canvas = document.createElement("canvas");
      host.append(canvas);
      const context = canvas.getContext("2d");
      if (!context) throw new Error("瀏覽器不支援 Canvas");
      return context;
    };
    this.#base = layer();
    this.#top = layer();
    basemap.changed = () => this.redraw();
    new ResizeObserver(() => {
      this.#view.width = Math.max(1, host.clientWidth);
      this.#view.height = Math.max(1, host.clientHeight);
      // 還沒手動移動過就維持原本的取景。
      if (this.#follow === "school") this.showSchool();
      else if (this.#follow === "taiwan") this.showTaiwan();
      this.redraw();
    }).observe(host);
    matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => this.redraw());
    this.#listen();
  }

  get renderer(): PointRenderer["kind"] | null {
    return this.#points?.kind ?? null;
  }

  async setPoints(data: PointData, force2d: boolean): Promise<void> {
    const lost = (): void => {
      void this.setPoints(data, true);
    };
    const next = await createPointRenderer(data, lost, force2d);
    this.#points?.canvas.remove();
    this.#points?.destroy();
    this.#points = next;
    this.#top.canvas.before(next.canvas);
    this.redraw();
  }

  setScene(scene: Scene): void {
    const moved = this.#scene?.lon !== scene.lon || this.#scene.lat !== scene.lat;
    this.#scene = scene;
    this.#highlight = null;
    if (moved) this.showSchool();
    this.redraw();
  }

  showSchool(): void {
    if (!this.#scene) return;
    this.#follow = "school";
    this.#view.fitCircle(this.#scene.lon, this.#scene.lat, RADIUS_M);
    this.redraw();
  }

  showTaiwan(): void {
    this.#follow = "taiwan";
    this.#view.fitBounds(...TAIWAN);
    this.redraw();
  }

  focusCell(cell: Cell): void {
    this.showSchool();
    this.#highlight = cell;
  }

  zoom(factor: number): void {
    this.#follow = "free";
    this.#view.zoomBy(factor);
    this.redraw();
  }

  redraw(): void {
    this.#frame ||= requestAnimationFrame(() => {
      this.#frame = 0;
      this.#draw();
    });
  }

  #listen(): void {
    const host = this.#host;
    const held = new Map<number, [number, number]>();
    const local = (e: PointerEvent | WheelEvent): [number, number] => {
      const box = host.getBoundingClientRect();
      return [e.clientX - box.left, e.clientY - box.top];
    };
    host.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      held.set(e.pointerId, local(e));
      host.setPointerCapture(e.pointerId);
    });
    host.addEventListener("pointermove", (e) => {
      const last = held.get(e.pointerId);
      // 單指留給頁面捲動，兩指才動地圖。
      if (!last || (e.pointerType === "touch" && held.size < 2)) return;
      const now = local(e);
      held.set(e.pointerId, now);
      const other = [...held].find(([id]) => id !== e.pointerId)?.[1];
      this.#follow = "free";
      if (other) {
        const spread = (p: [number, number]): number => Math.max(1, Math.hypot(p[0] - other[0], p[1] - other[1]));
        this.#view.panBy((now[0] - last[0]) / 2, (now[1] - last[1]) / 2);
        this.#view.zoomBy(spread(now) / spread(last), (now[0] + other[0]) / 2, (now[1] + other[1]) / 2);
      } else {
        this.#view.panBy(now[0] - last[0], now[1] - last[1]);
      }
      this.redraw();
    });
    for (const type of ["pointerup", "pointercancel"] as const) host.addEventListener(type, (e) => held.delete(e.pointerId));
    host.addEventListener("wheel", (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      this.#follow = "free";
      this.#view.zoomBy(2 ** (-e.deltaY / 200), ...local(e));
      this.redraw();
    }, { passive: false });
    host.addEventListener("keydown", (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const pan: Record<string, [number, number]> = { ArrowLeft: [60, 0], ArrowRight: [-60, 0], ArrowUp: [0, 60], ArrowDown: [0, -60] };
      const move = pan[e.key];
      if (move) {
        this.#follow = "free";
        this.#view.panBy(...move);
        this.redraw();
      } else if (e.key === "+" || e.key === "=") this.zoom(1.5);
      else if (e.key === "-") this.zoom(1 / 1.5);
      else if (e.key === "0") this.showSchool();
      else return;
      e.preventDefault();
    });
  }

  #clear(ctx: CanvasRenderingContext2D): void {
    const { width, height } = this.#view;
    const ratio = devicePixelRatio;
    const [w, h] = [Math.round(width * ratio), Math.round(height * ratio)];
    if (ctx.canvas.width !== w) ctx.canvas.width = w;
    if (ctx.canvas.height !== h) ctx.canvas.height = h;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
  }

  #draw(): void {
    const style = getComputedStyle(this.#host);
    const color = (name: string): string => style.getPropertyValue(name).trim();
    const view = this.#view;
    this.#clear(this.#base);
    this.#basemap.draw(this.#base, view, color("--map-line"));
    this.#points?.draw(view, rgb(color("--ink")));

    const ctx = this.#top;
    this.#clear(ctx);
    const paper = color("--paper");
    const ink = color("--ink");
    ctx.font = `12px ${style.fontFamily}`;
    this.#basemap.drawLabels(ctx, ink, paper);
    const scene = this.#scene;
    if (!scene) return;
    const metre = view.pixelsPerMetre();
    const [cx, cy] = view.toScreen(worldX(scene.lon), worldY(scene.lat));
    const at = (p: { lon: number; lat: number }): [number, number] => view.toScreen(worldX(p.lon), worldY(p.lat));
    const accent = color("--accent");

    // 拉遠到圓圈只剩幾個像素時，只留一個標記。
    if (RADIUS_M * metre < 12) {
      ctx.fillStyle = accent;
      ctx.fillRect(cx - 5, cy - 5, 10, 10);
      ctx.strokeStyle = paper;
      ctx.lineWidth = 2;
      ctx.strokeRect(cx - 5, cy - 5, 10, 10);
      return;
    }
    const side = CELL_M * metre;
    const most = scene.cells[0]?.count ?? 1;
    ctx.fillStyle = accent;
    for (const c of scene.cells) {
      const [x, y] = at(c);
      ctx.globalAlpha = 0.05 + 0.4 * (c.count / most);
      ctx.fillRect(x - side / 2, y - side / 2, side, side);
    }
    ctx.globalAlpha = 0.55;
    const dot = Math.min(4, Math.max(1.25, 2.2 * metre));
    for (const a of scene.accidents) {
      if (a.class === 1) continue;
      const [x, y] = at(a);
      ctx.beginPath();
      ctx.arc(x, y, dot, 0, 7);
      ctx.fill();
    }
    // 死亡事故用形狀區分，不另外用顏色。
    ctx.globalAlpha = 1;
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = ink;
    ctx.fillStyle = paper;
    for (const a of scene.accidents) {
      if (a.class !== 1) continue;
      const [x, y] = at(a);
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, 7);
      ctx.fill();
      ctx.stroke();
    }

    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(cx, cy, RADIUS_M * metre, 0, 7);
    ctx.stroke();

    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    ctx.font = `700 15px ${style.fontFamily}`;
    for (const [i, c] of scene.ranked.entries()) {
      const [x, y] = at(c);
      const on = c === this.#highlight;
      ctx.strokeStyle = ink;
      ctx.lineWidth = on ? 3 : 1;
      ctx.strokeRect(x - side / 2, y - side / 2, side, side);
      // 號碼放在格子外的左上角，描一圈底色就好，不用色塊蓋住附近的點。
      const [lx, ly] = [x - side / 2 - 5, y - side / 2 - 5];
      ctx.strokeStyle = paper;
      ctx.lineWidth = 4;
      ctx.strokeText(String(i + 1), lx, ly);
      ctx.fillStyle = ink;
      ctx.fillText(String(i + 1), lx, ly);
    }

    ctx.fillStyle = ink;
    ctx.fillRect(cx - 1, cy - 9, 2, 18);
    ctx.fillRect(cx - 9, cy - 1, 18, 2);
  }
}
