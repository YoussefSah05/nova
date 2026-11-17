//! Fitting a synthesised take into its line: trim the silence around the speech,
//! then judge it against the slot and the room.
//!
//! The ladder, in order: fits the slot (with tolerance) → fits the room → retake
//! with another seed (keep the shortest) → `atempo` up to [`MAX_TEMPO`] → overflow,
//! recorded and kept. Speech is never cut.

use serde::Serialize;

/// A take this much longer than its slot still counts as fitting it (the ±10%
/// range Amazon's length-control work tested).
pub const SLOT_TOLERANCE: f64 = 1.10;
/// Extra takes with new seeds before stretching.
pub const RETAKES: u32 = 2;
/// The fastest `atempo` the ladder applies. Netflix's guidance is to avoid
/// stretching, so it stays small and last.
pub const MAX_TEMPO: f64 = 1.15;
/// Frames quieter than this (RMS, dBFS) count as silence when trimming.
pub const SILENCE_DBFS: f64 = -45.0;
/// Kept around the speech when trimming, so word edges are not clipped.
pub const TRIM_PAD_SEC: f64 = 0.04;
const FRAME_SEC: f64 = 0.01;

/// How a line's take was placed.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "snake_case", tag = "kind")]
pub enum Fit {
    /// Within the slot (and its tolerance).
    Slot,
    /// Past the slot, within the room before the next line.
    Room,
    /// Sped up by `tempo` to reach the room.
    Stretched { tempo: f64 },
    /// Still `over_sec` past the room after the largest stretch.
    Overflow { tempo: f64, over_sec: f64 },
}

/// Where a take of `speech_sec` lands, without stretching: `Some(Slot | Room)`,
/// or `None` when it is too long for the room. The slot's tolerance never reaches
/// past the room, so a take never runs into the next line.
pub fn judge(speech_sec: f64, slot_sec: f64, room_sec: f64) -> Option<Fit> {
    if speech_sec <= (slot_sec * SLOT_TOLERANCE).min(room_sec) {
        Some(Fit::Slot)
    } else if speech_sec <= room_sec {
        Some(Fit::Room)
    } else {
        None
    }
}

/// The last rungs for a take too long for its room.
pub fn stretch(speech_sec: f64, room_sec: f64) -> Fit {
    let needed = speech_sec / room_sec.max(1e-6);
    if needed <= MAX_TEMPO {
        Fit::Stretched { tempo: needed }
    } else {
        Fit::Overflow {
            tempo: MAX_TEMPO,
            over_sec: speech_sec / MAX_TEMPO - room_sec,
        }
    }
}

/// Of several takes `(speech_sec, hit_limit)`, the one to keep: the shortest with
/// speech that did not run into the length limit. A take the guard stopped may end
/// mid-word or in babble, so it is never used; with no usable take, `None`.
pub fn best_take(takes: &[(f64, bool)]) -> Option<usize> {
    takes
        .iter()
        .enumerate()
        .filter(|(_, (speech, hit))| !hit && *speech > 0.0)
        .min_by(|a, b| a.1 .0.total_cmp(&b.1 .0))
        .map(|(i, _)| i)
}

/// The speech inside mono `samples`: `(first, last)` sample bounds after dropping
/// leading and trailing frames below [`SILENCE_DBFS`], padded by
/// [`TRIM_PAD_SEC`]. `None` for a take with no speech at all.
pub fn speech_bounds(samples: &[f32], rate: u32) -> Option<(usize, usize)> {
    let frame = ((rate as f64 * FRAME_SEC) as usize).max(1);
    let floor = 10f64.powf(SILENCE_DBFS / 20.0);
    let loud = |chunk: &[f32]| {
        let power = chunk.iter().map(|s| (*s as f64).powi(2)).sum::<f64>() / chunk.len() as f64;
        power.sqrt() >= floor
    };
    let frames: Vec<&[f32]> = samples.chunks(frame).collect();
    let first = frames.iter().position(|chunk| loud(chunk))?;
    let last = frames.iter().rposition(|chunk| loud(chunk))?;
    let pad = (rate as f64 * TRIM_PAD_SEC) as usize;
    let start = (first * frame).saturating_sub(pad);
    let end = ((last + 1) * frame + pad).min(samples.len());
    Some((start, end))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_ladder_prefers_slot_then_room() {
        assert_eq!(judge(2.0, 2.0, 3.0), Some(Fit::Slot));
        assert_eq!(judge(2.19, 2.0, 3.0), Some(Fit::Slot));
        // The tolerance stops at the room: the next line starts right after.
        assert_eq!(judge(3.3, 3.0, 3.0), None);
        assert_eq!(judge(2.5, 2.0, 3.0), Some(Fit::Room));
        assert_eq!(judge(3.1, 2.0, 3.0), None);
    }

    #[test]
    fn stretching_is_capped_and_the_rest_is_overflow() {
        match stretch(3.3, 3.0) {
            Fit::Stretched { tempo } => assert!((tempo - 1.1).abs() < 1e-9),
            other => panic!("{other:?}"),
        }
        match stretch(4.6, 3.0) {
            Fit::Overflow { tempo, over_sec } => {
                assert_eq!(tempo, MAX_TEMPO);
                assert!((over_sec - (4.6 / 1.15 - 3.0)).abs() < 1e-9);
            }
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn the_shortest_take_wins_unless_it_ran_away() {
        assert_eq!(
            best_take(&[(3.0, false), (2.5, false), (2.8, false)]),
            Some(1)
        );
        assert_eq!(best_take(&[(9.0, true), (3.0, false)]), Some(1));
        assert_eq!(best_take(&[(1.0, true), (3.0, false)]), Some(1));
        assert_eq!(best_take(&[(9.0, true), (8.0, true)]), None);
        assert_eq!(best_take(&[(0.0, false), (5.0, true)]), None);
        assert_eq!(best_take(&[(0.0, false), (2.0, false)]), Some(1));
        assert_eq!(best_take(&[]), None);
    }

    #[test]
    fn silence_around_the_speech_is_trimmed_with_a_pad() {
        let rate = 1000;
        let mut samples = vec![0.0f32; 300];
        samples.extend(std::iter::repeat_n(0.3f32, 500));
        samples.extend(vec![0.0001f32; 200]);
        let (start, end) = speech_bounds(&samples, rate).unwrap();
        assert_eq!((start, end), (260, 840));
        assert!(speech_bounds(&[0.0; 500], rate).is_none());
    }
}
