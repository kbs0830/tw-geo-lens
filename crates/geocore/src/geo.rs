//! 經緯度（度）上的圓形查詢：球面距離（haversine）與保守的外接框。
//!
//! 用平均地球半徑的球面距離，和橢球距離有千分之幾的差（500 m 約差公尺級）。

const EARTH_RADIUS_M: f64 = 6_371_008.8;

pub fn distance_m(lon1: f64, lat1: f64, lon2: f64, lat2: f64) -> f64 {
    let (p1, p2) = (lat1.to_radians(), lat2.to_radians());
    let a = ((p2 - p1) / 2.0).sin().powi(2)
        + p1.cos() * p2.cos() * ((lon2 - lon1).to_radians() / 2.0).sin().powi(2);
    2.0 * EARTH_RADIUS_M * a.sqrt().min(1.0).asin()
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
    /// 不處理跨 180 度經線與極區，台灣用不到。
    pub fn around(lon: f64, lat: f64, radius_m: f64) -> Self {
        let angle = radius_m / EARTH_RADIUS_M;
        let dlat = angle.to_degrees() + 1e-9;
        let dlon = (angle.sin() / lat.to_radians().cos()).asin().to_degrees() + 1e-9;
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
}
