// Web Mercator 世界座標（0–1，y 向下）與畫面像素的換算。

const EARTH_M = 2 * Math.PI * 6_378_137;
/** 一個世界幾像素的上下限：全台放得進手機，到看得出一條巷子。 */
const MIN_SCALE = 2 ** 14;
const MAX_SCALE = 2 ** 27;
/** 台灣一帶：畫面中心與自選位置都不離開這個範圍。 */
const RANGE = { west: 117.5, east: 123, south: 21, north: 27 };
export const inRange = (lon: number, lat: number): boolean => lon >= RANGE.west && lon <= RANGE.east && lat >= RANGE.south && lat <= RANGE.north;

export const worldX = (lon: number): number => lon / 360 + 0.5;
export const worldY = (lat: number): number => {
  const s = Math.sin((lat * Math.PI) / 180);
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
};
const latitude = (y: number): number => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;

export class View {
  /** 畫面中心的世界座標，與一個世界的像素寬。 */
  x = 0.5;
  y = 0.5;
  scale = MIN_SCALE;
  width = 1;
  height = 1;

  toScreen(x: number, y: number): [number, number] {
    return [(x - this.x) * this.scale + this.width / 2, (y - this.y) * this.scale + this.height / 2];
  }

  toWorld(px: number, py: number): [number, number] {
    return [(px - this.width / 2) / this.scale + this.x, (py - this.height / 2) / this.scale + this.y];
  }

  /** 畫面上某點的經緯度。 */
  toLonLat(px: number, py: number): [lon: number, lat: number] {
    const [x, y] = this.toWorld(px, py);
    return [(x - 0.5) * 360, latitude(y)];
  }

  /** 畫面中心的緯度上，一公尺幾像素。 */
  pixelsPerMetre(): number {
    return this.scale / (EARTH_M * Math.cos((latitude(this.y) * Math.PI) / 180));
  }

  #clamp(): void {
    this.x = Math.min(worldX(RANGE.east), Math.max(worldX(RANGE.west), this.x));
    this.y = Math.min(worldY(RANGE.south), Math.max(worldY(RANGE.north), this.y));
  }

  panBy(dx: number, dy: number): void {
    this.x -= dx / this.scale;
    this.y -= dy / this.scale;
    this.#clamp();
  }

  /** 以畫面上某點為中心縮放。 */
  zoomBy(factor: number, px = this.width / 2, py = this.height / 2): void {
    const [x, y] = this.toWorld(px, py);
    this.scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, this.scale * factor));
    this.x = x - (px - this.width / 2) / this.scale;
    this.y = y - (py - this.height / 2) / this.scale;
    this.#clamp();
  }

  /** 圓心置中，半徑放進畫面並留一點邊。 */
  fitCircle(lon: number, lat: number, radius: number): void {
    this.x = worldX(lon);
    this.y = worldY(lat);
    this.scale *= (Math.min(this.width, this.height) * 0.45) / (radius * this.pixelsPerMetre());
  }

  fitBounds(west: number, south: number, east: number, north: number): void {
    const [x0, x1, y0, y1] = [worldX(west), worldX(east), worldY(north), worldY(south)];
    this.x = (x0 + x1) / 2;
    this.y = (y0 + y1) / 2;
    this.scale = Math.max(MIN_SCALE, 0.95 * Math.min(this.width / (x1 - x0), this.height / (y1 - y0)));
  }
}
