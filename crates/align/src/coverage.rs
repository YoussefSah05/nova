//! How far a windowed caption pass may mark audio as done.
//!
//! The VOD caption path decodes fixed windows and advances a coverage
//! cursor. When every segment Whisper returned is complete, the remainder of
//! the window used to be assumed silent and covered. Whisper, however, can
//! stop decoding early inside a window, most often after a long pause, and
//! the speech it skipped was then never read: whole sentences went missing
//! from the captions. The VAD gives an independent check.

use crate::vad::speech_within;

/// Undecoded speech of at least this length means Whisper stopped early.
pub const MISSED_SPEECH_SEC: f64 = 0.5;
/// Speech this close after the last decoded word belongs to it.
const TAIL_SLACK_SEC: f64 = 0.2;
/// Restart this long before the missed speech, for context.
const LEAD_IN_SEC: f64 = 0.3;
/// A restart closer than this to the window start would re-read the same
/// audio; force progress instead.
const MIN_RESTART_GAP_SEC: f64 = 1.0;

/// Where coverage may advance to.
///
/// - `regions`: VAD speech regions in absolute seconds (any order of
///   windows, sorted within).
/// - `heard_to`: end of the last segment kept from this window
///   (`gap_start` if none).
/// - `advance`: where the caller would advance without this check.
/// - `min_advance`: forced progress when nothing could be kept.
///
/// If speech the transcript does not cover lies before `advance`, coverage
/// stops just before it so the next window reads it.
pub fn speech_aware_advance(
    regions: &[(f64, f64)],
    gap_start: f64,
    heard_to: f64,
    advance: f64,
    min_advance: f64,
) -> f64 {
    let heard_to = heard_to.max(gap_start);
    let from = heard_to + TAIL_SLACK_SEC;
    if speech_within(regions, from, advance) < MISSED_SPEECH_SEC {
        return advance;
    }
    let first_missed = regions
        .iter()
        .map(|&(s, e)| (s.max(from), e))
        .find(|&(s, e)| e > s && s < advance)
        .map_or(heard_to, |(s, _)| s);
    let resume = (first_missed - LEAD_IN_SEC).max(heard_to);
    if resume > gap_start + MIN_RESTART_GAP_SEC {
        resume
    } else {
        (gap_start + min_advance).min(advance)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SPEECH: [(f64, f64); 2] = [(0.0, 5.0), (10.0, 15.0)];

    #[test]
    fn stops_before_speech_whisper_skipped() {
        let at = speech_aware_advance(&SPEECH, 0.0, 5.0, 27.0, 5.0);
        assert!((at - 9.7).abs() < 1e-9, "{at}");
    }

    #[test]
    fn advances_to_the_window_end_when_all_speech_was_decoded() {
        assert_eq!(speech_aware_advance(&SPEECH, 0.0, 15.0, 27.0, 5.0), 27.0);
        // A trailing breath shorter than the threshold does not hold it back.
        assert_eq!(
            speech_aware_advance(&[(0.0, 5.3)], 0.0, 5.0, 27.0, 5.0),
            27.0
        );
    }

    #[test]
    fn nothing_decoded_over_speech_still_makes_progress() {
        assert_eq!(speech_aware_advance(&SPEECH, 0.0, 0.0, 27.0, 5.0), 5.0);
        // ...but never past where the caller would have gone.
        assert_eq!(speech_aware_advance(&SPEECH, 0.0, 0.0, 3.0, 5.0), 3.0);
    }

    #[test]
    fn without_vad_regions_nothing_changes() {
        assert_eq!(speech_aware_advance(&[], 0.0, 5.0, 27.0, 5.0), 27.0);
    }
}
