//! events.bin → GeoParquet 1.1。

use std::io::Write;
use std::sync::Arc;

use parquet::basic::{Compression, GzipLevel};
use parquet::data_type::{ByteArray, ByteArrayType, DoubleType, Int32Type};
use parquet::errors::{ParquetError, Result};
use parquet::file::metadata::KeyValue;
use parquet::file::properties::{EnabledStatistics, WriterProperties};
use parquet::file::writer::SerializedFileWriter;
use parquet::schema::parser::parse_message_type;
use tw_geo_core::hilbert;

/// events.bin 每筆的位元組數。
pub const RECORD: usize = 44;

pub use crate::Row as Event;

pub fn parse(bytes: &[u8]) -> Vec<Event> {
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
                ints: std::array::from_fn(i),
            }
        })
        .collect()
}

/// 全台概觀用的點位檔（未壓縮）。只有位置，給瀏覽器一次畫出全部的點。
///
/// little-endian：`TGOV`、u32 版本、u32 點數 n、f64×3（Web Mercator 世界座標 0–1 的
/// 左上角 x、y 與一格的寬）、接著 4×n bytes：x、y 取整成 u16 後存與前一點的差
/// （溢位回繞），依「x 低位、x 高位、y 低位、y 高位」四段分開放，比較好壓。
pub fn overview(events: &[Event]) -> Vec<u8> {
    let world = |e: &Event| {
        let sin = e.lat.to_radians().sin();
        (
            e.lon / 360.0 + 0.5,
            0.5 - ((1.0 + sin) / (1.0 - sin)).ln() / (4.0 * std::f64::consts::PI),
        )
    };
    let points: Vec<(f64, f64)> = events.iter().map(world).collect();
    let low = points
        .iter()
        .fold((1.0, 1.0), |a: (f64, f64), p| (a.0.min(p.0), a.1.min(p.1)));
    let span = points
        .iter()
        .fold(0.0, |s: f64, p| s.max(p.0 - low.0).max(p.1 - low.1));
    let unit = span.max(f64::MIN_POSITIVE) / f64::from(u16::MAX);

    let mut out = b"TGOV".to_vec();
    out.extend_from_slice(&1u32.to_le_bytes());
    out.extend_from_slice(&(events.len() as u32).to_le_bytes());
    for v in [low.0, low.1, unit] {
        out.extend_from_slice(&v.to_le_bytes());
    }
    for axis in 0..2 {
        let mut last = 0u16;
        let deltas: Vec<[u8; 2]> = points
            .iter()
            .map(|p| {
                let v = if axis == 0 { p.0 - low.0 } else { p.1 - low.1 };
                let q = (v / unit).round() as u16;
                let d = q.wrapping_sub(last);
                last = q;
                d.to_le_bytes()
            })
            .collect();
        for byte in 0..2 {
            out.extend(deltas.iter().map(|d| d[byte]));
        }
    }
    out
}

/// 兩軸同比例（經度先乘 cos 23.7°），格網鋪在資料範圍上。
pub fn sort(events: &mut [Event], [min_x, min_y, max_x, max_y]: [f64; 4]) {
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

/// 依傳入順序每 `group` 筆寫成一個 row group。
pub fn write<W: Write + Send>(out: W, events: &[Event], group: usize, geo: &str) -> Result<()> {
    let schema = Arc::new(parse_message_type(crate::SCHEMA)?);
    let props = WriterProperties::builder()
        .set_compression(Compression::GZIP(GzipLevel::try_new(6)?))
        .set_statistics_enabled(EnabledStatistics::Chunk)
        .set_offset_index_disabled(true)
        .set_key_value_metadata(Some(vec![KeyValue::new("geo".into(), geo.to_string())]))
        .build();
    let mut file = SerializedFileWriter::new(out, schema, Arc::new(props))?;
    for rows in events.chunks(group) {
        let mut rg = file.next_row_group()?;
        for column in 0..12 {
            let mut writer = rg
                .next_column()?
                .ok_or_else(|| ParquetError::General("欄位數不符".into()))?;
            match column {
                0..7 => {
                    let v: Vec<i32> = rows.iter().map(|e| e.ints[column]).collect();
                    writer.typed::<Int32Type>().write_batch(&v, None, None)?;
                }
                7..11 => {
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
