//! 只靠 footer 與指定位元組範圍查詢 GeoParquet 點資料。呼叫端負責抓資料。
//!
//! 欄位順序固定（見 `SCHEMA`）：查詢只需要前 7 個葉欄位，它們在每個
//! row group 裡是連續的一段。

use std::io::Read;
use std::sync::Arc;

use bytes::{Buf, Bytes};
use parquet::basic::Type;
use parquet::column::reader::{ColumnReaderImpl, get_typed_column_reader};
use parquet::data_type::{DataType, DoubleType, Int32Type};
use parquet::errors::{ParquetError, Result};
use parquet::file::metadata::page_index::RowGroupPageIndex;
use parquet::file::metadata::{ParquetMetaData, ParquetMetaDataReader};
use parquet::file::properties::ReaderProperties;
use parquet::file::reader::{ChunkReader, Length, RowGroupReader};
use parquet::file::serialized_reader::SerializedRowGroupReader;
use parquet::file::statistics::Statistics;
use tw_geo_core::geo::{LonLatBox, distance_m};

#[cfg(target_arch = "wasm32")]
mod wasm;

pub const SCHEMA: &str = "message events {
  required int32 date;
  required int32 time;
  required int32 class;
  required int32 dead;
  required int32 injured;
  required group bbox {
    required double xmin;
    required double ymin;
    required double xmax;
    required double ymax;
  }
  required binary geometry;
}";

const XMIN: usize = 5;
const YMIN: usize = 6;
/// 查詢要讀的葉欄位數（date…injured、bbox.xmin、bbox.ymin）。
const NEEDED: usize = 7;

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

#[derive(Debug, Default, Clone, Copy)]
pub struct Hits {
    pub count: u64,
    /// 命中列各欄位的總和，拿來和暴力搜尋對照。
    pub checksum: f64,
}

pub struct Footer(ParquetMetaData);

impl Footer {
    /// `thrift` 是 footer 本體（不含結尾的長度與 `PAR1`）。
    pub fn parse(thrift: &[u8]) -> Result<Self> {
        Ok(Self(ParquetMetaDataReader::decode_metadata(thrift)?))
    }

    pub fn row_groups(&self) -> usize {
        self.0.num_row_groups()
    }

    fn group_box(&self, i: usize) -> Option<LonLatBox> {
        let g = self.0.row_group(i);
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

    /// 需要讀的位元組範圍。沒有統計值的組一律要讀，不能略過。
    pub fn plan(&self, lon: f64, lat: f64, radius_m: f64) -> Vec<Range> {
        let circle = LonLatBox::around(lon, lat, radius_m);
        (0..self.row_groups())
            .filter(|&i| self.group_box(i).is_none_or(|b| b.intersects(&circle)))
            .map(|i| {
                let cols = &self.0.row_group(i).columns()[..NEEDED];
                let ranges = cols.iter().map(|c| c.byte_range());
                let start = ranges.clone().map(|r| r.0).min().unwrap_or(0);
                let end = ranges.map(|r| r.0 + r.1).max().unwrap_or(0);
                Range {
                    row_group: i,
                    start,
                    len: end - start,
                }
            })
            .collect()
    }

    /// 解碼 `plan` 給的一段資料，把圓內的列累加進 `hits`。
    pub fn scan(
        &self,
        range: Range,
        data: Bytes,
        (lon, lat, radius_m): (f64, f64, f64),
        hits: &mut Hits,
    ) -> Result<()> {
        let meta = self.0.row_group(range.row_group);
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
                hits.count += 1;
                hits.checksum += (x * 1e6).round() + (y * 1e6).round();
                hits.checksum += ints.iter().map(|c| f64::from(c[i])).sum::<f64>();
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
