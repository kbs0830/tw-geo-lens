// 中文的介面、匯出檔與圖卡文字。英文在 english.ts，兩份形狀相同（型別是 Strings），少一句編譯就不會過。

import type { PlaceKind } from "./search.ts";

const int = new Intl.NumberFormat("zh-TW");
const n = (value: number): string => int.format(value);
const size = (bytes: number): string => (bytes < 1e6 ? `${n(Math.round(bytes / 1000))} KB` : `${(bytes / 1e6).toFixed(1)} MB`);
const CENTRE: Record<PlaceKind, string> = { school: "校園中心", station: "車站位置", point: "選的位置" };
const DIRECTIONS = ["東", "東北", "北", "西北", "西", "西南", "南", "東南"];

export const zh = {
  n,
  size,
  years: "2018–2025 年",
  /** 標點：清單、同一組篩選之間、不同組之間、標籤與內容之間、句子之間的空格。 */
  list: "、",
  or: "、",
  and: "；",
  colon: "：",
  gap: "　",
  /** 匯出檔說明行裡的半形逗號換成這個，才不會被切成好幾欄。 */
  comma: "，",

  /** index.html 裡的 {{鍵}}，打包時（web/build.mjs）代入。 */
  page: {
    lang: "zh-Hant-TW",
    otherLang: "en",
    otherPage: "en/",
    otherName: "English",
    title: "學校 500 公尺內的交通事故",
    description: "輸入校名、車站或座標，看周邊 500 公尺內 2018–2025 年的傷亡交通事故：件數、上放學時段、當事者、集中位置，可匯出 CSV、GeoJSON 與圖卡。",
    skip: "跳到結果",
    site: "TW Geo Lens",
    search: "校名、車站或座標",
    hint: "例如 旗山國小、左營車站",
    filters: "篩選",
    filtersHint: "點一列就只看那一類，可以多選。每列件數已套用其他組的篩選。",
    clear: "清除篩選",
    slots: "時段",
    parties: "當事者",
    partiesHint: "一件事故可能有多種，加起來會超過總件數。",
    kinds: "事故類型",
    years: "年份",
    map: "地圖",
    mapHint: "每點是一件事故，圓環是死亡事故，方格越深件數越多。點一下地圖就改查那個位置，按上一頁回到原本的。拖曳移動；Ctrl＋滾輪或兩指縮放；選取地圖後可用方向鍵、＋、－，按 Enter 查畫面中央。",
    zoomIn: "放大",
    zoomOut: "縮小",
    home: "回到中心點",
    trend: "每月件數",
    table: "看每月數字",
    cells: "事故集中的位置",
    cellsHint: "把範圍切成 50 公尺見方的格子，列出件數最多的幾格。格線怎麼切會影響結果，同一個路口可能分在兩格。",
    export: "匯出",
    csv: "CSV 試算表",
    geojson: "GeoJSON 圖資",
    card: "PNG 圖卡",
    about: "資料與限制",
    sources: "資料來源",
    noscript: "這個頁面需要 JavaScript 才能查詢。",
  },

  loading: (name: string) => `正在查 ${name}`,
  failed: "資料沒有載入成功。請確認網路後再試一次。",
  retry: "再試一次",
  noResult: (query: string) => `找不到「${query}」。試試只打校名的一部分，例如「旗山」，或輸入座標「22.8881, 120.4831」。`,
  usePoint: "查這個座標",
  outside: "這個座標不在台灣範圍內。順序是緯度、經度，例如 22.8881, 120.4831。",
  station: "車站",
  county: (name: string) => name,
  /** 自選位置的名稱。座標取整到小數 4 位，約 11 公尺。 */
  point: (lat: number, lon: number) => `自選位置 ${lat.toFixed(4)}°N ${lon.toFixed(4)}°E`,
  announce: (name: string, count: number) => `${name}：${n(count)} 件傷亡事故`,
  results: (count: number) => `${count} 筆結果，用上下鍵選擇`,

  answer: (count: number, kind: PlaceKind) =>
    count
      ? { before: `${CENTRE[kind]} 500 公尺內，2018–2025 年有`, number: n(count), after: "件傷亡事故" }
      : { before: `${CENTRE[kind]} 500 公尺內，2018–2025 年`, number: "沒有", after: "傷亡事故紀錄" },
  emptyPoint: "選的位置若在海上或台灣以外，查不到是正常的，不代表那裡安全。",
  commute: (count: number, total: number) =>
    `其中 ${n(count)} 件（${Math.round((100 * count) / total)}%）在上學 07:00–08:00 或放學 16:00–17:30，含週末與寒暑假。`,
  filtered: (count: number, total: number) => `篩選後 ${n(count)} 件，全部 ${n(total)} 件`,
  few: (count: number) => `只有 ${n(count)} 件，樣本太少，比例和趨勢都不適合拿來下結論。`,
  figures: {
    dead: "死亡（24 小時內）",
    injured: "受傷",
    walker: "有行人的事故",
    bicycle: "有自行車的事故",
  },
  people: (count: number) => `${n(count)} 人`,
  crashes: (count: number) => `${n(count)} 件`,

  slots: ["上學 07:00–08:00", "上課 08:00–16:00", "放學 16:00–17:30", "晚間 17:30–24:00", "深夜清晨 00:00–07:00"],
  kinds: ["未填", "人與車", "車與車", "單一車輛", "平交道"],
  parties: ["行人", "自行車", "微型電動車等慢車", "機車", "小客車、小貨車", "大客車、大貨車", "其他車輛"],
  year: (value: number) => `${value} 年`,

  monthShort: (month: number) => `${month} 月`,
  month: (year: number, month: number, count: number) => `${year} 年 ${month} 月：${n(count)} 件`,
  peak: (year: number, month: number, count: number) => `單月最多是 ${year} 年 ${month} 月，${n(count)} 件。`,
  noMonths: "目前的篩選沒有事故。",

  cellsFew: (count: number) => `目前只有 ${n(count)} 件，少於 30 件不排出集中位置。`,
  cellsFlat: "沒有任何一格達到 3 件，事故分散，不排出集中位置。",
  place: (metres: number, angle: number, kind: PlaceKind) =>
    metres < 25 ? CENTRE[kind] : `中心往${DIRECTIONS[Math.round(angle / 45 + 8) % 8]}約 ${n(Math.round(metres / 10) * 10)} 公尺`,
  casualties: (dead: number, injured: number) => (dead ? `死亡 ${n(dead)} 人、受傷 ${n(injured)} 人` : `受傷 ${n(injured)} 人`),
  openMap: "在 OpenStreetMap 看街道",
  openMapLabel: (rank: number) => `在 OpenStreetMap 看街道，第 ${rank} 處`,

  exportCount: (count: number) => `匯出目前篩選的 ${n(count)} 件`,
  exported: (file: string) => `已存成 ${file}`,
  traffic: (bytes: number, total: number) => `這次查詢下載 ${size(bytes)}，是全部資料 ${size(total)} 的 ${((100 * bytes) / total).toFixed(2)}%，篩選都在你的瀏覽器裡算。`,

  taiwan: (count: number, bytes: number) => `載入全台 ${n(Math.round(count / 1e4))} 萬點（${size(bytes)}）`,
  taiwanLoading: "載入中",
  taiwanShow: "看全台",
  drawn: (count: number, kind: "webgpu" | "canvas2d") =>
    `灰點是全台 ${n(count)} 件，位置取整到約 8 公尺，用 ${kind === "webgpu" ? "WebGPU" : "Canvas 2D"} 繪製。`,

  mapLabel: (name: string) => `${name}周邊事故地圖，內容與下方清單相同`,

  // 匯出檔
  file: (name: string, ext: string) => `${name}-500公尺事故.${ext}`,
  columns: ["日期", "時間", "類別", "死亡", "受傷", "事故類型", "當事者類別", "經度", "緯度"],
  radius: (kind: PlaceKind) => `${CENTRE[kind]}半徑 500 公尺（直線距離）`,
  noFilter: "沒有篩選",
  exportedOn: (date: string) => `匯出日期 ${date}`,
  countNote: (count: number) => `共 ${n(count)} 件`,
  caution: "件數多不等於比較危險：沒有人流與車流量，無法換算風險，也不能用來替學校排名。",
  limits: (kind: PlaceKind) => [
    "一列是一件事故（A1 為當場或 24 小時內有人死亡，A2 為有人受傷或超過 24 小時才死亡）；死亡欄只含 24 小時內。",
    {
      school: "圓心是校園範圍的代表點，不是校門。",
      station: "圓心是車站圖資的點位，不是出入口。",
      point: "圓心是自己選的位置，取整到小數 4 位（約 11 公尺）。",
    }[kind],
    "經緯度的大地基準來源沒有公告，當作 WGS84。",
    "事故地點是警方登記的座標，可能有偏差；填錯的座標沒有逐筆修正。",
  ],
  sourceLabel: "資料來源",
  licenseLabel: "授權",
  license: (title: string, _id: string) => title,
  card: {
    title: "周邊 500 公尺交通事故",
    manyFilters: (count: number) => `已套用 ${count} 個篩選條件，內容見 CSV`,
    unit: "件",
    casualties: (dead: number, injured: number) => `死亡 ${n(dead)} 人　受傷 ${n(injured)} 人`,
    months: "每月件數",
    slots: "時段",
    parties: "當事者（一件可能有多種）",
  },
};

export type Strings = typeof zh;
