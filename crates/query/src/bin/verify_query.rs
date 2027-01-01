//! 剪枝查詢（footer 與精簡索引兩條路）對照 events.bin 全表掃描，任何差異就失敗。
//!
//! 用法：verify_query <parquet> <idx> <events.bin> <每組筆數> <查詢次數>

use std::error::Error;
use std::io::Read;

use flate2::read::GzDecoder;
use parquet::file::reader::{FileReader, SerializedFileReader};
use tw_geo_core::geo::distance_m;
use tw_geo_core::rng::Rng;
use tw_geo_query::{Catalog, Hits, index, writer};

const RADIUS_M: f64 = 500.0;

fn main() -> Result<(), Box<dyn Error>> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [parquet, idx, events, group, queries] = args.as_slice() else {
        return Err("用法：verify_query <parquet> <idx> <events.bin> <每組筆數> <查詢次數>".into());
    };
    let (group, queries): (i64, usize) = (group.parse()?, queries.parse()?);
    let events = writer::parse(&std::fs::read(events)?);
    let file = std::fs::read(parquet)?;

    // 檔案結構：總列數、每組筆數、欄位、GeoParquet 中繼資料。
    let reader = SerializedFileReader::new(bytes::Bytes::from(file.clone()))?;
    let meta = reader.metadata();
    let rows: Vec<i64> = meta.row_groups().iter().map(|g| g.num_rows()).collect();
    let full = rows.len().saturating_sub(1);
    if rows.iter().sum::<i64>() != events.len() as i64
        || rows[..full].iter().any(|n| *n != group)
        || rows.last().is_none_or(|n| *n > group)
    {
        return Err("列數或分組與事故表不符".into());
    }
    let schema = meta.file_metadata().schema_descr();
    let columns: Vec<String> = schema.columns().iter().map(|c| c.path().string()).collect();
    let want = "date time class dead injured bbox.xmin bbox.ymin bbox.xmax bbox.ymax geometry";
    if columns.join(" ") != want {
        return Err(format!("欄位不符：{columns:?}").into());
    }
    let keys = meta.file_metadata().key_value_metadata();
    if !keys.is_some_and(|k| k.iter().any(|k| k.key == "geo")) {
        return Err("缺 geo 中繼資料".into());
    }

    let tail = file.len() - 8;
    let len = u32::from_le_bytes(file[tail..tail + 4].try_into()?) as usize;
    let footer = Catalog::from_footer(&file[tail - len..tail])?;
    let mut raw = Vec::new();
    GzDecoder::new(&std::fs::read(idx)?[..]).read_to_end(&mut raw)?;
    let (indexed, size) = index::decode(&raw)?;
    if size != file.len() as u64 {
        return Err("索引記的檔案大小不符".into());
    }

    let mut rng = Rng::new(20_270_101);
    let (mut read, mut found) = (0usize, 0u64);
    for i in 0..queries {
        // 一半圓心貼著資料點附近，一半落在本島外框任意處（含海面）。
        let (lon, lat) = if i % 2 == 0 {
            let e = &events[rng.below(events.len())];
            (
                e.lon + rng.range(-0.004, 0.004),
                e.lat + rng.range(-0.004, 0.004),
            )
        } else {
            (rng.range(120.0, 122.0), rng.range(21.9, 25.3))
        };
        let (mut count, mut checksum) = (0u64, 0f64);
        for e in &events {
            if distance_m(lon, lat, e.lon, e.lat) <= RADIUS_M {
                count += 1;
                checksum += (e.lon * 1e6).round() + (e.lat * 1e6).round();
                checksum += e.ints.iter().map(|v| f64::from(*v)).sum::<f64>();
            }
        }
        for catalog in [&footer, &indexed] {
            let mut hits = Hits::default();
            let plan = catalog.plan(lon, lat, RADIUS_M);
            read += plan.len();
            for r in plan {
                let part = file[r.start as usize..(r.start + r.len) as usize].to_vec();
                catalog.scan(r, part.into(), (lon, lat, RADIUS_M), &mut hits)?;
            }
            if (hits.count, hits.checksum) != (count, checksum) {
                return Err(
                    format!("查詢 {i}（{lon}, {lat}）不符：{} 對 {count}", hits.count).into(),
                );
            }
        }
        found += count;
    }
    println!(
        "verify_query\t查詢 {queries}\t命中合計 {found}\t不符 0\t平均讀 {:.2}／{} 組",
        read as f64 / (2 * queries).max(1) as f64,
        rows.len()
    );
    Ok(())
}
