//! stdin 每行 `E N`（TWD97 TM2 121 分帶，公尺）→ stdout 每行 `lon lat`（度）。

use std::error::Error;
use std::io::{BufWriter, Write, stdin, stdout};

use tw_geo_core::tm2::TWD97_121;

fn main() -> Result<(), Box<dyn Error>> {
    let mut out = BufWriter::new(stdout().lock());
    for line in stdin().lines() {
        let line = line?;
        let mut parts = line.split_whitespace();
        let (Some(e), Some(n)) = (parts.next(), parts.next()) else {
            return Err("每行要有 E N 兩個數".into());
        };
        let (lat, lon) = TWD97_121.inverse(e.parse()?, n.parse()?);
        writeln!(out, "{lon:.8} {lat:.8}")?;
    }
    Ok(())
}
