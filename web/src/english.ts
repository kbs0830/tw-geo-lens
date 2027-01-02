// 英文的介面、匯出檔與圖卡文字。學校、車站名稱與官方顯名文字保留中文。
// 會寫進匯出檔說明行的句子（caution、limits、radius、point…）不用逗號。

import type { PlaceKind } from "./search.ts";
import type { Strings } from "./strings.ts";

const int = new Intl.NumberFormat("en");
const n = (value: number): string => int.format(value);
const some = (value: number, one: string, many: string): string => `${n(value)} ${value === 1 ? one : many}`;
const size = (bytes: number): string => (bytes < 1e6 ? `${n(Math.round(bytes / 1000))} KB` : `${(bytes / 1e6).toFixed(1)} MB`);
const CENTRE: Record<PlaceKind, string> = { school: "the school centre", station: "the station", point: "the chosen point" };
const DIRECTIONS = ["east", "north-east", "north", "north-west", "west", "south-west", "south", "south-east"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const COUNTIES: Record<string, string> = {
  基隆市: "Keelung City", 臺北市: "Taipei City", 新北市: "New Taipei City", 桃園市: "Taoyuan City",
  新竹市: "Hsinchu City", 新竹縣: "Hsinchu County", 苗栗縣: "Miaoli County", 臺中市: "Taichung City",
  彰化縣: "Changhua County", 南投縣: "Nantou County", 雲林縣: "Yunlin County", 嘉義市: "Chiayi City",
  嘉義縣: "Chiayi County", 臺南市: "Tainan City", 高雄市: "Kaohsiung City", 屏東縣: "Pingtung County",
  宜蘭縣: "Yilan County", 花蓮縣: "Hualien County", 臺東縣: "Taitung County", 澎湖縣: "Penghu County",
  金門縣: "Kinmen County", 連江縣: "Lienchiang County",
};

export const en: Strings = {
  n,
  size,
  years: "2018–2025",
  list: "; ",
  or: " or ",
  and: "; ",
  colon: ": ",
  gap: " · ",
  comma: ";",

  page: {
    lang: "en",
    otherLang: "zh-Hant-TW",
    otherPage: "../",
    otherName: "中文",
    title: "Traffic crashes within 500 m of a school",
    description: "Pick a school, a station or a point in Taiwan and see the injury and fatal traffic crashes within 500 m, 2018–2025: counts, school-run hours, who was involved and where they cluster. Export CSV, GeoJSON or an image card.",
    skip: "Skip to results",
    site: "TW Geo Lens",
    search: "School, station or coordinates",
    hint: "Chinese name, or 22.8881, 120.4831",
    filters: "Filters",
    filtersHint: "Press a row to see only that group; you can press several. Each count already applies the filters of the other groups.",
    clear: "Clear filters",
    slots: "Time of day",
    parties: "Who was involved",
    partiesHint: "One crash can involve several, so these add up to more than the total.",
    kinds: "Crash type",
    years: "Year",
    map: "Map",
    mapHint: "Each dot is a crash, each ring a fatal one; darker squares have more crashes. Click the map to look at that point instead, and go back in the browser to return. Drag to move; Ctrl + wheel or two fingers to zoom. With the map focused, use the arrow keys, + and −, and Enter for the middle of the view.",
    zoomIn: "Zoom in",
    zoomOut: "Zoom out",
    home: "Back to the centre",
    trend: "Crashes per month",
    table: "Monthly figures",
    cells: "Where crashes cluster",
    cellsHint: "The circle is cut into 50 m squares and the busiest few are listed. Where the grid lines fall affects the result, and one junction can be split between two squares.",
    export: "Export",
    csv: "CSV spreadsheet",
    geojson: "GeoJSON",
    card: "PNG card",
    about: "Data and limits",
    sources: "Data sources",
    noscript: "This page needs JavaScript to run queries.",
  },

  loading: (name) => `Looking up ${name}`,
  failed: "The data did not load. Check your connection and try again.",
  retry: "Try again",
  noResult: (query) => `Nothing found for “${query}”. Names are in Chinese; part of a name is enough, for example 旗山. Coordinates also work: 22.8881, 120.4831.`,
  usePoint: "Use these coordinates",
  outside: "These coordinates are outside Taiwan. Write latitude first, for example 22.8881, 120.4831.",
  station: "Station",
  county: (name) => COUNTIES[name] ?? name,
  point: (lat, lon) => `Chosen point ${lat.toFixed(4)}°N ${lon.toFixed(4)}°E`,
  announce: (name, count) => `${name}: ${some(count, "injury or fatal crash", "injury or fatal crashes")}`,
  results: (count) => `${some(count, "result", "results")}, use the up and down keys to choose`,

  answer: (count, kind) =>
    count
      ? { before: `Within 500 m of ${CENTRE[kind]}, 2018–2025`, number: n(count), after: count === 1 ? "injury or fatal crash" : "injury or fatal crashes" }
      : { before: `Within 500 m of ${CENTRE[kind]}, 2018–2025`, number: "No", after: "injury or fatal crashes on record" },
  emptyPoint: "Finding nothing is normal for a point at sea or outside Taiwan and does not mean the place is safe.",
  commute: (count, total) =>
    `${n(count)} of them (${Math.round((100 * count) / total)}%) happened at 07:00–08:00 or 16:00–17:30, the school run, weekends and holidays included.`,
  filtered: (count, total) => `${n(count)} of ${some(total, "crash", "crashes")} after filtering`,
  few: (count) => `Only ${some(count, "crash", "crashes")}: too few for shares or trends to mean anything.`,
  figures: {
    dead: "Deaths (within 24 hours)",
    injured: "Injured",
    walker: "Crashes with a pedestrian",
    bicycle: "Crashes with a bicycle",
  },
  people: n,
  crashes: n,

  slots: ["To school 07:00–08:00", "School day 08:00–16:00", "Heading home 16:00–17:30", "Evening 17:30–24:00", "Night 00:00–07:00"],
  kinds: ["Not recorded", "Person and vehicle", "Vehicle and vehicle", "Single vehicle", "Level crossing"],
  parties: ["Pedestrians", "Bicycles", "E-mopeds and other slow vehicles", "Motorcycles and scooters", "Cars and light trucks", "Buses and heavy trucks", "Other vehicles"],
  year: (value) => String(value),

  monthShort: (month) => MONTHS[month - 1]!,
  month: (year, month, count) => `${MONTHS[month - 1]} ${year}: ${some(count, "crash", "crashes")}`,
  peak: (year, month, count) => `Busiest month: ${MONTHS[month - 1]} ${year}, ${some(count, "crash", "crashes")}.`,
  noMonths: "No crashes match the current filters.",

  cellsFew: (count) => `${some(count, "crash", "crashes")} right now. Under 30, no ranking is shown.`,
  cellsFlat: "No square has 3 or more crashes. They are spread out, so no ranking is shown.",
  place: (metres, angle, kind) =>
    metres < 25 ? `At ${CENTRE[kind]}` : `About ${n(Math.round(metres / 10) * 10)} m ${DIRECTIONS[Math.round(angle / 45 + 8) % 8]} of the centre`,
  casualties: (dead, injured) => (dead ? `${some(dead, "death", "deaths")}, ${n(injured)} injured` : `${n(injured)} injured`),
  openMap: "See the streets on OpenStreetMap",
  openMapLabel: (rank) => `See the streets on OpenStreetMap, place ${rank}`,

  exportCount: (count) => `Exports the ${some(count, "crash", "crashes")} that match the filters`,
  exported: (file) => `Saved as ${file}`,
  traffic: (bytes, total) => `This query downloaded ${size(bytes)}, ${((100 * bytes) / total).toFixed(2)}% of the full ${size(total)}. Filtering happens in your browser.`,

  taiwan: (count, bytes) => `Load all ${(count / 1e6).toFixed(2)} million points (${size(bytes)})`,
  taiwanLoading: "Loading",
  taiwanShow: "All of Taiwan",
  drawn: (count, kind) => `Grey dots are all ${n(count)} crashes in Taiwan, rounded to about 8 m and drawn with ${kind === "webgpu" ? "WebGPU" : "Canvas 2D"}.`,

  mapLabel: (name) => `Map of crashes around ${name}; the lists below hold the same content`,

  file: (name, ext) => `${name}-crashes-500m.${ext}`,
  columns: ["date", "time", "class", "deaths", "injured", "crash_type", "involved", "longitude", "latitude"],
  radius: (kind) => `Within 500 m of ${CENTRE[kind]} (straight line)`,
  noFilter: "No filters",
  exportedOn: (date) => `Exported ${date}`,
  countNote: (count) => `Crashes: ${count}`,
  caution: "More crashes does not mean more dangerous. Nobody counted the people and vehicles passing by. Without that there is no way to work out risk or to rank schools.",
  limits: (kind) => [
    "One row is one crash. A1: someone died on the spot or within 24 hours. A2: someone was injured or died after 24 hours. Deaths only count the first 24 hours.",
    {
      school: "The centre is a representative point of the school grounds and not the gate.",
      station: "The centre is the point given by the station dataset and not an entrance.",
      point: "The centre is a point you chose and is rounded to 4 decimals (about 11 m).",
    }[kind],
    "The source does not state a geodetic datum. Coordinates are treated as WGS84.",
    "Locations are as registered by the police and can be off. Wrong coordinates were not corrected one by one.",
  ],
  sourceLabel: "Source (official wording)",
  licenseLabel: "License",
  license: (_title, id) => `Open Government Data License – Taiwan (${id})`,
  card: {
    title: "Traffic crashes within 500 m",
    manyFilters: (count) => `${count} filters applied; see the CSV for the list`,
    unit: "crashes",
    casualties: (dead, injured) => `${some(dead, "death", "deaths")} · ${n(injured)} injured`,
    months: "Crashes per month",
    slots: "Time of day",
    parties: "Involved (can be several)",
  },
};
