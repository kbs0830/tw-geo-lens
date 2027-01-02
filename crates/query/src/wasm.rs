//! 給瀏覽器的最小 C ABI（不用 wasm-bindgen）。JS 端寫法見 `web/src/core.ts`。
//! 除了索引不符（回傳值表示）之外，出錯一律 panic，瀏覽器端會看到 trap。

use std::cell::RefCell;

use crate::{Catalog, Hits, Range, Row, analysis, index};

#[derive(Default)]
struct State {
    catalog: Option<Catalog>,
    plan: Vec<Range>,
    output: Vec<f64>,
    hits: Hits,
    rows: Vec<Row>,
}

thread_local!(static STATE: RefCell<State> = RefCell::default());

/// 配一塊 `len` 位元組的記憶體給 JS 寫入；之後要原樣交給 `load_footer`、`load_index` 或 `scan`。
#[unsafe(no_mangle)]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    Box::into_raw(vec![0u8; len].into_boxed_slice()).cast()
}

/// # Safety
/// `ptr`、`len` 必須來自同一次 `alloc`，且只能拿回一次。
unsafe fn take(ptr: *mut u8, len: usize) -> Vec<u8> {
    unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(ptr, len)) }.into_vec()
}

/// # Safety
/// 見 `take`。
#[unsafe(no_mangle)]
pub unsafe extern "C" fn load_footer(ptr: *mut u8, len: usize) -> usize {
    let bytes = unsafe { take(ptr, len) };
    let catalog = Catalog::from_footer(&bytes).expect("footer");
    let n = catalog.row_groups();
    STATE.with_borrow_mut(|s| s.catalog = Some(catalog));
    n
}

/// 載入解壓後的索引。回傳資料檔應有的大小；索引看不懂回傳 0，呼叫端改讀 footer。
///
/// # Safety
/// 見 `take`。
#[unsafe(no_mangle)]
pub unsafe extern "C" fn load_index(ptr: *mut u8, len: usize) -> f64 {
    let bytes = unsafe { take(ptr, len) };
    let Ok((catalog, size)) = index::decode(&bytes) else {
        return 0.0;
    };
    STATE.with_borrow_mut(|s| s.catalog = Some(catalog));
    size as f64
}

/// 回傳指向 f64 陣列的指標：`[n, start0, len0, start1, len1, …]`。同時清掉上次查到的列。
#[unsafe(no_mangle)]
pub extern "C" fn plan(lon: f64, lat: f64, radius_m: f64) -> *const f64 {
    STATE.with_borrow_mut(|s| {
        s.plan = s
            .catalog
            .as_ref()
            .expect("no catalog")
            .plan(lon, lat, radius_m);
        s.hits = Hits::default();
        s.rows.clear();
        s.output = std::iter::once(s.plan.len() as f64)
            .chain(s.plan.iter().flat_map(|r| [r.start as f64, r.len as f64]))
            .collect();
        s.output.as_ptr()
    })
}

/// 回傳 0 表示這段內容和目錄對不上（索引過期），呼叫端改讀 footer 重查。
///
/// # Safety
/// 見 `take`。`index` 是 `plan` 回傳清單裡的序號。
#[unsafe(no_mangle)]
pub unsafe extern "C" fn scan(
    index: usize,
    ptr: *mut u8,
    len: usize,
    lon: f64,
    lat: f64,
    radius_m: f64,
) -> u32 {
    let bytes = unsafe { take(ptr, len) };
    STATE.with_borrow_mut(|s| {
        let range = s.plan[index];
        let result = s.catalog.as_ref().expect("no catalog").scan(
            range,
            bytes.into(),
            (lon, lat, radius_m),
            |row| {
                s.hits.add(&row);
                s.rows.push(row);
            },
        );
        u32::from(result.is_ok())
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn hit_count() -> f64 {
    STATE.with_borrow(|s| s.hits.count as f64)
}

#[unsafe(no_mangle)]
pub extern "C" fn hit_checksum() -> f64 {
    STATE.with_borrow(|s| s.hits.checksum)
}

/// 篩選並彙總 `scan` 收集到的列。遮罩用 f64 傳（最多 48 位元，不失真）。
///
/// 回傳 f64 陣列的指標，內容是一段接一段的「長度、值…」，依序為：
/// 合計（件數、A1 件數、死亡、受傷、死傷無法解析）、月、年、半小時、事故類型、當事者、
/// 熱點格（每格 row、column、件數、死亡、受傷、經度、緯度）。
#[unsafe(no_mangle)]
pub extern "C" fn analyze(
    lon: f64,
    lat: f64,
    years: f64,
    slots: f64,
    kinds: f64,
    parties: f64,
) -> *const f64 {
    let filter = [years, slots, kinds, parties].map(|v| v as u64);
    STATE.with_borrow_mut(|s| {
        let a = analysis::summarize(&s.rows, (lon, lat), &filter);
        s.output.clear();
        let totals = [a.count, a.fatal, a.dead, a.injured, a.unparsed];
        for part in [
            &totals[..],
            &a.months,
            &a.years,
            &a.slots,
            &a.kinds,
            &a.parties,
        ] {
            s.output.push(part.len() as f64);
            s.output.extend(part.iter().map(|n| f64::from(*n)));
        }
        s.output.push((a.cells.len() * 7) as f64);
        for c in &a.cells {
            s.output
                .extend([c.row, c.column].map(f64::from).into_iter().chain([
                    f64::from(c.count),
                    f64::from(c.dead),
                    f64::from(c.injured),
                    c.lon,
                    c.lat,
                ]));
        }
        s.output.as_ptr()
    })
}

/// 符合篩選的列：`[列數 × 9, 經度, 緯度, date, time, class, dead, injured, kind, parties, …]`。
/// 依日期、時間、座標排序，匯出才有固定順序。
#[unsafe(no_mangle)]
pub extern "C" fn rows(years: f64, slots: f64, kinds: f64, parties: f64) -> *const f64 {
    let filter = [years, slots, kinds, parties].map(|v| v as u64);
    STATE.with_borrow_mut(|s| {
        s.rows.sort_by(|a, b| {
            let key = |r: &Row| (r.ints[0], r.ints[1]);
            key(a)
                .cmp(&key(b))
                .then(a.lon.total_cmp(&b.lon))
                .then(a.lat.total_cmp(&b.lat))
        });
        s.output.clear();
        s.output.push(0.0);
        for r in s.rows.iter().filter(|r| analysis::matches(r, &filter)) {
            s.output.extend([r.lon, r.lat]);
            s.output.extend(r.ints.iter().map(|v| f64::from(*v)));
        }
        s.output[0] = (s.output.len() - 1) as f64;
        s.output.as_ptr()
    })
}
