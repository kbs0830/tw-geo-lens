//! events.bin → Hilbert 排序的 GeoParquet 1.1（每組 16,384／4,096／1,024 各一檔）、精簡索引與全台概觀點位檔。
//!
//! 用法：write_geoparquet <events.bin> <輸出目錄> [每組筆數]
//! 不給每組筆數就寫 16,384／4,096／1,024 三種。

use std::error::Error;
use std::fs::File;
use std::io::Write;
use std::path::Path;

use flate2::write::GzEncoder;
use tw_geo_query::{index, writer};

fn gzip(raw: &[u8]) -> std::io::Result<Vec<u8>> {
    let mut gz = GzEncoder::new(Vec::new(), flate2::Compression::best());
    gz.write_all(raw)?;
    gz.finish()
}

fn main() -> Result<(), Box<dyn Error>> {
    let mut args = std::env::args_os().skip(1);
    let (Some(input), Some(out)) = (args.next(), args.next()) else {
        return Err("用法：write_geoparquet <events.bin> <輸出目錄> [每組筆數]".into());
    };
    let groups = match args.next() {
        Some(n) => vec![
            n.to_str()
                .and_then(|n| n.parse().ok())
                .filter(|n| *n > 0)
                .ok_or("每組筆數要是正整數")?,
        ],
        None => vec![16_384, 4_096, 1_024],
    };
    let mut events = writer::parse(&std::fs::read(input)?);
    if events.is_empty() {
        return Err("沒有資料".into());
    }
    let mut bbox = [f64::MAX, f64::MAX, f64::MIN, f64::MIN];
    for e in &events {
        bbox = [
            bbox[0].min(e.lon),
            bbox[1].min(e.lat),
            bbox[2].max(e.lon),
            bbox[3].max(e.lat),
        ];
    }
    writer::sort(&mut events, bbox);
    let overview = gzip(&writer::overview(&events))?;
    std::fs::write(Path::new(&out).join("accidents-overview.bin"), &overview)?;
    println!("accidents-overview.bin\tgzip {} bytes", overview.len());
    // 沒寫 crs：GeoParquet 預設 OGC:CRS84。來源經緯度的基準沒有公告，這是假設。
    let geo = format!(
        concat!(
            r#"{{"version":"1.1.0","primary_column":"geometry","columns":{{"geometry":{{"#,
            r#""encoding":"WKB","geometry_types":["Point"],"bbox":{:?},"#,
            r#""covering":{{"bbox":{{"xmin":["bbox","xmin"],"ymin":["bbox","ymin"],"#,
            r#""xmax":["bbox","xmax"],"ymax":["bbox","ymax"]}}}}}}}}}}"#
        ),
        bbox
    );
    for group in groups {
        let path = Path::new(&out).join(format!("accidents-{group}.parquet"));
        writer::write(File::create(&path)?, &events, group, &geo)?;
        let raw = index::encode(&std::fs::read(&path)?)?;
        let gz = gzip(&raw)?;
        std::fs::write(path.with_extension("idx"), &gz)?;
        println!(
            "accidents-{group}.idx\t原始 {} bytes\tgzip {} bytes",
            raw.len(),
            gz.len()
        );
        println!(
            "accidents-{group}.parquet\t{} 列\t{} bytes",
            events.len(),
            std::fs::metadata(&path)?.len()
        );
    }
    Ok(())
}
