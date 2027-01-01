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
pub const RECORD: usize = 36;

pub struct Event {
    pub lon: f64,
    pub lat: f64,
    /// date、time、class、dead、injured。
    pub ints: [i32; 5],
}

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
                ints: [i(0), i(1), i(2), i(3), i(4)],
            }
        })
        .collect()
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
        for column in 0..10 {
            let mut writer = rg
                .next_column()?
                .ok_or_else(|| ParquetError::General("欄位數不符".into()))?;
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
