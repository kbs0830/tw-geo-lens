//! 把點切成固定筆數的分組（對應 Parquet row group），每組記一個 bbox；
//! 查圓形範圍時只讀 bbox 與圓相交的組。
//!
//! 坐標是平面公尺（例如 TWD97 TM2），距離用歐氏距離。

use crate::hilbert;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, Copy)]
pub struct Bbox {
    pub min: Point,
    pub max: Point,
}

impl Bbox {
    /// `points` 不可為空。
    pub fn of(points: &[Point]) -> Self {
        let mut b = Bbox {
            min: points[0],
            max: points[0],
        };
        for p in points {
            b.min.x = b.min.x.min(p.x);
            b.min.y = b.min.y.min(p.y);
            b.max.x = b.max.x.max(p.x);
            b.max.y = b.max.y.max(p.y);
        }
        b
    }

    /// 圓（含邊界）是否碰到這個框。
    ///
    /// 不需要容許誤差：框內任一點的 |dx|、|dy| 都不小於這裡算出的值，而浮點的
    /// 減、乘、加在捨入後仍保持大小順序，所以有命中點的組一定會被選中。
    pub fn intersects_circle(&self, center: Point, radius: f64) -> bool {
        let dx = (self.min.x - center.x).max(center.x - self.max.x).max(0.0);
        let dy = (self.min.y - center.y).max(center.y - self.max.y).max(0.0);
        dx * dx + dy * dy <= radius * radius
    }
}

/// 點是否在圓內（含邊界）。
pub fn within(p: Point, center: Point, radius: f64) -> bool {
    let (dx, dy) = (p.x - center.x, p.y - center.y);
    dx * dx + dy * dy <= radius * radius
}

/// 依 Hilbert 鍵值排序；格網鋪在這批點自己的範圍上，兩軸用同一個比例。
pub fn hilbert_sort(points: &mut [Point]) {
    if points.is_empty() {
        return;
    }
    let b = Bbox::of(points);
    let span = (b.max.x - b.min.x).max(b.max.y - b.min.y);
    let scale = if span > 0.0 {
        f64::from(hilbert::SIDE - 1) / span
    } else {
        0.0
    };
    points.sort_by_cached_key(|p| {
        hilbert::key(
            ((p.x - b.min.x) * scale) as u32,
            ((p.y - b.min.y) * scale) as u32,
        )
    });
}

/// 一次查詢的結果與讀取量。
#[derive(Debug)]
pub struct QueryResult {
    pub hits: Vec<Point>,
    pub groups_read: usize,
    pub points_read: usize,
}

pub struct GroupedPoints {
    points: Vec<Point>,
    boxes: Vec<Bbox>,
    group_size: usize,
}

impl GroupedPoints {
    /// 照傳入的順序分組（要不要先排序由呼叫端決定）。
    /// 坐標必須都是有限值，`group_size` 必須大於 0。
    pub fn new(points: Vec<Point>, group_size: usize) -> Self {
        assert!(group_size > 0, "group_size 必須大於 0");
        assert!(
            points.iter().all(|p| p.x.is_finite() && p.y.is_finite()),
            "坐標必須是有限值"
        );
        let boxes = points.chunks(group_size).map(Bbox::of).collect();
        Self {
            points,
            boxes,
            group_size,
        }
    }

    pub fn len(&self) -> usize {
        self.points.len()
    }

    pub fn is_empty(&self) -> bool {
        self.points.is_empty()
    }

    pub fn group_count(&self) -> usize {
        self.boxes.len()
    }

    pub fn query_circle(&self, center: Point, radius: f64) -> QueryResult {
        let mut result = QueryResult {
            hits: Vec::new(),
            groups_read: 0,
            points_read: 0,
        };
        for (group, bbox) in self.points.chunks(self.group_size).zip(&self.boxes) {
            if !bbox.intersects_circle(center, radius) {
                continue;
            }
            result.groups_read += 1;
            result.points_read += group.len();
            result
                .hits
                .extend(group.iter().filter(|p| within(**p, center, radius)));
        }
        result
    }
}
