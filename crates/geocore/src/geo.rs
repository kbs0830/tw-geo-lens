//! 經緯度（度）上的圓形查詢：橢球面近似距離與保守的外接框。
//!
//! 距離用 GRS80 橢球在兩點中間緯度的子午圈、卯酉圈曲率半徑，把經緯度差換成公尺再取斜邊。
//! 500 m 內和 Vincenty 反算差不到 0.01 mm（`scripts/verify_analysis.py` 有對照）；
//! 之前用的平均半徑球面距離在台灣南北向約多算 0.4%（500 m 差 2 m）。
//! 兩點相距幾十公里以上不適用。

/// GRS80 長半徑與離心率平方；和 WGS84 的差異在這個尺度可忽略。
const A: f64 = 6_378_137.0;
const E2: f64 = 0.006_694_380_022_90;
/// 比台灣任何方向的曲率半徑都小，只拿來估框要放寬多少。
const MIN_RADIUS_M: f64 = 6_300_000.0;

/// 該緯度上，緯度差一弧度與經度差一弧度各是幾公尺（北向、東向）。
pub fn metres_per_radian(lat: f64) -> (f64, f64) {
    let (sin, cos) = lat.to_radians().sin_cos();
    let w = 1.0 - E2 * sin * sin;
    (A * (1.0 - E2) / (w * w.sqrt()), A / w.sqrt() * cos)
}

/// 從第一點到第二點的東向、北向公尺數。
pub fn offset_m(lon1: f64, lat1: f64, lon2: f64, lat2: f64) -> (f64, f64) {
    let (north, east) = metres_per_radian((lat1 + lat2) / 2.0);
    (
        (lon2 - lon1).to_radians() * east,
        (lat2 - lat1).to_radians() * north,
    )
}

pub fn distance_m(lon1: f64, lat1: f64, lon2: f64, lat2: f64) -> f64 {
    let (x, y) = offset_m(lon1, lat1, lon2, lat2);
    x.hypot(y)
}

#[derive(Debug, Clone, Copy)]
pub struct LonLatBox {
    pub min_lon: f64,
    pub min_lat: f64,
    pub max_lon: f64,
    pub max_lat: f64,
}

impl LonLatBox {
    /// 包住整個圓的框（多放約 0.1 mm 吸收捨入誤差）。
    /// 只適用北半球，不處理跨 180 度經線與極區，台灣用不到。
    pub fn around(lon: f64, lat: f64, radius_m: f64) -> Self {
        // 北半球：緯度越高，每弧度的南北向公尺數越大、東西向越小；各取圓能碰到的最小值。
        let angle = (radius_m / MIN_RADIUS_M).to_degrees();
        let north = metres_per_radian(lat - angle).0;
        let east = metres_per_radian(lat + angle).1;
        let dlat = (radius_m / north).to_degrees() + 1e-9;
        let dlon = (radius_m / east).to_degrees() + 1e-9;
        Self {
            min_lon: lon - dlon,
            min_lat: lat - dlat,
            max_lon: lon + dlon,
            max_lat: lat + dlat,
        }
    }

    pub fn intersects(&self, o: &Self) -> bool {
        self.min_lon <= o.max_lon
            && o.min_lon <= self.max_lon
            && self.min_lat <= o.max_lat
            && o.min_lat <= self.max_lat
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rng::Rng;

    /// 圓內（含貼近邊界）的點一定落在外接框內。
    #[test]
    fn box_contains_whole_circle() {
        let mut rng = Rng::new(7);
        for _ in 0..300_000 {
            let (lon, lat) = (rng.range(118.0, 122.1), rng.range(21.7, 26.5));
            let radius = [50.0, 500.0, 5_000.0, 50_000.0][rng.below(4)];
            let b = LonLatBox::around(lon, lat, radius);
            let px = lon + rng.range(-1.2, 1.2) * (b.max_lon - lon);
            let py = lat + rng.range(-1.2, 1.2) * (b.max_lat - lat);
            if distance_m(lon, lat, px, py) <= radius {
                assert!(px >= b.min_lon && px <= b.max_lon && py >= b.min_lat && py <= b.max_lat);
            }
        }
    }

    /// 對照值由 Vincenty 反算（GRS80）得到，涵蓋南北、東西、斜向與離島緯度。
    #[test]
    fn matches_vincenty() {
        for (lon1, lat1, lon2, lat2, want) in VINCENTY {
            let got = distance_m(lon1, lat1, lon2, lat2);
            assert!((got - want).abs() < 1e-5, "{got} {want}");
        }
    }

    const VINCENTY: [(f64, f64, f64, f64, f64); 4] = [
        (120.3, 22.65, 120.3, 22.6545, 498.326300),
        (121.5, 25.05, 121.5049, 25.05, 494.455072),
        (118.32, 24.44, 118.3235, 24.4431, 493.823026),
        (119.95, 26.16, 119.9465, 26.1569, 490.322887),
    ];
}
