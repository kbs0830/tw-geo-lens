//! 合成資料的剪枝量估算。**不是** issue 1 要的實測：點是亂數產生的，
//! 算的是「要讀幾成的筆數」，不是瀏覽器實際下載的位元組。
//!
//! cargo run --offline --release -p tw-geo-core --example synthetic_prune

use tw_geo_core::index::{GroupedPoints, Point, hilbert_sort};
use tw_geo_core::rng::Rng;
use tw_geo_core::tm2::TWD97_121;

const POINTS: usize = 1_000_000;
const QUERIES: usize = 1_000;
const RADIUS: f64 = 500.0;
const SEED: u64 = 20_270_101;

fn projected(lat: f64, lon: f64) -> Point {
    let (x, y) = TWD97_121.forward(lat, lon);
    Point { x, y }
}

/// 整個本島外框均勻撒點（含海面，只是對照組）。
fn uniform(rng: &mut Rng) -> Vec<Point> {
    (0..POINTS)
        .map(|_| projected(rng.range(21.9, 25.3), rng.range(120.0, 122.0)))
        .collect()
}

/// 九成集中在六個大略的都會中心（常態分布，σ 8 km），一成均勻散布。
/// 中心、權重、σ 都是自訂的假設，不是由任何事故資料推得。
fn clustered(rng: &mut Rng) -> Vec<Point> {
    let cities = [
        (25.04, 121.55, 0.30),
        (25.01, 121.30, 0.12),
        (24.15, 120.67, 0.18),
        (23.00, 120.21, 0.12),
        (22.63, 120.31, 0.20),
        (23.98, 121.60, 0.08),
    ];
    let centers: Vec<(Point, f64)> = cities
        .iter()
        .map(|&(lat, lon, w)| (projected(lat, lon), w))
        .collect();
    (0..POINTS)
        .map(|_| {
            if rng.unit() < 0.1 {
                return projected(rng.range(21.9, 25.3), rng.range(120.0, 122.0));
            }
            let mut pick = rng.unit();
            let mut center = centers[0].0;
            for &(c, w) in &centers {
                center = c;
                if pick < w {
                    break;
                }
                pick -= w;
            }
            Point {
                x: center.x + 8_000.0 * rng.normal(),
                y: center.y + 8_000.0 * rng.normal(),
            }
        })
        .collect()
}

fn main() {
    println!(
        "合成資料、固定種子 {SEED}；{POINTS} 點、{QUERIES} 次 {RADIUS} m 查詢，圓心取自資料點。"
    );
    println!(
        "| 分布 | 排序 | 每組筆數 | 組數 | 讀取筆數占比 平均 | 中位 | P95 | 最大 | 讀取組數 平均 |"
    );
    println!("|---|---|---:|---:|---:|---:|---:|---:|---:|");
    for (name, generate) in [
        ("均勻", uniform as fn(&mut Rng) -> Vec<Point>),
        ("群聚", clustered),
    ] {
        let mut rng = Rng::new(SEED);
        let raw = generate(&mut rng);
        let centers: Vec<Point> = (0..QUERIES).map(|_| raw[rng.below(raw.len())]).collect();
        let mut by_hilbert = raw.clone();
        hilbert_sort(&mut by_hilbert);
        for (order, points) in [("原始亂序", &raw), ("Hilbert", &by_hilbert)] {
            for group_size in [16_384, 4_096, 1_024] {
                let index = GroupedPoints::new(points.clone(), group_size);
                let mut fractions = Vec::with_capacity(QUERIES);
                let mut groups = 0usize;
                for &c in &centers {
                    let r = index.query_circle(c, RADIUS);
                    groups += r.groups_read;
                    fractions.push(100.0 * r.points_read as f64 / index.len() as f64);
                }
                fractions.sort_by(f64::total_cmp);
                println!(
                    "| {name} | {order} | {group_size} | {} | {:.2}% | {:.2}% | {:.2}% | {:.2}% | {:.1} |",
                    index.group_count(),
                    fractions.iter().sum::<f64>() / QUERIES as f64,
                    fractions[QUERIES / 2],
                    fractions[QUERIES * 95 / 100],
                    fractions[QUERIES - 1],
                    groups as f64 / QUERIES as f64,
                );
            }
        }
    }
}
