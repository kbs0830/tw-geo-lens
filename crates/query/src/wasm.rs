//! 給瀏覽器的最小 C ABI（不用 wasm-bindgen）。JS 端寫法見 `bench/index.html`。
//! 出錯一律 panic，瀏覽器端會看到 trap。

use std::cell::RefCell;

use crate::{Footer, Hits, Range};

#[derive(Default)]
struct State {
    footer: Option<Footer>,
    plan: Vec<Range>,
    output: Vec<f64>,
    hits: Hits,
}

thread_local!(static STATE: RefCell<State> = RefCell::default());

/// 配一塊 `len` 位元組的記憶體給 JS 寫入；之後要原樣交給 `load_footer` 或 `scan`。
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
    let footer = Footer::parse(&bytes).expect("footer");
    let n = footer.row_groups();
    STATE.with_borrow_mut(|s| s.footer = Some(footer));
    n
}

/// 回傳指向 f64 陣列的指標：`[n, start0, len0, start1, len1, …]`。同時歸零命中數。
#[unsafe(no_mangle)]
pub extern "C" fn plan(lon: f64, lat: f64, radius_m: f64) -> *const f64 {
    STATE.with_borrow_mut(|s| {
        s.plan = s
            .footer
            .as_ref()
            .expect("no footer")
            .plan(lon, lat, radius_m);
        s.hits = Hits::default();
        s.output = std::iter::once(s.plan.len() as f64)
            .chain(s.plan.iter().flat_map(|r| [r.start as f64, r.len as f64]))
            .collect();
        s.output.as_ptr()
    })
}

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
) {
    let bytes = unsafe { take(ptr, len) };
    STATE.with_borrow_mut(|s| {
        let range = s.plan[index];
        s.footer
            .as_ref()
            .expect("no footer")
            .scan(range, bytes.into(), (lon, lat, radius_m), &mut s.hits)
            .expect("scan");
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn hit_count() -> f64 {
    STATE.with_borrow(|s| s.hits.count as f64)
}

#[unsafe(no_mangle)]
pub extern "C" fn hit_checksum() -> f64 {
    STATE.with_borrow(|s| s.hits.checksum)
}
