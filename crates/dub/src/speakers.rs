//! Who says each line, and the voice reference cloned for each speaker.
//!
//! - [`assign_turns`]: the default, from pyannote diarization turns (exclusive
//!   mode, one speaker at a time).
//! - [`cluster`]: the fallback without the gated diarization model, one speaker
//!   embedding per line clustered by cosine similarity. It over-splits (7 groups
//!   for about 3 people on Tears of Steel's first 12 lines) and cannot split two
//!   people inside one line.

use serde::Serialize;

use crate::plan::Line;

/// Lines shorter than this are widened (into the gaps around them) before their
/// embedding is taken; shorter clips carry too little of the voice.
pub const MIN_EMBED_SEC: f64 = 1.0;
/// Two groups join when their average cosine similarity reaches this.
/// WavLM-base-plus-sv's model card uses 0.86 for same-speaker verification;
/// lines in one film vary more (emotion, distance), so the default is looser.
pub const DEFAULT_THRESHOLD: f32 = 0.80;
/// Reference audio aimed for per speaker, and the clip lengths that count as
/// clean enough to clone from.
pub const REFERENCE_TARGET_SEC: f64 = 10.0;
pub const REFERENCE_MIN_CLIP_SEC: f64 = 1.5;
pub const REFERENCE_MAX_CLIP_SEC: f64 = 12.0;

/// The span to embed for line `i`: the line itself, widened to [`MIN_EMBED_SEC`]
/// around its middle but never into a neighbouring line.
pub fn embedding_span(lines: &[Line], i: usize) -> (f64, f64) {
    let line = &lines[i];
    if line.slot_sec() >= MIN_EMBED_SEC {
        return (line.start, line.end);
    }
    let floor = if i > 0 { lines[i - 1].end } else { 0.0 };
    let ceiling = lines.get(i + 1).map_or(f64::INFINITY, |next| next.start);
    let pad = (MIN_EMBED_SEC - line.slot_sec()) / 2.0;
    (
        (line.start - pad).max(floor).max(0.0),
        (line.end + pad).min(ceiling),
    )
}

/// Average-linkage agglomerative clustering. Returns a speaker id per input,
/// numbered by first appearance. Inputs without an embedding take the speaker of
/// the nearest line (by position) that has one; with none at all, everyone is
/// speaker 0.
pub fn cluster(embeddings: &[Option<Vec<f32>>], threshold: f32) -> Vec<usize> {
    let present: Vec<usize> = (0..embeddings.len())
        .filter(|&i| embeddings[i].is_some())
        .collect();
    if present.is_empty() {
        return vec![0; embeddings.len()];
    }
    let n = present.len();
    let vector = |k: usize| embeddings[present[k]].as_deref().unwrap_or_default();
    // Average similarity between live groups (Lance–Williams update on merge).
    let mut sim: Vec<Vec<f32>> = (0..n)
        .map(|a| {
            (0..n)
                .map(|b| {
                    if a == b {
                        0.0
                    } else {
                        cosine(vector(a), vector(b))
                    }
                })
                .collect()
        })
        .collect();
    let mut size = vec![1usize; n];
    let mut alive = vec![true; n];
    let mut group: Vec<usize> = (0..n).collect();
    loop {
        let mut best: Option<(usize, usize, f32)> = None;
        for a in (0..n).filter(|&a| alive[a]) {
            for b in (a + 1..n).filter(|&b| alive[b]) {
                if best.is_none_or(|(_, _, s)| sim[a][b] > s) {
                    best = Some((a, b, sim[a][b]));
                }
            }
        }
        let Some((a, b, s)) = best else { break };
        if s < threshold {
            break;
        }
        let (wa, wb) = (size[a] as f32, size[b] as f32);
        for c in (0..n).filter(|&c| alive[c] && c != a && c != b) {
            let merged = (wa * sim[a][c] + wb * sim[b][c]) / (wa + wb);
            sim[a][c] = merged;
            sim[c][a] = merged;
        }
        size[a] += size[b];
        alive[b] = false;
        for g in group.iter_mut().filter(|g| **g == b) {
            *g = a;
        }
    }

    let mut label_of: Vec<Option<usize>> = vec![None; embeddings.len()];
    for (k, &i) in present.iter().enumerate() {
        label_of[i] = Some(group[k]);
    }
    for i in 0..embeddings.len() {
        if label_of[i].is_none() {
            let nearest = present
                .iter()
                .min_by_key(|&&p| p.abs_diff(i))
                .copied()
                .unwrap_or(0);
            label_of[i] = label_of[nearest];
        }
    }
    let mut order: Vec<usize> = Vec::new();
    label_of
        .into_iter()
        .map(|label| {
            let label = label.unwrap_or(0);
            match order.iter().position(|&l| l == label) {
                Some(id) => id,
                None => {
                    order.push(label);
                    order.len() - 1
                }
            }
        })
        .collect()
}

/// One diarization turn: `[start, end)` spoken by `label`.
#[derive(Debug, Clone, PartialEq)]
pub struct Turn {
    pub start: f64,
    pub end: f64,
    pub label: String,
}

/// A speaker id per line from diarization turns: the label that overlaps the line
/// longest, or, with no overlap, the label of the turn nearest in time. Ids are
/// numbered by first appearance; with no turns at all, everyone is speaker 0.
pub fn assign_turns(lines: &[Line], turns: &[Turn]) -> Vec<usize> {
    let mut order: Vec<&str> = Vec::new();
    lines
        .iter()
        .map(|line| {
            let mut overlap: Vec<(&str, f64)> = Vec::new();
            for turn in turns {
                let shared = line.end.min(turn.end) - line.start.max(turn.start);
                if shared > 0.0 {
                    match overlap.iter_mut().find(|(label, _)| *label == turn.label) {
                        Some((_, total)) => *total += shared,
                        None => overlap.push((&turn.label, shared)),
                    }
                }
            }
            let gap = |turn: &Turn| (turn.start - line.end).max(line.start - turn.end).max(0.0);
            let label = overlap
                .iter()
                .max_by(|a, b| a.1.total_cmp(&b.1))
                .map(|(label, _)| *label)
                .or_else(|| {
                    turns
                        .iter()
                        .min_by(|a, b| gap(a).total_cmp(&gap(b)))
                        .map(|turn| turn.label.as_str())
                });
            match label {
                None => 0,
                Some(label) => match order.iter().position(|l| *l == label) {
                    Some(id) => id,
                    None => {
                        order.push(label);
                        order.len() - 1
                    }
                },
            }
        })
        .collect()
}

/// A line edge in silence moves at most this far to reach the speech.
pub const SNAP_MAX_SEC: f64 = 1.0;
/// A line end inside speech that goes on is extended at most this far.
pub const EXTEND_MAX_SEC: f64 = 0.6;

/// How many line starts and ends [`snap_to_speech`] moved.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize)]
pub struct Snapped {
    pub starts: usize,
    pub ends: usize,
}

/// Move line edges onto the speech diarization heard. Whisper's word times run
/// early by 0.2–0.9 s against the app's aligner on Tears of Steel, while pyannote
/// onsets agree with the aligner within about 30 ms; a dub placed on the Whisper
/// start talks before the actor does.
///
/// - **Start:** when it sits in silence, or in a turn that ends within
///   [`SNAP_MAX_SEC`], it moves to the first turn starting within that distance
///   (and before the line's end).
/// - **End:** when it sits in silence, it moves back to the last turn ending
///   within [`SNAP_MAX_SEC`] (and after the start); when the speech carries on, it
///   extends to that turn's end, by at most [`EXTEND_MAX_SEC`] and never into the
///   next line.
///
/// Lines stay in order; call [`crate::plan::set_rooms`] afterwards.
pub fn snap_to_speech(lines: &mut [Line], turns: &[Turn]) -> Snapped {
    let mut snapped = Snapped::default();
    let containing = |t: f64| turns.iter().find(|turn| turn.start <= t && t < turn.end);
    for i in 0..lines.len() {
        let (start, end) = (lines[i].start, lines[i].end);
        let previous_end = if i > 0 {
            lines[i - 1].end
        } else {
            f64::NEG_INFINITY
        };
        let next_start = lines.get(i + 1).map_or(f64::INFINITY, |next| next.start);

        let leaving_soon = containing(start).is_none_or(|turn| turn.end - start <= SNAP_MAX_SEC);
        let onset = turns
            .iter()
            .map(|turn| turn.start)
            .filter(|&t| t > start && t < (start + SNAP_MAX_SEC).min(end))
            .min_by(f64::total_cmp);
        let mut new_start = start;
        if let (true, Some(onset)) = (leaving_soon, onset) {
            new_start = onset;
        }
        new_start = new_start.max(previous_end);

        let mut new_end = end;
        match containing(end - 1e-6) {
            None => {
                let offset = turns
                    .iter()
                    .map(|turn| turn.end)
                    .filter(|&t| t < end && t > (end - SNAP_MAX_SEC).max(new_start))
                    .max_by(f64::total_cmp);
                if let Some(offset) = offset {
                    new_end = offset;
                }
            }
            Some(turn) => {
                new_end = turn.end.min(end + EXTEND_MAX_SEC).min(next_start).max(end);
            }
        }
        if new_end <= new_start {
            continue;
        }
        snapped.starts += usize::from(new_start != start);
        snapped.ends += usize::from(new_end != end);
        lines[i].start = new_start;
        lines[i].end = new_end;
    }
    snapped
}

/// The share of `line` that diarization heard as speech (any speaker), 0–1.
/// Whisper invents short lines over music ("Thank you."); they overlap no turn.
pub fn speech_share(line: &Line, turns: &[Turn]) -> f64 {
    let covered: f64 = turns
        .iter()
        .map(|turn| (line.end.min(turn.end) - line.start.max(turn.start)).max(0.0))
        .sum();
    (covered / line.slot_sec().max(1e-6)).min(1.0)
}

pub(crate) fn cosine(a: &[f32], b: &[f32]) -> f32 {
    let dot: f32 = a.iter().zip(b).map(|(x, y)| x * y).sum();
    let na: f32 = a.iter().map(|x| x * x).sum::<f32>().sqrt();
    let nb: f32 = b.iter().map(|x| x * x).sum::<f32>().sqrt();
    if na == 0.0 || nb == 0.0 {
        0.0
    } else {
        dot / (na * nb)
    }
}

/// The audio and transcript a speaker's voice is cloned from.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Reference {
    pub speaker: usize,
    /// Line indices, in time order.
    pub lines: Vec<usize>,
    pub seconds: f64,
    /// The source text of those lines, joined (Qwen3-TTS needs it).
    pub text: String,
}

/// Pick `speaker`'s reference: its longest lines of a clean length first, until
/// [`REFERENCE_TARGET_SEC`]; if none is long enough, its longest line anyway.
pub fn reference(lines: &[Line], speakers: &[usize], speaker: usize) -> Option<Reference> {
    let mut own: Vec<&Line> = lines
        .iter()
        .filter(|line| speakers.get(line.index) == Some(&speaker))
        .collect();
    own.sort_by(|a, b| b.slot_sec().total_cmp(&a.slot_sec()));
    let mut chosen: Vec<&Line> = Vec::new();
    let mut seconds = 0.0;
    for line in own
        .iter()
        .filter(|line| (REFERENCE_MIN_CLIP_SEC..=REFERENCE_MAX_CLIP_SEC).contains(&line.slot_sec()))
    {
        if seconds >= REFERENCE_TARGET_SEC {
            break;
        }
        chosen.push(line);
        seconds += line.slot_sec();
    }
    if chosen.is_empty() {
        let longest = own.first()?;
        chosen.push(longest);
        seconds = longest.slot_sec();
    }
    chosen.sort_by_key(|line| line.index);
    Some(Reference {
        speaker,
        lines: chosen.iter().map(|line| line.index).collect(),
        seconds,
        text: chosen
            .iter()
            .map(|line| line.text.as_str())
            .collect::<Vec<_>>()
            .join(" "),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(index: usize, start: f64, end: f64) -> Line {
        Line {
            index,
            start,
            end,
            room_end: end,
            text: format!("line {index}"),
        }
    }

    fn unit(angle: f32) -> Option<Vec<f32>> {
        Some(vec![angle.cos(), angle.sin(), 0.0])
    }

    #[test]
    fn short_lines_widen_without_entering_their_neighbours() {
        let lines = [line(0, 0.0, 2.0), line(1, 2.1, 2.4), line(2, 2.6, 5.0)];
        assert_eq!(embedding_span(&lines, 0), (0.0, 2.0));
        let (start, end) = embedding_span(&lines, 1);
        assert_eq!((start, end), (2.0, 2.6));
        let lone = [line(0, 0.2, 0.4)];
        let (start, end) = embedding_span(&lone, 0);
        assert!(start == 0.0 && (end - 0.8).abs() < 1e-9);
    }

    #[test]
    fn two_voices_form_two_groups_numbered_by_first_appearance() {
        // Voice A near 0 rad, voice B near 1.4 rad (cosine about 0.17 apart).
        let embeddings = [
            unit(1.40),
            unit(0.00),
            unit(1.45),
            unit(0.05),
            None,
            unit(0.02),
        ];
        let speakers = cluster(&embeddings, 0.8);
        assert_eq!(speakers, vec![0, 1, 0, 1, 1, 1]);
    }

    #[test]
    fn a_strict_threshold_keeps_everyone_apart() {
        let embeddings = [unit(0.0), unit(0.3), unit(0.6)];
        assert_eq!(cluster(&embeddings, 0.999), vec![0, 1, 2]);
        assert_eq!(cluster(&[None, None], 0.8), vec![0, 0]);
        assert!(cluster(&[], 0.8).is_empty());
    }

    fn turn(start: f64, end: f64, label: &str) -> Turn {
        Turn {
            start,
            end,
            label: label.into(),
        }
    }

    #[test]
    fn lines_take_the_turn_they_overlap_most() {
        let lines = [
            line(0, 0.0, 2.0),
            line(1, 2.0, 5.0),
            line(2, 6.0, 7.0),
            line(3, 20.0, 21.0),
        ];
        let turns = [
            turn(0.0, 1.5, "SPEAKER_03"),
            turn(1.5, 2.2, "SPEAKER_00"),
            turn(2.2, 3.0, "SPEAKER_03"),
            turn(3.0, 5.0, "SPEAKER_00"),
            turn(17.0, 18.0, "SPEAKER_03"),
            turn(24.0, 30.0, "SPEAKER_00"),
        ];
        // Line 1 has 0.8 s of 03 and 2.2 s of 00; line 2 overlaps nothing and its
        // nearest turn (3.0–5.0) is 00; line 3's nearest is 17–18 (2 s away, against 3 s).
        assert_eq!(assign_turns(&lines, &turns), vec![0, 1, 1, 0]);
        assert_eq!(assign_turns(&lines, &[]), vec![0, 0, 0, 0]);
    }

    #[test]
    fn early_starts_move_onto_the_speech() {
        // Whisper's starts run early: line 0 starts in silence, line 1 inside the
        // last moments of another speaker's turn.
        let mut lines = vec![line(0, 4.32, 6.24), line(1, 30.0, 34.28)];
        let turns = [
            turn(4.705, 6.9, "A"),
            turn(23.9, 30.19, "B"),
            turn(30.42, 35.97, "C"),
        ];
        let snapped = snap_to_speech(&mut lines, &turns);
        assert_eq!((lines[0].start, lines[1].start), (4.705, 30.42));
        // Line 0's end is inside speech that goes on: extended to the turn's end.
        assert!((lines[0].end - 6.84).abs() < 1e-9, "{}", lines[0].end);
        // Line 1's end is inside a turn that goes on past the cap.
        assert!((lines[1].end - 34.88).abs() < 1e-9, "{}", lines[1].end);
        assert_eq!(snapped, Snapped { starts: 2, ends: 2 });
    }

    #[test]
    fn edges_in_speech_or_far_from_it_stay() {
        // Start inside a long turn (a sentence boundary mid-speech) stays; an end
        // in silence with no turn ending within reach stays.
        let mut lines = vec![line(0, 10.0, 12.0), line(1, 20.0, 22.0)];
        let turns = [turn(5.0, 11.5, "A"), turn(20.5, 20.9, "A")];
        snap_to_speech(&mut lines, &turns);
        assert_eq!(lines[0].start, 10.0);
        assert_eq!(lines[0].end, 11.5);
        // Line 1 starts in silence and moves to the onset; its end is in silence
        // but the last turn ended more than a second earlier, so it stays.
        assert_eq!((lines[1].start, lines[1].end), (20.5, 22.0));
        // Nothing heard: nothing moves.
        let mut alone = vec![line(0, 1.0, 2.0)];
        assert_eq!(snap_to_speech(&mut alone, &[]), Snapped::default());
        assert_eq!((alone[0].start, alone[0].end), (1.0, 2.0));
    }

    #[test]
    fn an_extension_never_reaches_the_next_line() {
        let mut lines = vec![line(0, 0.0, 2.0), line(1, 2.2, 4.0)];
        let turns = [turn(0.0, 3.0, "A"), turn(3.0, 4.5, "B")];
        snap_to_speech(&mut lines, &turns);
        assert_eq!(lines[0].end, 2.2);
        assert!(lines[1].start >= lines[0].end);
    }

    #[test]
    fn speech_share_counts_any_speaker() {
        let turns = [turn(0.0, 1.0, "A"), turn(1.5, 2.0, "B")];
        assert!((speech_share(&line(0, 0.0, 2.0), &turns) - 0.75).abs() < 1e-9);
        assert_eq!(speech_share(&line(1, 5.0, 6.0), &turns), 0.0);
    }

    #[test]
    fn a_reference_takes_long_clean_lines_in_time_order() {
        let lines = [
            line(0, 0.0, 0.8),
            line(1, 1.0, 5.0),
            line(2, 6.0, 20.0),
            line(3, 21.0, 27.0),
            line(4, 28.0, 31.0),
            line(5, 32.0, 34.0),
        ];
        let speakers = [0, 0, 0, 0, 0, 1];
        let reference = reference(&lines, &speakers, 0).unwrap();
        // Line 2 is longer than a clean clip; 3 (6 s) then 1 (4 s) reach 10 s.
        assert_eq!(reference.lines, vec![1, 3]);
        assert!((reference.seconds - 10.0).abs() < 1e-9);
        assert_eq!(reference.text, "line 1 line 3");
    }

    #[test]
    fn a_speaker_with_only_short_lines_still_gets_its_longest() {
        let lines = [line(0, 0.0, 0.5), line(1, 1.0, 1.9)];
        let reference = reference(&lines, &[0, 0], 0).unwrap();
        assert_eq!(reference.lines, vec![1]);
        assert!(super::reference(&lines, &[0, 0], 3).is_none());
    }
}
