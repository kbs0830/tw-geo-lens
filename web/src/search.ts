// 校名搜尋：把常見的寫法差異拉平後，每個關鍵字都要出現。

export interface School {
  name: string;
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
];

export function normalize(text: string): string {
  return ALIASES.reduce((s, [from, to]) => s.replace(from, to), text.normalize("NFKC").toLowerCase());
}

export class SchoolIndex {
  readonly schools: School[];
  #keys: string[];

  constructor(schools: School[]) {
    this.schools = schools;
    this.#keys = schools.map((s) => normalize(s.county + s.name));
  }

  search(query: string, limit = 8): School[] {
    const words = normalize(query).split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    const hits: [number, School][] = [];
    for (const [i, key] of this.#keys.entries()) {
      if (words.every((w) => key.includes(w))) hits.push([key.length, this.schools[i]!]);
    }
    // 校名越短，和輸入越接近（「旗山國小」排在「旗山國小某分校」前面）。
    hits.sort((a, b) => a[0] - b[0]);
    return hits.slice(0, limit).map(([, s]) => s);
  }

  /** 網址裡的座標找回學校；差太遠就當作沒有。 */
  nearest(lon: number, lat: number): School | undefined {
    const gap = (s: School): number => Math.hypot(s.lon - lon, s.lat - lat);
    const best = this.schools.reduce<School | undefined>((a, b) => (a && gap(a) <= gap(b) ? a : b), undefined);
    return best && gap(best) < 0.0005 ? best : undefined;
  }
}
