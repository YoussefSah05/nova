//! Which parts of a title a stage has already processed, as sorted,
//! non-overlapping `[start, end)` intervals in seconds.
//!
//! Moved unchanged from the caption session, which uses them for its windows;
//! later stages track their ranges the same way.

/// Comparison tolerance (seconds).
pub const EPS: f64 = 0.05;

/// Earliest uncovered instant in `[from, limit)`. `None` means fully covered up
/// to `limit`. `covered` must be sorted and merged (see [`merge_interval`]).
pub fn next_gap(covered: &[(f64, f64)], from: f64, limit: f64) -> Option<f64> {
    let mut cursor = from.max(0.0);
    for &(s, e) in covered {
        if e <= cursor + EPS {
            continue; // entirely behind the cursor
        }
        if s > cursor + EPS {
            break; // gap opens at `cursor`, before this interval
        }
        cursor = cursor.max(e); // covered through `e`; jump past it
    }
    (cursor < limit - EPS).then_some(cursor)
}

/// Whether `x` falls inside any covered interval.
pub fn point_covered(covered: &[(f64, f64)], x: f64) -> bool {
    covered.iter().any(|&(s, e)| x >= s - EPS && x <= e + EPS)
}

/// Merge `[start, end)` into a sorted, non-overlapping coverage set.
pub fn merge_interval(covered: &mut Vec<(f64, f64)>, start: f64, end: f64) {
    if end <= start + EPS {
        return;
    }
    covered.push((start, end));
    covered.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    let mut merged: Vec<(f64, f64)> = Vec::with_capacity(covered.len());
    for &(s, e) in covered.iter() {
        if let Some(last) = merged.last_mut() {
            if s <= last.1 + EPS {
                last.1 = last.1.max(e);
                continue;
            }
        }
        merged.push((s, e));
    }
    *covered = merged;
}

/// Total covered seconds (intervals are merged, so they don't overlap).
pub fn covered_total(covered: &[(f64, f64)]) -> f64 {
    covered.iter().map(|(s, e)| e - s).sum()
}

/// True if coverage reaches `duration` (the whole title is processed).
pub fn covers_to(covered: &[(f64, f64)], duration: f64) -> bool {
    duration.is_finite() && next_gap(covered, 0.0, duration - EPS).is_none()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn merge_interval_coalesces_adjacent_and_overlapping() {
        let mut c = Vec::new();
        merge_interval(&mut c, 0.0, 10.0);
        merge_interval(&mut c, 30.0, 40.0);
        merge_interval(&mut c, 9.5, 31.0); // bridges the gap
        assert_eq!(c, vec![(0.0, 40.0)]);
    }

    #[test]
    fn merge_interval_ignores_empty_ranges() {
        let mut c = vec![(0.0, 10.0)];
        merge_interval(&mut c, 20.0, 20.01);
        assert_eq!(c, vec![(0.0, 10.0)]);
    }

    #[test]
    fn next_gap_finds_first_hole_after_playhead() {
        let c = vec![(0.0, 20.0), (40.0, 60.0)];
        // Inside the first covered interval → jump to its end.
        assert_eq!(next_gap(&c, 5.0, 200.0), Some(20.0));
        // In the hole → return the playhead itself.
        assert_eq!(next_gap(&c, 25.0, 200.0), Some(25.0));
        // Past everything covered.
        assert_eq!(next_gap(&c, 50.0, 200.0), Some(60.0));
    }

    #[test]
    fn next_gap_none_when_covered_to_limit() {
        let c = vec![(0.0, 100.0)];
        assert_eq!(next_gap(&c, 10.0, 100.0), None);
    }

    #[test]
    fn covers_to_requires_full_coverage_not_just_prefetch_horizon() {
        // A single 95s window must NOT report a 600s file as complete, even
        // though it exceeds the 90s prefetch horizon.
        let c = vec![(0.0, 95.0)];
        assert!(!covers_to(&c, 600.0));
        assert!(covers_to(&[(0.0, 600.0)], 600.0));
        assert!(!covers_to(&[(0.0, 600.0)], f64::INFINITY));
    }

    #[test]
    fn point_covered_and_total() {
        let c = vec![(0.0, 10.0), (20.0, 25.0)];
        assert!(point_covered(&c, 10.0));
        assert!(!point_covered(&c, 15.0));
        assert!((covered_total(&c) - 15.0).abs() < 1e-9);
    }
}
