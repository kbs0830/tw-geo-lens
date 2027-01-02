//! 圓內事故的交叉篩選與彙總。輸入是 `Catalog::scan` 給的列，不碰檔案與網路。
//!
//! 四個篩選面向：年、半小時時段、事故類型、當事者類別。每個面向是一個位元遮罩，
//! 同一面向內任一符合就算，面向之間要全部符合；遮罩 0 表示該面向不篩。

use std::collections::BTreeMap;

use tw_geo_core::geo::{metres_per_radian, offset_m};

use crate::Row;

pub const FIRST_YEAR: i32 = 2018;
pub const YEARS: usize = 8;
pub const SLOTS: usize = 48;
/// 代碼 0（沒填）到 4（平交道）。
pub const KINDS: usize = 5;
pub const PARTIES: usize = 7;
/// 熱點格的邊長（公尺），格線以圓心為原點、對齊正北。
pub const CELL_M: f64 = 50.0;

pub type Filter = [u64; 4];

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Cell {
    /// 圓心往東、往北第幾格（含負數）。
    pub column: i32,
    pub row: i32,
    pub count: u32,
    pub dead: u32,
    pub injured: u32,
    /// 格子中心。
    pub lon: f64,
    pub lat: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Summary {
    pub count: u32,
    /// 類別 A1 的件數。
    pub fatal: u32,
    pub dead: u32,
    pub injured: u32,
    /// 死傷欄位無法解析的件數（不計入死傷合計）。
    pub unparsed: u32,
    pub months: [u32; YEARS * 12],
    /// 各面向每個選項的件數：套用「其他」面向的篩選，不套用自己的，
    /// 所以選了一年之後仍看得到其他年各有幾件。
    pub years: [u32; YEARS],
    pub slots: [u32; SLOTS],
    pub kinds: [u32; KINDS],
    pub parties: [u32; PARTIES],
    /// 件數多到少，同件數依 row、column。
    pub cells: Vec<Cell>,
}

/// 這一列在四個面向上各落在哪些位元。超出範圍的值不落在任何位元。
fn facets(row: &Row) -> Filter {
    let [date, time, _, _, _, kind, parties] = row.ints;
    let bit = |k: i32, n: usize| {
        if (0..n as i32).contains(&k) {
            1u64 << k
        } else {
            0
        }
    };
    let (hour, minute) = (time / 10_000, time / 100 % 100);
    [
        bit(date / 10_000 - FIRST_YEAR, YEARS),
        bit(hour * 2 + i32::from(minute >= 30), SLOTS),
        bit(kind, KINDS),
        u64::from(parties as u32) & ((1 << PARTIES) - 1),
    ]
}

fn passes(bits: &Filter, filter: &Filter) -> [bool; 4] {
    std::array::from_fn(|k| filter[k] == 0 || bits[k] & filter[k] != 0)
}

pub fn matches(row: &Row, filter: &Filter) -> bool {
    passes(&facets(row), filter).iter().all(|p| *p)
}

fn tally(counts: &mut [u32], bits: u64) {
    for (k, n) in counts.iter_mut().enumerate() {
        *n += u32::from(bits >> k & 1 == 1);
    }
}

pub fn summarize(rows: &[Row], (lon, lat): (f64, f64), filter: &Filter) -> Summary {
    let mut out = Summary {
        count: 0,
        fatal: 0,
        dead: 0,
        injured: 0,
        unparsed: 0,
        months: [0; YEARS * 12],
        years: [0; YEARS],
        slots: [0; SLOTS],
        kinds: [0; KINDS],
        parties: [0; PARTIES],
        cells: Vec::new(),
    };
    let mut cells: BTreeMap<(i32, i32), (u32, u32, u32)> = BTreeMap::new();
    for r in rows {
        let bits = facets(r);
        let pass = passes(&bits, filter);
        let others = |me: usize| pass.iter().enumerate().all(|(k, p)| k == me || *p);
        for (k, counts) in [
            &mut out.years[..],
            &mut out.slots[..],
            &mut out.kinds[..],
            &mut out.parties[..],
        ]
        .into_iter()
        .enumerate()
        {
            if others(k) {
                tally(counts, bits[k]);
            }
        }
        if !pass.iter().all(|p| *p) {
            continue;
        }

        let [date, _, class, dead, injured, ..] = r.ints;
        out.count += 1;
        out.fatal += u32::from(class == 1);
        out.unparsed += u32::from(dead < 0);
        let (dead, injured) = (dead.max(0) as u32, injured.max(0) as u32);
        out.dead += dead;
        out.injured += injured;
        let month = (date / 10_000 - FIRST_YEAR) * 12 + date / 100 % 100 - 1;
        if let Some(n) = usize::try_from(month)
            .ok()
            .and_then(|m| out.months.get_mut(m))
        {
            *n += 1;
        }
        let (east, north) = offset_m(lon, lat, r.lon, r.lat);
        let key = (
            (north / CELL_M).floor() as i32,
            (east / CELL_M).floor() as i32,
        );
        let cell = cells.entry(key).or_default();
        *cell = (cell.0 + 1, cell.1 + dead, cell.2 + injured);
    }

    let (per_north, per_east) = metres_per_radian(lat);
    out.cells = cells
        .into_iter()
        .map(|((row, column), (count, dead, injured))| Cell {
            column,
            row,
            count,
            dead,
            injured,
            lon: lon + ((f64::from(column) + 0.5) * CELL_M / per_east).to_degrees(),
            lat: lat + ((f64::from(row) + 0.5) * CELL_M / per_north).to_degrees(),
        })
        .collect();
    // 穩定排序：同件數維持 BTreeMap 的 (row, column) 順序。
    out.cells.sort_by_key(|c| std::cmp::Reverse(c.count));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const HOME: (f64, f64) = (120.3, 22.65);

    fn row(date: i32, time: i32, kind: i32, parties: i32) -> Row {
        Row {
            lon: HOME.0,
            lat: HOME.1,
            ints: [date, time, 2, 0, 1, kind, parties],
        }
    }

    #[test]
    fn half_hour_slots_are_half_open() {
        for (time, slot) in [(65_959, 13), (70_000, 14), (75_959, 15), (80_000, 16)] {
            let s = summarize(&[row(20_180_101, time, 2, 8)], HOME, &[0; 4]);
            assert_eq!(s.slots[slot], 1, "{time}");
        }
    }

    #[test]
    fn facet_counts_ignore_their_own_filter() {
        let rows = [
            row(20_180_105, 70_000, 1, 1 | 8),
            row(20_190_105, 70_000, 2, 8 | 16),
            row(20_190_205, 120_000, 2, 16),
        ];
        // 只選 2019 年、機車。
        let s = summarize(&rows, HOME, &[0b10, 0, 0, 8]);
        assert_eq!(s.count, 1);
        assert_eq!(s.years[..2], [1, 1]);
        assert_eq!(s.parties, [0, 0, 0, 1, 2, 0, 0]);
        assert_eq!(s.months[12], 1);
        assert_eq!(s.months.iter().sum::<u32>(), 1);
    }

    #[test]
    fn blank_values_only_drop_out_when_filtered() {
        // 沒有可辨識的當事者、時間不合理：不篩時照算，一篩就不算。
        let rows = [row(20_251_231, 250_000, 0, 0)];
        assert_eq!(summarize(&rows, HOME, &[0; 4]).count, 1);
        assert_eq!(summarize(&rows, HOME, &[0, 0, 1, 0]).count, 1);
        assert_eq!(summarize(&rows, HOME, &[0, 0, 0, 0x7f]).count, 0);
        assert_eq!(
            summarize(&rows, HOME, &[0, (1 << SLOTS) - 1, 0, 0]).count,
            0
        );
    }

    #[test]
    fn unparsed_casualties_are_counted_apart() {
        let mut bad = row(20_200_101, 0, 2, 8);
        bad.ints[3] = -1;
        bad.ints[4] = -1;
        let s = summarize(&[bad, row(20_200_101, 0, 2, 8)], HOME, &[0; 4]);
        assert_eq!((s.count, s.unparsed, s.dead, s.injured), (2, 1, 0, 1));
    }

    #[test]
    fn cells_are_sorted_and_centred() {
        let mut near = row(20_200_101, 0, 2, 8);
        near.lat -= 0.0001; // 南邊那一格
        let home = row(20_200_101, 0, 2, 8);
        let s = summarize(&[near, home, home], HOME, &[0; 4]);
        let keys: Vec<_> = s.cells.iter().map(|c| (c.row, c.column, c.count)).collect();
        assert_eq!(keys, [(0, 0, 2), (-1, 0, 1)]);
        let (east, north) = offset_m(HOME.0, HOME.1, s.cells[0].lon, s.cells[0].lat);
        assert!((east - 25.0).abs() < 0.01 && (north - 25.0).abs() < 0.01);
    }
}
