// 找圓心：學校與車站用名稱搜尋（把常見的寫法差異拉平後，每個關鍵字都要出現），或直接輸入座標。

import { inRange } from "./view.ts";

export type PlaceKind = "school" | "station" | "point";

export interface Place {
  kind: PlaceKind;
  name: string;
  /** 學校所在縣市；車站與自選位置是空字串。 */
  county: string;
  lon: number;
  lat: number;
}

const ALIASES: [RegExp, string][] = [
  [/臺/g, "台"],
  [/國民(中|小)學/g, "國$1"],
  [/國民中小學/g, "國中小"],
  [/高級(中學|中等學校)/g, "高中"],
  [/高級(工業|商業|家事|農工|工商|商工)職業學校/g, "高職"],
  [/大學附設/g, "大附設"],
  [/(車|火車)站/g, "站"],
];

export function normalize(text: string): string {
  return ALIASES.reduce((s, [from, to]) => s.replace(from, to), text.normalize("NFKC").toLowerCase());
}

/** 自選位置的座標取整到小數 4 位（約 11 公尺）：網址、查詢、匯出都用同一個值，也不留太細的位置。 */
export const roundPoint = (value: number): number => Math.round(value * 1e4) / 1e4;

/** 讀「22.8881, 120.4831」這類座標，經緯度順序對調也認得。不是座標回傳 null，不在台灣一帶回傳 "outside"。 */
export function parsePoint(text: string): { lon: number; lat: number } | "outside" | null {
  const found = /^\(?\s*(\d{1,3}(?:\.\d+)?)\s*°?\s*[ne]?\s*[,、\s]\s*(\d{1,3}(?:\.\d+)?)\s*°?\s*[ne]?\s*\)?$/.exec(text.normalize("NFKC").trim().toLowerCase());
  if (!found) return null;
  const [a, b] = [Number(found[1]), Number(found[2])];
  const [lon, lat] = a > b ? [a, b] : [b, a];
  return inRange(lon, lat) ? { lon: roundPoint(lon), lat: roundPoint(lat) } : "outside";
}

export class PlaceIndex {
  readonly places: Place[];
  #keys: string[];

  /** `also`：名稱以外也能拿來搜尋的字，例如英文縣市名。 */
  constructor(places: Place[], also: (p: Place) => string = () => "") {
    this.places = places;
    this.#keys = places.map((p) => normalize(`${p.county}${p.name} ${also(p)}`.trimEnd()));
  }

  search(query: string, limit = 8): Place[] {
    const words = normalize(query).split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    const hits: [number, Place][] = [];
    for (const [i, key] of this.#keys.entries()) {
      if (words.every((w) => key.includes(w))) hits.push([key.length, this.places[i]!]);
    }
    // 名稱越短，和輸入越接近（「旗山國小」排在「旗山國小某分校」前面）。
    hits.sort((a, b) => a[0] - b[0]);
    return hits.slice(0, limit).map(([, p]) => p);
  }

  /** 網址裡的座標找回學校或車站；差太遠就當作沒有。 */
  nearest(lon: number, lat: number): Place | undefined {
    const gap = (p: Place): number => Math.hypot(p.lon - lon, p.lat - lat);
    const best = this.places.reduce<Place | undefined>((a, b) => (a && gap(a) <= gap(b) ? a : b), undefined);
    return best && gap(best) < 0.0005 ? best : undefined;
  }
}
