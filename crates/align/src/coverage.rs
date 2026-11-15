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

/// Where coverage may advance to.
///
/// - `regions`: VAD speech regions in absolute seconds (any order of
///   windows, sorted within).
/// - `heard_to`: end of the last segment kept from this window
///   (`gap_start` if none).
/// - `advance`: where the caller would advance without this check.
///
/// If speech the transcript does not cover lies before `advance`, coverage
/// stops just before it so the next window reads it.
///
/// Only a window that decoded something and then stopped is held back. A
/// window that kept nothing over VAD speech (singing, music, crowd noise:
/// speech-like sound Whisper does not transcribe) advances as before;
/// re-reading it in small steps would decode the same audio many times.
pub fn speech_aware_advance(
    regions: &[(f64, f64)],
    gap_start: f64,
    heard_to: f64,
    advance: f64,
) -> f64 {
    let heard_to = heard_to.max(gap_start);
    if heard_to <= gap_start {
        return advance;
    }
    let from = heard_to + TAIL_SLACK_SEC;
    if speech_within(regions, from, advance) < MISSED_SPEECH_SEC {
        return advance;
    }
    let first_missed = regions
        .iter()
        .map(|&(s, e)| (s.max(from), e))
        .find(|&(s, e)| e > s && s < advance)
        .map_or(heard_to, |(s, _)| s);
    // Progress is guaranteed: the restart is at least the decoded part
    // past `gap_start`.
    (first_missed - LEAD_IN_SEC).max(heard_to).min(advance)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SPEECH: [(f64, f64); 2] = [(0.0, 5.0), (10.0, 15.0)];

    #[test]
    fn stops_before_speech_whisper_skipped() {
        let at = speech_aware_advance(&SPEECH, 0.0, 5.0, 27.0);
        assert!((at - 9.7).abs() < 1e-9, "{at}");
    }

    #[test]
    fn advances_to_the_window_end_when_all_speech_was_decoded() {
        assert_eq!(speech_aware_advance(&SPEECH, 0.0, 15.0, 27.0), 27.0);
        // A trailing breath shorter than the threshold does not hold it back.
        assert_eq!(speech_aware_advance(&[(0.0, 5.3)], 0.0, 5.0, 27.0), 27.0);
    }

    #[test]
    fn a_window_that_kept_nothing_advances_as_before() {
        // Speech-like sound Whisper does not transcribe: not re-read.
        assert_eq!(speech_aware_advance(&SPEECH, 0.0, 0.0, 27.0), 27.0);
        assert_eq!(speech_aware_advance(&SPEECH, 0.0, 0.0, 3.0), 3.0);
    }

    #[test]
    fn a_short_decoded_head_still_holds_back_the_skipped_speech() {
        // Whisper kept 0.8 s and skipped speech from 1.0 s: resume at the
        // decoded end, not at a forced step past the skipped speech.
        let at = speech_aware_advance(&[(0.0, 0.8), (1.0, 5.0)], 0.0, 0.8, 27.0);
        assert!((at - 0.8).abs() < 1e-9, "{at}");
    }

    #[test]
    fn without_vad_regions_nothing_changes() {
        assert_eq!(speech_aware_advance(&[], 0.0, 5.0, 27.0), 27.0);
    }
}
