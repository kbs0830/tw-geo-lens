//! 對照點的出處寫在每個測試上。

use tw_geo_core::tm2::{TWD97_119, TWD97_121, TransverseMercator};

fn dms(d: f64, m: f64, s: f64) -> f64 {
    d + m / 60.0 + s / 3600.0
}

/// 反算結果與已知經緯度的差距（公尺）。
fn ground_error(got: (f64, f64), want: (f64, f64)) -> f64 {
    let north = (got.0 - want.0) * 111_000.0;
    let east = (got.1 - want.1) * 111_000.0 * want.0.to_radians().cos();
    north.hypot(east)
}

fn check(p: &TransverseMercator, lat: f64, lon: f64, e: f64, n: f64, tolerance: f64) {
    let (fe, fn_) = p.forward(lat, lon);
    assert!(
        (fe - e).hypot(fn_ - n) < tolerance,
        "正算 ({fe:.4}, {fn_:.4})，應為 ({e}, {n})"
    );
    let got = p.inverse(e, n);
    assert!(
        ground_error(got, (lat, lon)) < tolerance,
        "反算 {got:?}，應為 ({lat}, {lon})"
    );
}

/// IOGP Guidance Note 7-2 的 Transverse Mercator 範例（OSGB36，Airy 1830 橢球），
/// 轉引自 https://epsg.io/9807-method 。驗證公式本身，不是台灣的點。
#[test]
fn epsg_guidance_note_example() {
    let osgb = TransverseMercator {
        semi_major: 6_377_563.396,
        inverse_flattening: 299.324_96,
        origin_lat: 49.0,
        central_meridian: -2.0,
        // 原文以分數定義為 0.9996012717（轉引頁四捨五入成 0.9996013）。
        scale: 0.999_601_271_7,
        false_easting: 400_000.0,
        false_northing: -100_000.0,
    };
    check(&osgb, 50.5, 0.5, 577_274.99, 69_740.50, 0.01);
}

/// 環境部座標轉換頁的範例（中央經線上）：
/// https://wdms.moenv.gov.tw/idms/coordtrans.htm
/// 該頁的北距比下面數值積分的子午線弧長多約 3 cm，所以容許值放 5 cm。
#[test]
fn moenv_example_on_central_meridian() {
    check(&TWD97_121, 23.0, 121.0, 250_000.0, 2_544_283.154_2, 0.05);
}

/// 中央經線上的北距就是子午線弧長乘尺度比；用 Simpson 數值積分獨立算一次。
#[test]
fn central_meridian_matches_integrated_arc() {
    let (a, f) = (6_378_137.0_f64, 1.0 / 298.257_222_101);
    let e2 = f * (2.0 - f);
    let radius = |lat: f64| a * (1.0 - e2) / (1.0 - e2 * lat.sin().powi(2)).powf(1.5);
    for lat in [21.9, 23.0, 25.3] {
        let steps = 20_000;
        let h = f64::to_radians(lat) / f64::from(steps);
        let sum: f64 = (0..=steps)
            .map(|i| {
                let weight = if i == 0 || i == steps {
                    1.0
                } else if i % 2 == 1 {
                    4.0
                } else {
                    2.0
                };
                weight * radius(h * f64::from(i))
            })
            .sum();
        let (_, northing) = TWD97_121.forward(lat, 121.0);
        assert!((northing - 0.9999 * sum * h / 3.0).abs() < 0.001);
    }
}

/// 虎子山的 TWD97 經緯度與 TM2 值，第三方（上河文化）網頁：
/// https://www.sunriver.com.tw/grid_tm2.htm
/// 經緯度只到 0.0001 秒（約 3 mm）。不是政府公告成果表。
#[test]
fn huzishan_off_central_meridian() {
    check(
        &TWD97_121,
        dms(23.0, 58.0, 25.9486),
        dms(120.0, 58.0, 55.2886),
        248_170.787,
        2_652_129.936,
        0.01,
    );
}

/// 台灣本島與離島範圍內正反算互逆。
#[test]
fn round_trip_over_taiwan() {
    for (projection, lon_range) in [(TWD97_121, (119.9, 122.1)), (TWD97_119, (118.1, 120.1))] {
        for i in 0..=50 {
            for j in 0..=50 {
                let lat = 21.5 + 5.0 * f64::from(i) / 50.0;
                let lon = lon_range.0 + (lon_range.1 - lon_range.0) * f64::from(j) / 50.0;
                let (e, n) = projection.forward(lat, lon);
                assert!(ground_error(projection.inverse(e, n), (lat, lon)) < 1e-4);
            }
        }
    }
}
