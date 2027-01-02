//! 只靠 footer（或精簡索引檔）與指定位元組範圍查詢 GeoParquet 點資料。呼叫端負責抓資料。
//!
//! 欄位順序固定（見 `SCHEMA`）：查詢只需要前 9 個葉欄位，它們在每個
//! row group 裡是連續的一段。

use std::io::Read;
use std::sync::Arc;

use bytes::{Buf, Bytes};
use flate2::Crc;
use parquet::basic::{Compression, GzipLevel, Type};
use parquet::column::reader::{ColumnReaderImpl, get_typed_column_reader};
use parquet::data_type::{DataType, DoubleType, Int32Type};
use parquet::errors::{ParquetError, Result};
use parquet::file::metadata::page_index::RowGroupPageIndex;
use parquet::file::metadata::{ColumnChunkMetaData, ParquetMetaDataReader, RowGroupMetaData};
use parquet::file::properties::ReaderProperties;
use parquet::file::reader::{ChunkReader, Length, RowGroupReader};
use parquet::file::serialized_reader::SerializedRowGroupReader;
use parquet::file::statistics::Statistics;
use parquet::schema::parser::parse_message_type;
use parquet::schema::types::SchemaDescriptor;
use tw_geo_core::geo::{LonLatBox, distance_m};

pub mod analysis;
pub mod index;
#[cfg(target_arch = "wasm32")]
mod wasm;
#[cfg(not(target_arch = "wasm32"))]
pub mod writer;

pub const SCHEMA: &str = "message events {
  required int32 date;
  required int32 time;
  required int32 class;
  required int32 dead;
  required int32 injured;
  required int32 kind;
  required int32 parties;
  required group bbox {
    required double xmin;
    required double ymin;
    required double xmax;
    required double ymax;
  }
  required binary geometry;
}";

const XMIN: usize = 7;
const YMIN: usize = 8;
/// 查詢要讀的葉欄位數（date…parties、bbox.xmin、bbox.ymin）。
const NEEDED: usize = 9;

/// 一段檔案內容，`base` 是它在整個檔案裡的起點。
struct Slice {
    base: u64,
    data: Bytes,
}

impl Slice {
    fn from(&self, start: u64) -> Result<Bytes> {
        let offset = start
            .checked_sub(self.base)
            .filter(|o| *o <= self.data.len() as u64)
            .ok_or_else(|| ParquetError::General(format!("位移 {start} 不在抓到的範圍內")))?;
        Ok(self.data.slice(offset as usize..))
    }
}

impl Length for Slice {
    fn len(&self) -> u64 {
        self.base + self.data.len() as u64
    }
}

impl ChunkReader for Slice {
    type T = bytes::buf::Reader<Bytes>;

    fn get_read(&self, start: u64) -> Result<Self::T> {
        Ok(self.from(start)?.reader())
    }

    fn get_bytes(&self, start: u64, length: usize) -> Result<Bytes> {
        let mut out = vec![0; length];
        self.get_read(start)?.read_exact(&mut out)?;
        Ok(out.into())
    }
}

#[derive(Debug, Clone, Copy)]
pub struct Range {
    pub row_group: usize,
    pub start: u64,
    pub len: u64,
}

/// 一起事故。`ints` 依序是 date、time、class、dead、injured、kind、parties。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Row {
    pub lon: f64,
    pub lat: f64,
    pub ints: [i32; XMIN],
}

#[derive(Debug, Default, Clone, Copy)]
pub struct Hits {
    pub count: u64,
    /// 命中列各欄位的總和，拿來和暴力搜尋對照。
    pub checksum: f64,
}

impl Hits {
    pub fn add(&mut self, row: &Row) {
        self.count += 1;
        self.checksum += (row.lon * 1e6).round() + (row.lat * 1e6).round();
        self.checksum += row.ints.iter().map(|v| f64::from(*v)).sum::<f64>();
    }
}

/// 一個 row group 裡查詢用得到的東西。
struct Group {
    bbox: Option<LonLatBox>,
    meta: RowGroupMetaData,
    /// 查詢要讀的那段（前 `NEEDED` 個葉欄位）。
    start: u64,
    len: u64,
    /// 那段內容應有的 CRC32；只有索引檔帶，footer 沒有。
    crc: Option<u32>,
}

/// row group 目錄，來源是 Parquet footer 或精簡索引檔（見 [`index`]）。
pub struct Catalog {
    groups: Vec<Group>,
}

fn crc32(data: &[u8]) -> u32 {
    let mut crc = Crc::new();
    crc.update(data);
    crc.sum()
}

fn group_box(g: &RowGroupMetaData) -> Option<LonLatBox> {
    let minmax = |c: usize| match g.column(c).statistics()? {
        Statistics::Double(s) => Some((*s.min_opt()?, *s.max_opt()?)),
        _ => None,
    };
    let (x, y) = (minmax(XMIN)?, minmax(YMIN)?);
    Some(LonLatBox {
        min_lon: x.0,
        max_lon: x.1,
        min_lat: y.0,
        max_lat: y.1,
    })
}

impl Catalog {
    /// `thrift` 是 footer 本體（不含結尾的長度與 `PAR1`）。
    pub fn from_footer(thrift: &[u8]) -> Result<Self> {
        let meta = ParquetMetaDataReader::decode_metadata(thrift)?;
        let groups = meta
            .row_groups()
            .iter()
            .map(|g| {
                let ranges = g.columns()[..NEEDED].iter().map(|c| c.byte_range());
                let start = ranges.clone().map(|r| r.0).min().unwrap_or(0);
                let end = ranges.map(|r| r.0 + r.1).max().unwrap_or(0);
                Group {
                    bbox: group_box(g),
                    meta: g.clone(),
                    start,
                    len: end - start,
                    crc: None,
                }
            })
            .collect();
        Ok(Self { groups })
    }

    pub fn row_groups(&self) -> usize {
        self.groups.len()
    }

    /// 需要讀的位元組範圍。沒有統計值的組一律要讀，不能略過。
    pub fn plan(&self, lon: f64, lat: f64, radius_m: f64) -> Vec<Range> {
        let circle = LonLatBox::around(lon, lat, radius_m);
        self.groups
            .iter()
            .enumerate()
            .filter(|(_, g)| g.bbox.is_none_or(|b| b.intersects(&circle)))
            .map(|(i, g)| Range {
                row_group: i,
                start: g.start,
                len: g.len,
            })
            .collect()
    }

    /// 解碼 `plan` 給的一段資料，把圓內的每一列交給 `hit`。
    pub fn scan(
        &self,
        range: Range,
        data: Bytes,
        (lon, lat, radius_m): (f64, f64, f64),
        mut hit: impl FnMut(Row),
    ) -> Result<()> {
        let entry = &self.groups[range.row_group];
        if data.len() as u64 != range.len || entry.crc.is_some_and(|c| c != crc32(&data)) {
            return Err(ParquetError::General("內容與索引不符".into()));
        }
        let meta = &entry.meta;
        let rows = meta.num_rows() as usize;
        let slice = Slice {
            base: range.start,
            data,
        };
        let props = Arc::new(ReaderProperties::builder().build());
        let group = SerializedRowGroupReader::new(
            Arc::new(slice),
            meta,
            RowGroupPageIndex::new(range.row_group, None),
            props,
        )?;

        let xs = read::<DoubleType>(&group, XMIN, Type::DOUBLE, rows)?;
        let ys = read::<DoubleType>(&group, YMIN, Type::DOUBLE, rows)?;
        let ints = (0..XMIN)
            .map(|c| read::<Int32Type>(&group, c, Type::INT32, rows))
            .collect::<Result<Vec<_>>>()?;
        for (i, (&x, &y)) in xs.iter().zip(&ys).enumerate() {
            if distance_m(lon, lat, x, y) <= radius_m {
                hit(Row {
                    lon: x,
                    lat: y,
                    ints: std::array::from_fn(|c| ints[c][i]),
                });
            }
        }
        Ok(())
    }
}

fn read<T: DataType>(
    group: &dyn RowGroupReader,
    column: usize,
    physical: Type,
    rows: usize,
) -> Result<Vec<T::T>> {
    if group.metadata().column(column).column_type() != physical {
        return Err(ParquetError::General(format!("欄位 {column} 型別不符")));
    }
    let mut reader: ColumnReaderImpl<T> = get_typed_column_reader(group.get_column_reader(column)?);
    let mut values = Vec::with_capacity(rows);
    while values.len() < rows {
        let (records, _, _) = reader.read_records(rows - values.len(), None, None, &mut values)?;
        if records == 0 {
            return Err(ParquetError::General(format!("欄位 {column} 資料不足")));
        }
    }
    Ok(values)
}
