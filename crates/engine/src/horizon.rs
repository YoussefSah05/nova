//! How far around the playhead a stage works.
//!
//! A stage processes only *due* units (those overlapping its work window
//! around the playhead), at most a batch at a time and in timeline order, and
//! keeps results in memory only inside a wider *keep* window. Everything
//! outside is either not needed yet or can be read back from the cache after a
//! seek.

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Horizon {
    /// Seconds behind the playhead a unit may end and still be due.
    pub due_behind: f64,
    /// Seconds ahead of the playhead a unit may start and still be due.
    pub due_ahead: f64,
    /// The lead kept under memory pressure ([`Horizon::constrained`]): the
    /// least the stage must stay ahead for the player not to wait on it.
    pub min_due_ahead: f64,
    /// Results are dropped from memory once they end this far behind ...
    pub keep_behind: f64,
    /// ... or start this far ahead of the playhead.
    pub keep_ahead: f64,
    /// Units handed to the stage per batch.
    pub batch: usize,
}

impl Horizon {
    /// Caption translation: the numbers the player used before translation
    /// moved into the engine (lines from 10 s behind to 90 s ahead, batches
    /// of 8, kept from 30 s behind to 120 s ahead).
    pub const TRANSLATION: Self = Self {
        due_behind: 10.0,
        due_ahead: 90.0,
        min_due_ahead: 30.0,
        keep_behind: 30.0,
        keep_ahead: 120.0,
        batch: 8,
    };

    /// The same horizon with its lead cut to the minimum, for when the
    /// machine is short of memory: no work beyond what playback needs soon.
    pub fn constrained(self) -> Self {
        Self {
            due_ahead: self.min_due_ahead.min(self.due_ahead),
            ..self
        }
    }

    /// Whether a unit spanning `[start, end]` is due.
    pub fn is_due(&self, start: f64, end: f64, playhead: f64) -> bool {
        end > playhead - self.due_behind && start < playhead + self.due_ahead
    }

    /// Whether a result spanning `[start, end]` stays in memory.
    pub fn is_kept(&self, start: f64, end: f64, playhead: f64) -> bool {
        !(end < playhead - self.keep_behind || start > playhead + self.keep_ahead)
    }

    /// The next batch: due units not yet done, in the order given (timeline
    /// order), at most `batch` of them. `span` gives a unit's start and end.
    pub fn next_batch<'a, T>(
        &self,
        units: &'a [T],
        playhead: f64,
        span: impl Fn(&T) -> (f64, f64),
        done: impl Fn(&T) -> bool,
    ) -> Vec<&'a T> {
        units
            .iter()
            .filter(|u| {
                let (start, end) = span(u);
                !done(u) && self.is_due(start, end, playhead)
            })
            .take(self.batch)
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Debug, PartialEq)]
    struct Line(u32, f64, f64);

    fn span(l: &Line) -> (f64, f64) {
        (l.1, l.2)
    }

    fn lines(n: u32, every: f64) -> Vec<Line> {
        (0..n)
            .map(|i| Line(i, i as f64 * every, i as f64 * every + every - 0.5))
            .collect()
    }

    fn ids(batch: &[&Line]) -> Vec<u32> {
        batch.iter().map(|l| l.0).collect()
    }

    const H: Horizon = Horizon::TRANSLATION;

    #[test]
    fn due_window_matches_the_player_rule() {
        // end > playhead - 10 and start < playhead + 90 (strict, as before).
        assert!(H.is_due(0.0, 90.1, 100.0));
        assert!(!H.is_due(0.0, 90.0, 100.0));
        assert!(H.is_due(189.9, 195.0, 100.0));
        assert!(!H.is_due(190.0, 195.0, 100.0));
    }

    #[test]
    fn batches_are_bounded_ordered_and_skip_done_lines() {
        let all = lines(40, 5.0); // a line every 5 s, 0..200 s
        let first = H.next_batch(&all, 0.0, span, |_| false);
        assert_eq!(ids(&first), (0..8).collect::<Vec<_>>());
        let done: Vec<u32> = ids(&first);
        let second = H.next_batch(&all, 0.0, span, |l| done.contains(&l.0));
        assert_eq!(ids(&second), (8..16).collect::<Vec<_>>());
    }

    #[test]
    fn nothing_beyond_the_window_is_due() {
        let all = lines(40, 5.0);
        let done: Vec<u32> = (0..18).collect(); // everything up to 90 s
        assert!(H
            .next_batch(&all, 0.0, span, |l| done.contains(&l.0))
            .is_empty());
    }

    #[test]
    fn a_backwards_seek_makes_earlier_lines_due_again() {
        let all = lines(40, 5.0);
        // Playing at 150 s: lines from 140 s on are due.
        assert_eq!(H.next_batch(&all, 150.0, span, |_| false)[0].0, 28);
        // After a seek back to 20 s, with nothing in memory for that range.
        assert_eq!(H.next_batch(&all, 20.0, span, |_| false)[0].0, 2);
    }

    #[test]
    fn keep_window_matches_the_player_rule() {
        // Dropped when end < playhead - 30 or start > playhead + 120.
        assert!(H.is_kept(60.0, 70.0, 100.0));
        assert!(!H.is_kept(60.0, 69.9, 100.0));
        assert!(H.is_kept(220.0, 225.0, 100.0));
        assert!(!H.is_kept(220.1, 225.0, 100.0));
    }

    #[test]
    fn a_constrained_horizon_keeps_only_the_minimum_lead() {
        let h = Horizon::TRANSLATION.constrained();
        assert_eq!(h.due_ahead, 30.0);
        assert!(h.is_due(29.0, 31.0, 0.0));
        assert!(!h.is_due(31.0, 33.0, 0.0));
        // Results already kept are not dropped any sooner.
        assert_eq!(h.keep_ahead, Horizon::TRANSLATION.keep_ahead);
    }
}
