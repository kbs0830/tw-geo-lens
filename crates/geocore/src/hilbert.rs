//! 二維 Hilbert 曲線鍵值（每軸 16 位元）。

/// 每軸格數。
pub const SIDE: u32 = 1 << 16;

/// 格點 (x, y) 在 Hilbert 曲線上的順位；x、y 必須小於 [`SIDE`]。
pub fn key(mut x: u32, mut y: u32) -> u32 {
    debug_assert!(x < SIDE && y < SIDE);
    let mut d = 0u32;
    let mut s = SIDE / 2;
    while s > 0 {
        let rx = u32::from(x & s > 0);
        let ry = u32::from(y & s > 0);
        d += s * s * ((3 * rx) ^ ry);
        // 旋轉象限，讓子曲線方向接得起來。
        if ry == 0 {
            if rx == 1 {
                x = SIDE - 1 - x;
                y = SIDE - 1 - y;
            }
            std::mem::swap(&mut x, &mut y);
        }
        s /= 2;
    }
    d
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 左下角 2^k 的方格，鍵值剛好是 0..4^k 且相鄰順位的格子相鄰。
    #[test]
    fn corner_block_is_a_continuous_curve() {
        let n = 64u32;
        let mut cells = vec![None; (n * n) as usize];
        for x in 0..n {
            for y in 0..n {
                let d = key(x, y) as usize;
                assert!(cells[d].replace((x, y)).is_none(), "鍵值重複");
            }
        }
        let path: Vec<(u32, u32)> = cells.into_iter().map(Option::unwrap).collect();
        for w in path.windows(2) {
            assert_eq!(w[0].0.abs_diff(w[1].0) + w[0].1.abs_diff(w[1].1), 1);
        }
    }
}
