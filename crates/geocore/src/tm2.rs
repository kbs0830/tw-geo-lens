//! 橫麥卡托投影的正反算（Krüger 級數取到 n⁴，Karney 2011 的係數寫法）。
//!
//! TWD97 二度分帶的參數：GRS80 橢球、中央經線 121°E（澎金馬用 119°E）、
//! 尺度比 0.9999、橫座標平移 250000 m、原點在赤道。
//!
//! 基準轉換的假設：這裡把 TWD97 的經緯度直接當 WGS84 用（兩者橢球幾乎相同），
//! 只做投影換算。TWD97 固定在特定曆元，與現今 WGS84 實現之間因板塊運動的差距
//! 沒有在這裡處理，也沒有量測過（見 docs/DATA_AUDIT.md）。

/// 一組橫麥卡托投影參數。角度單位是度，長度單位是公尺。
#[derive(Debug, Clone, Copy)]
pub struct TransverseMercator {
    pub semi_major: f64,
    pub inverse_flattening: f64,
    pub origin_lat: f64,
    pub central_meridian: f64,
    pub scale: f64,
    pub false_easting: f64,
    pub false_northing: f64,
}

/// TWD97 TM2，121 分帶（EPSG:3826）。
pub const TWD97_121: TransverseMercator = TransverseMercator {
    semi_major: 6_378_137.0,
    inverse_flattening: 298.257_222_101,
    origin_lat: 0.0,
    central_meridian: 121.0,
    scale: 0.9999,
    false_easting: 250_000.0,
    false_northing: 0.0,
};

/// TWD97 TM2，119 分帶（EPSG:3825，澎湖、金門、連江）。
pub const TWD97_119: TransverseMercator = TransverseMercator {
    central_meridian: 119.0,
    ..TWD97_121
};

struct Series {
    /// 子午線弧長換算半徑乘上尺度比。
    radius: f64,
    e: f64,
    alpha: [f64; 4],
    beta: [f64; 4],
}

impl TransverseMercator {
    fn series(&self) -> Series {
        let f = 1.0 / self.inverse_flattening;
        let n = f / (2.0 - f);
        let (n2, n3, n4) = (n * n, n * n * n, n * n * n * n);
        Series {
            radius: self.scale * self.semi_major / (1.0 + n) * (1.0 + n2 / 4.0 + n4 / 64.0),
            e: (f * (2.0 - f)).sqrt(),
            alpha: [
                n / 2.0 - 2.0 * n2 / 3.0 + 5.0 * n3 / 16.0 + 41.0 * n4 / 180.0,
                13.0 * n2 / 48.0 - 3.0 * n3 / 5.0 + 557.0 * n4 / 1440.0,
                61.0 * n3 / 240.0 - 103.0 * n4 / 140.0,
                49561.0 * n4 / 161_280.0,
            ],
            beta: [
                n / 2.0 - 2.0 * n2 / 3.0 + 37.0 * n3 / 96.0 - n4 / 360.0,
                n2 / 48.0 + n3 / 15.0 - 437.0 * n4 / 1440.0,
                17.0 * n3 / 480.0 - 37.0 * n4 / 840.0,
                4397.0 * n4 / 161_280.0,
            ],
        }
    }

    /// 緯度、相對中央經線的經差（弧度）→ 未平移、未乘半徑的 (ξ, η)。
    fn gauss_krueger(s: &Series, lat: f64, dlon: f64) -> (f64, f64) {
        let sin_lat = lat.sin();
        let t = (sin_lat.atanh() - s.e * (s.e * sin_lat).atanh()).sinh();
        let xi0 = t.atan2(dlon.cos());
        let eta0 = (dlon.sin() / (1.0 + t * t).sqrt()).atanh();
        let (mut xi, mut eta) = (xi0, eta0);
        for (j, a) in s.alpha.iter().enumerate() {
            let k = 2.0 * (j + 1) as f64;
            xi += a * (k * xi0).sin() * (k * eta0).cosh();
            eta += a * (k * xi0).cos() * (k * eta0).sinh();
        }
        (xi, eta)
    }

    /// 投影原點緯度在中央經線上的 ξ。
    fn origin_xi(&self, s: &Series) -> f64 {
        Self::gauss_krueger(s, self.origin_lat.to_radians(), 0.0).0
    }

    /// 經緯度（度）→ 投影坐標 (E, N)（公尺）。
    pub fn forward(&self, lat_deg: f64, lon_deg: f64) -> (f64, f64) {
        let s = self.series();
        let dlon = (lon_deg - self.central_meridian).to_radians();
        let (xi, eta) = Self::gauss_krueger(&s, lat_deg.to_radians(), dlon);
        (
            self.false_easting + s.radius * eta,
            self.false_northing + s.radius * (xi - self.origin_xi(&s)),
        )
    }

    /// 投影坐標 (E, N)（公尺）→ 經緯度 (lat, lon)（度）。
    pub fn inverse(&self, easting: f64, northing: f64) -> (f64, f64) {
        let s = self.series();
        let xi = (northing - self.false_northing) / s.radius + self.origin_xi(&s);
        let eta = (easting - self.false_easting) / s.radius;
        let (mut xi0, mut eta0) = (xi, eta);
        for (j, b) in s.beta.iter().enumerate() {
            let k = 2.0 * (j + 1) as f64;
            xi0 -= b * (k * xi).sin() * (k * eta).cosh();
            eta0 -= b * (k * xi).cos() * (k * eta).sinh();
        }
        let chi = (xi0.sin() / eta0.cosh()).asin();
        // 由等角緯度反求大地緯度：固定點迭代，收斂很快。
        let mut lat = chi;
        for _ in 0..8 {
            let psi = chi.tan().asinh() + s.e * (s.e * lat.sin()).atanh();
            lat = psi.sinh().atan();
        }
        let dlon = eta0.sinh().atan2(xi0.cos());
        (lat.to_degrees(), self.central_meridian + dlon.to_degrees())
    }
}
