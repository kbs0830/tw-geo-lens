//! events.bin → Hilbert 排序的 GeoParquet 1.1（每組 16,384／4,096／1,024 各一檔）。
//!
//! 用法：write_geoparquet <events.bin> <輸出目錄>

use std::error::Error;
use std::fs::File;
use std::path::Path;
use std::sync::Arc;

use parquet::basic::{Compression, GzipLevel};
use parquet::data_type::{ByteArray, ByteArrayType, DoubleType, Int32Type};
use parquet::file::metadata::KeyValue;
use parquet::file::properties::{EnabledStatistics, WriterProperties};
use parquet::file::writer::SerializedFileWriter;
use parquet::schema::parser::parse_message_type;
use tw_geo_core::hilbert;

const RECORD: usize = 36;

struct Event {
    lon: f64,
    lat: f64,
    ints: [i32; 5],
}

fn parse(bytes: &[u8]) -> Vec<Event> {
    bytes
        .as_chunks::<RECORD>()
        .0
        .iter()
        .map(|r| {
            let f = |at: usize| f64::from_le_bytes(r[at..at + 8].try_into().unwrap());
            let i = |k: usize| i32::from_le_bytes(r[16 + 4 * k..20 + 4 * k].try_into().unwrap());
            Event {
                lon: f(0),
                lat: f(8),
                ints: [i(0), i(1), i(2), i(3), i(4)],
            }
        })
        .collect()
}

/// 兩軸同比例（經度先乘 cos 23.7°），格網鋪在資料範圍上。
fn sort(events: &mut [Event], [min_x, min_y, max_x, max_y]: [f64; 4]) {
    let k = 23.7_f64.to_radians().cos();
    let span = ((max_x - min_x) * k).max(max_y - min_y);
    let scale = f64::from(hilbert::SIDE - 1) / span;
    events.sort_by_cached_key(|e| {
        hilbert::key(
            ((e.lon - min_x) * k * scale) as u32,
            ((e.lat - min_y) * scale) as u32,
        )
    });
}

fn wkb_point(x: f64, y: f64) -> ByteArray {
    let mut v = vec![1u8, 1, 0, 0, 0];
    v.extend_from_slice(&x.to_le_bytes());
    v.extend_from_slice(&y.to_le_bytes());
    ByteArray::from(v)
}

fn write(path: &Path, events: &[Event], group: usize, geo: &str) -> Result<(), Box<dyn Error>> {
    let schema = Arc::new(parse_message_type(tw_geo_query::SCHEMA)?);
    let props = WriterProperties::builder()
        .set_compression(Compression::GZIP(GzipLevel::try_new(6)?))
        .set_statistics_enabled(EnabledStatistics::Chunk)
        .set_offset_index_disabled(true)
        .set_key_value_metadata(Some(vec![KeyValue::new("geo".into(), geo.to_string())]))
        .build();
    let mut file = SerializedFileWriter::new(File::create(path)?, schema, Arc::new(props))?;
    for rows in events.chunks(group) {
        let mut rg = file.next_row_group()?;
        for column in 0..10 {
            let mut writer = rg.next_column()?.ok_or("欄位數不符")?;
            match column {
                0..5 => {
                    let v: Vec<i32> = rows.iter().map(|e| e.ints[column]).collect();
                    writer.typed::<Int32Type>().write_batch(&v, None, None)?;
                }
                5..9 => {
                    // xmin, ymin, xmax, ymax；點資料所以兩兩相同。
                    let v: Vec<f64> = rows
                        .iter()
                        .map(|e| if column % 2 == 1 { e.lon } else { e.lat })
                        .collect();
                    writer.typed::<DoubleType>().write_batch(&v, None, None)?;
                }
                _ => {
                    let v: Vec<ByteArray> = rows.iter().map(|e| wkb_point(e.lon, e.lat)).collect();
                    writer
                        .typed::<ByteArrayType>()
                        .write_batch(&v, None, None)?;
                }
            }
            writer.close()?;
        }
        rg.close()?;
    }
    file.close()?;
    Ok(())
}

fn main() -> Result<(), Box<dyn Error>> {
    let mut args = std::env::args_os().skip(1);
    let (Some(input), Some(out)) = (args.next(), args.next()) else {
        return Err("用法：write_geoparquet <events.bin> <輸出目錄>".into());
    };
    let mut events = parse(&std::fs::read(input)?);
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
    sort(&mut events, bbox);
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
    for group in [16_384, 4_096, 1_024] {
        let path = Path::new(&out).join(format!("accidents-{group}.parquet"));
        write(&path, &events, group, &geo)?;
        println!(
            "accidents-{group}.parquet\t{} 列\t{} bytes",
            events.len(),
            std::fs::metadata(&path)?.len()
        );
    }
    Ok(())
}
