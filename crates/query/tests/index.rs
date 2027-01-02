//! 索引和 footer 查出來要一樣，也要和暴力搜尋一樣；過期的索引要驗得出來。

use tw_geo_core::geo::distance_m;
use tw_geo_core::rng::Rng;
use tw_geo_query::writer::{self, Event};
use tw_geo_query::{Catalog, Hits, index};

fn query(catalog: &Catalog, file: &[u8], at: (f64, f64, f64)) -> Option<u64> {
    let mut hits = Hits::default();
    for r in catalog.plan(at.0, at.1, at.2) {
        let bytes = file[r.start as usize..(r.start + r.len) as usize].to_vec();
        catalog
            .scan(r, bytes.into(), at, |row| hits.add(&row))
            .ok()?;
    }
    Some(hits.count)
}

fn footer(file: &[u8]) -> Catalog {
    let tail = file.len() - 8;
    let len = u32::from_le_bytes(file[tail..tail + 4].try_into().unwrap()) as usize;
    Catalog::from_footer(&file[tail - len..tail]).unwrap()
}

#[test]
fn index_matches_footer_and_brute_force() {
    let mut rng = Rng::new(11);
    let mut events: Vec<Event> = (0..20_000)
        .map(|i| Event {
            lon: rng.range(120.20, 120.40),
            lat: rng.range(22.55, 22.75),
            // 前幾欄重複值多（有字典頁），最後一欄每筆不同。
            ints: [20_270_101, i % 7, 2, 0, 1, i % 5, i],
        })
        .collect();
    writer::sort(&mut events, [120.20, 22.55, 120.40, 22.75]);
    let mut file = Vec::new();
    writer::write(&mut file, &events, 700, "{}").unwrap();
    let raw = index::encode(&file).unwrap();
    let (catalog, size) = index::decode(&raw).unwrap();
    assert_eq!(size, file.len() as u64);
    let full = footer(&file);

    for _ in 0..200 {
        let at = (
            rng.range(120.19, 120.41),
            rng.range(22.54, 22.76),
            [0.0, 100.0, 500.0, 3000.0][rng.below(4)],
        );
        let want = events
            .iter()
            .filter(|e| distance_m(at.0, at.1, e.lon, e.lat) <= at.2)
            .count() as u64;
        assert_eq!(query(&full, &file, at), Some(want));
        assert_eq!(query(&catalog, &file, at), Some(want));
    }

    // 內容改了一個 byte：CRC 對不上。
    let everything = (120.3, 22.65, 50_000.0);
    let mut changed = file.clone();
    changed[100] ^= 1;
    assert_eq!(query(&catalog, &changed, everything), None);

    // 截斷或看不懂的索引要回錯誤，不能 panic。
    assert!(index::decode(&raw[..raw.len() - 1]).is_err());
    assert!(index::decode(b"nope").is_err());
}
