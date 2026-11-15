//! Retry with backoff for a stage's units (a translation batch, an ASR window,
//! a TTS line). A failure waits before the next try, twice as long each time
//! up to a ceiling; a success resets it. Only the first failure of a run is
//! worth reporting: the rest repeat it.

use std::time::Duration;

#[derive(Debug, Clone)]
pub struct Backoff {
    min: Duration,
    max: Duration,
    next: Duration,
    failing: bool,
}

/// What to do after a failure.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Retry {
    /// Wait this long before trying again.
    pub after: Duration,
    /// The first failure since the last success: report it.
    pub report: bool,
}

impl Backoff {
    /// Units that mostly fail for a moment (a model being swapped, a worker
    /// restarting): 0.5 s, doubling up to 30 s.
    pub const STAGE: (Duration, Duration) = (Duration::from_millis(500), Duration::from_secs(30));

    pub fn new(min: Duration, max: Duration) -> Self {
        Self {
            min,
            max: max.max(min),
            next: min,
            failing: false,
        }
    }

    pub fn stage() -> Self {
        Self::new(Self::STAGE.0, Self::STAGE.1)
    }

    /// Record a failure.
    pub fn failed(&mut self) -> Retry {
        let retry = Retry {
            after: self.next,
            report: !self.failing,
        };
        self.failing = true;
        self.next = (self.next * 2).min(self.max);
        retry
    }

    /// Record a success: the next failure waits the minimum and is reported.
    pub fn succeeded(&mut self) {
        self.next = self.min;
        self.failing = false;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MS: fn(u64) -> Duration = Duration::from_millis;

    #[test]
    fn waits_double_up_to_the_ceiling_and_only_the_first_is_reported() {
        let mut b = Backoff::new(MS(500), MS(3000));
        let runs: Vec<Retry> = (0..5).map(|_| b.failed()).collect();
        let waits: Vec<u64> = runs.iter().map(|r| r.after.as_millis() as u64).collect();
        assert_eq!(waits, [500, 1000, 2000, 3000, 3000]);
        assert!(runs[0].report);
        assert!(runs[1..].iter().all(|r| !r.report));
    }

    #[test]
    fn a_success_starts_over() {
        let mut b = Backoff::stage();
        b.failed();
        b.failed();
        b.succeeded();
        assert_eq!(
            b.failed(),
            Retry {
                after: MS(500),
                report: true
            }
        );
    }

    #[test]
    fn a_ceiling_below_the_minimum_is_the_minimum() {
        let mut b = Backoff::new(MS(800), MS(100));
        assert_eq!(b.failed().after, MS(800));
        assert_eq!(b.failed().after, MS(800));
    }
}
