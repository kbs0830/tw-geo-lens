//! 精簡索引檔：只放查詢要用的東西，讓第一次查詢不用抓整份 footer。
//! 資料檔本身仍是標準 GeoParquet；索引遺失或不符時改讀 footer 一樣能查。
//!
//! 內容（little-endian，整份再用 gzip 壓）：
//! `TGIX`、u32 版本、u64 資料檔大小、u32 組數 n，接著逐欄排列
//! （同一欄放一起比較好壓）：4×n 個 f32 bbox（向外捨入）、n 個 u32 筆數、
//! n 個 u64 起點、n 個 u32 CRC32、9×n 個 u32 chunk 長度、9×n 個 u32 字典頁長度。
//!
//! 怎麼驗出和資料檔不符：每個回應的檔案總長要等於這裡記的大小，抓到的每一段
//! CRC32 要相符。大小相同、且抓到的段落剛好沒變的改版偵測不到，部署時檔名應帶內容雜湊。

use std::sync::Arc;

use super::*;

const MAGIC: &[u8; 4] = b"TGIX";
const VERSION: u32 = 2;

/// 索引重建 row group 用的結構描述：只有查詢會讀的 9 個葉欄位。
const READ_SCHEMA: &str = "message events {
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
  }
}";

fn bad(what: &str) -> ParquetError {
    ParquetError::General(format!("索引：{what}"))
}

/// 由整個資料檔做出索引（未壓縮）。
pub fn encode(file: &[u8]) -> Result<Vec<u8>> {
    let tail = file.len().checked_sub(8).ok_or_else(|| bad("檔案太短"))?;
    let footer_len = u32::from_le_bytes(file[tail..tail + 4].try_into().unwrap()) as usize;
    let footer_start = tail
        .checked_sub(footer_len)
        .ok_or_else(|| bad("footer 長度不合理"))?;
    let catalog = Catalog::from_footer(&file[footer_start..tail])?;
    let groups = &catalog.groups;

    let mut out = Vec::new();
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(&VERSION.to_le_bytes());
    out.extend_from_slice(&(file.len() as u64).to_le_bytes());
    out.extend_from_slice(&(groups.len() as u32).to_le_bytes());

    let boxes = groups
        .iter()
        .map(|g| g.bbox.ok_or_else(|| bad("缺 bbox 統計")))
        .collect::<Result<Vec<_>>>()?;
    // 縮成 f32 時只能往外擴，否則會漏點。
    let down = |v: f64| {
        let f = v as f32;
        if f64::from(f) > v { f.next_down() } else { f }
    };
    let up = |v: f64| {
        let f = v as f32;
        if f64::from(f) < v { f.next_up() } else { f }
    };
    for side in 0..4 {
        for b in &boxes {
            let v = match side {
                0 => down(b.min_lon),
                1 => down(b.min_lat),
                2 => up(b.max_lon),
                _ => up(b.max_lat),
            };
            out.extend_from_slice(&v.to_le_bytes());
        }
    }
    for g in groups {
        out.extend_from_slice(&(g.meta.num_rows() as u32).to_le_bytes());
    }
    for g in groups {
        out.extend_from_slice(&g.start.to_le_bytes());
    }
    for g in groups {
        let bytes = file
            .get(g.start as usize..(g.start + g.len) as usize)
            .ok_or_else(|| bad("範圍超出檔案"))?;
        out.extend_from_slice(&crc32(bytes).to_le_bytes());
        // 重建時假設各 chunk 首尾相接，這裡先確認。
        let mut at = g.start;
        for c in &g.meta.columns()[..NEEDED] {
            if c.byte_range().0 != at || c.compression() != gzip()? {
                return Err(bad("chunk 不連續或壓縮方式不是 GZIP"));
            }
            at += c.byte_range().1;
        }
    }
    for column in 0..NEEDED {
        for g in groups {
            let len = g.meta.column(column).byte_range().1;
            out.extend_from_slice(&(len as u32).to_le_bytes());
        }
    }
    for column in 0..NEEDED {
        for g in groups {
            let c = g.meta.column(column);
            let dict = c
                .dictionary_page_offset()
                .map_or(0, |d| c.data_page_offset() - d);
            out.extend_from_slice(&(dict as u32).to_le_bytes());
        }
    }
    Ok(out)
}

fn gzip() -> Result<Compression> {
    // 寫進 footer 的只有編碼方式，讀回來的等級是預設值。
    Ok(Compression::GZIP(GzipLevel::default()))
}

struct Reader<'a>(&'a [u8]);

impl Reader<'_> {
    fn take<const N: usize>(&mut self) -> Result<[u8; N]> {
        let (head, rest) = self.0.split_first_chunk().ok_or_else(|| bad("被截斷"))?;
        self.0 = rest;
        Ok(*head)
    }

    fn u32s(&mut self, n: usize) -> Result<Vec<u32>> {
        (0..n)
            .map(|_| Ok(u32::from_le_bytes(self.take()?)))
            .collect()
    }
}

/// 解開（已解壓的）索引，回傳目錄與資料檔應有的大小。
pub fn decode(bytes: &[u8]) -> Result<(Catalog, u64)> {
    let mut r = Reader(bytes);
    if &r.take::<4>()? != MAGIC || u32::from_le_bytes(r.take()?) != VERSION {
        return Err(bad("檔頭或版本不符"));
    }
    let size = u64::from_le_bytes(r.take()?);
    let n = u32::from_le_bytes(r.take()?) as usize;
    // 每組固定 104 bytes，先對長度，避免照著壞掉的組數去配置記憶體。
    if n.checked_mul(104) != Some(r.0.len()) {
        return Err(bad("長度與組數不符"));
    }
    let boxes = r.u32s(4 * n)?;
    let rows = r.u32s(n)?;
    let starts = (0..n)
        .map(|_| Ok(u64::from_le_bytes(r.take()?)))
        .collect::<Result<Vec<_>>>()?;
    let crcs = r.u32s(n)?;
    let lens = r.u32s(NEEDED * n)?;
    let dicts = r.u32s(NEEDED * n)?;

    let schema = Arc::new(SchemaDescriptor::new(Arc::new(parse_message_type(
        READ_SCHEMA,
    )?)));
    let groups = (0..n)
        .map(|i| {
            let mut at = starts[i];
            let columns = (0..NEEDED)
                .map(|c| {
                    let len = u64::from(lens[c * n + i]);
                    let dict = u64::from(dicts[c * n + i]);
                    let chunk = ColumnChunkMetaData::builder(schema.column(c))
                        .set_compression(gzip()?)
                        .set_num_values(i64::from(rows[i]))
                        .set_total_compressed_size(len as i64)
                        .set_data_page_offset((at + dict) as i64)
                        .set_dictionary_page_offset((dict > 0).then_some(at as i64))
                        .build();
                    at += len;
                    chunk
                })
                .collect::<Result<Vec<_>>>()?;
            let side = |k: usize| f64::from(f32::from_bits(boxes[k * n + i]));
            Ok(Group {
                bbox: Some(LonLatBox {
                    min_lon: side(0),
                    min_lat: side(1),
                    max_lon: side(2),
                    max_lat: side(3),
                }),
                meta: RowGroupMetaData::builder(schema.clone())
                    .set_num_rows(i64::from(rows[i]))
                    .set_column_metadata(columns)
                    .build()?,
                start: starts[i],
                len: at - starts[i],
                crc: Some(crcs[i]),
            })
        })
        .collect::<Result<Vec<_>>>()?;
    Ok((Catalog { groups }, size))
}
