//! 性質測試：剪枝查詢的命中點必須和暴力掃描完全一樣。

use tw_geo_core::index::{GroupedPoints, Point, hilbert_sort, within};
use tw_geo_core::rng::Rng;

fn sorted_bits(points: &[Point]) -> Vec<(u64, u64)> {
    let mut v: Vec<_> = points
        .iter()
        .map(|p| (p.x.to_bits(), p.y.to_bits()))
        .collect();
    v.sort_unstable();
    v
}

fn assert_matches_brute_force(all: &[Point], index: &GroupedPoints, center: Point, radius: f64) {
    let want: Vec<Point> = all
        .iter()
        .copied()
        .filter(|p| within(*p, center, radius))
        .collect();
    let got = index.query_circle(center, radius);
    assert_eq!(
        sorted_bits(&got.hits),
        sorted_bits(&want),
        "center={center:?} radius={radius}"
    );
    assert!(got.points_read <= all.len() && got.groups_read <= index.group_count());
}

#[test]
fn random_datasets_match_brute_force() {
    let mut rng = Rng::new(20_270_101);
    for case in 0..400 {
        let n = rng.below(3000);
        let span = [1.0, 500.0, 5_000.0, 400_000.0][rng.below(4)];
        let mut points: Vec<Point> = (0..n)
            .map(|_| Point {
                x: 100_000.0 + rng.range(0.0, span),
                y: 2_400_000.0 + rng.range(0.0, span),
            })
            .collect();
        // 一部分案例放大量重複點。
        if case % 5 == 0 && n > 10 {
            let dup = points[0];
            points[n / 2..].fill(dup);
        }
        // 排序與否都不能漏點。
        if case % 2 == 0 {
            hilbert_sort(&mut points);
        }
        let group_size = 1 + rng.below(200);
        let index = GroupedPoints::new(points.clone(), group_size);
        for q in 0..60 {
            let (center, radius) = if q % 3 == 0 && !points.is_empty() {
                // 半徑剛好等於到某一點的距離（邊界）。
                let a = points[rng.below(points.len())];
                let c = Point {
                    x: a.x + rng.range(-600.0, 600.0),
                    y: a.y + rng.range(-600.0, 600.0),
                };
                (c, (a.x - c.x).hypot(a.y - c.y))
            } else {
                let c = Point {
                    x: 100_000.0 + rng.range(-0.2, 1.2) * span,
                    y: 2_400_000.0 + rng.range(-0.2, 1.2) * span,
                };
                (c, [0.0, 1.0, 500.0, span][rng.below(4)])
            };
            assert_matches_brute_force(&points, &index, center, radius);
        }
    }
}

/// 整數格點上，半徑落在點上、框邊上的情形可以精確構造。
#[test]
fn exact_boundary_hits_are_kept() {
    let mut points: Vec<Point> = (0..40)
        .flat_map(|x| {
            (0..40).map(move |y| Point {
                x: f64::from(x) * 100.0,
                y: f64::from(y) * 100.0,
            })
        })
        .collect();
    hilbert_sort(&mut points);
    for group_size in [1, 4, 7, 64] {
        let index = GroupedPoints::new(points.clone(), group_size);
        for center in [
            (0.0, 0.0),
            (-500.0, 0.0),
            (1900.0, 1900.0),
            (4400.0, 3900.0),
        ] {
            let c = Point {
                x: center.0,
                y: center.1,
            };
            for radius in [0.0, 100.0, 500.0, 1000.0] {
                assert_matches_brute_force(&points, &index, c, radius);
            }
        }
    }
}

#[test]
fn empty_input() {
    let index = GroupedPoints::new(Vec::new(), 16);
    let r = index.query_circle(Point { x: 0.0, y: 0.0 }, 500.0);
    assert!(index.is_empty() && r.hits.is_empty() && r.groups_read == 0);
}
