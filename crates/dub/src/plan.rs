//! The line plan: transcript segments merged into dub lines, each with the slot it
//! should fill and the room it may spill into before the next line starts.

use serde::Serialize;

/// Merge a segment into the line before it when it starts less than this after
/// that line ends and the line has not finished its sentence ("…awesome in" +
/// "space.").
pub const MERGE_GAP_SEC: f64 = 0.25;
/// A merged line never grows past this, so one take stays a manageable length.
pub const MAX_LINE_SEC: f64 = 12.0;
/// Room ends this long before the next line, so two voices never touch.
pub const NEXT_LINE_GUARD_SEC: f64 = 0.12;
/// A line may run on at most this long past its own end.
pub const MAX_SPILL_SEC: f64 = 1.5;

/// One transcript segment, as stored.
#[derive(Debug, Clone, PartialEq)]
pub struct SourceLine {
    pub start: f64,
    pub end: f64,
    pub text: String,
}

/// One line to dub.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Line {
    pub index: usize,
    pub start: f64,
    pub end: f64,
    /// Latest end the dub may reach: the next line's start (less the guard), at
    /// most [`MAX_SPILL_SEC`] past `end`, never before `end`.
    pub room_end: f64,
    pub text: String,
}

impl Line {
    pub fn slot_sec(&self) -> f64 {
        self.end - self.start
    }

    pub fn room_sec(&self) -> f64 {
        self.room_end - self.start
    }
}

/// Merge `source` (ordered by start) into dub lines. Blank segments are dropped.
pub fn lines(source: &[SourceLine], media_end: f64) -> Vec<Line> {
    let mut merged: Vec<(f64, f64, String)> = Vec::new();
    for segment in source {
        let text = segment.text.trim();
        if text.is_empty() || segment.end <= segment.start {
            continue;
        }
        if let Some((start, end, joined)) = merged.last_mut() {
            let joins = segment.start - *end < MERGE_GAP_SEC
                && !ends_sentence(joined)
                && segment.end - *start <= MAX_LINE_SEC;
            if joins {
                *end = end.max(segment.end);
                joined.push(' ');
                joined.push_str(text);
                continue;
            }
        }
        merged.push((segment.start, segment.end, text.to_string()));
    }

    let mut lines: Vec<Line> = merged
        .into_iter()
        .enumerate()
        .map(|(index, (start, end, text))| Line {
            index,
            start,
            end,
            room_end: end,
            text,
        })
        .collect();
    set_rooms(&mut lines, media_end);
    lines
}

/// Set each line's `room_end` from the line after it (call again after moving
/// line bounds).
pub fn set_rooms(lines: &mut [Line], media_end: f64) {
    for i in 0..lines.len() {
        let next = lines.get(i + 1).map_or(f64::INFINITY, |next| next.start);
        let end = lines[i].end;
        lines[i].room_end = (next - NEXT_LINE_GUARD_SEC)
            .min(end + MAX_SPILL_SEC)
            .min(media_end)
            .max(end);
    }
}

/// Whether `text` ends a sentence (closing quotes and brackets aside).
pub fn ends_sentence(text: &str) -> bool {
    text.trim_end()
        .trim_end_matches(['"', '\'', '»', '”', ')', ']'])
        .ends_with(['.', '?', '!', '…', '؟'])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seg(start: f64, end: f64, text: &str) -> SourceLine {
        SourceLine {
            start,
            end,
            text: text.into(),
        }
    }

    #[test]
    fn an_unfinished_sentence_takes_the_fragment_after_it() {
        let lines = lines(
            &[
                seg(
                    27.37,
                    29.61,
                    "You have your robotics and I just want to be awesome in",
                ),
                seg(29.63, 30.07, "space."),
                seg(30.68, 33.52, "Why don't you just admit it?"),
            ],
            100.0,
        );
        assert_eq!(lines.len(), 2);
        assert_eq!(
            lines[0].text,
            "You have your robotics and I just want to be awesome in space."
        );
        assert_eq!((lines[0].start, lines[0].end), (27.37, 30.07));
        assert_eq!(lines[1].index, 1);
    }

    #[test]
    fn finished_sentences_far_gaps_and_long_lines_stay_apart() {
        let finished = lines(&[seg(0.0, 1.0, "Hi."), seg(1.1, 2.0, "there")], 10.0);
        assert_eq!(finished.len(), 2);
        let far = lines(&[seg(0.0, 1.0, "and"), seg(1.5, 2.0, "then")], 10.0);
        assert_eq!(far.len(), 2);
        let long = lines(&[seg(0.0, 11.0, "a long"), seg(11.1, 13.0, "run")], 20.0);
        assert_eq!(long.len(), 2);
        let quoted = lines(
            &[seg(0.0, 1.0, "He said \"go.\""), seg(1.1, 2.0, "x")],
            10.0,
        );
        assert_eq!(quoted.len(), 2);
    }

    #[test]
    fn room_stops_short_of_the_next_line_and_the_spill_cap() {
        let lines = lines(
            &[
                seg(0.0, 2.0, "One."),
                seg(2.5, 3.0, "Two."),
                seg(10.0, 11.0, "Three."),
                seg(11.05, 12.0, "Four."),
            ],
            11.8,
        );
        assert!((lines[0].room_end - 2.38).abs() < 1e-9);
        assert_eq!(lines[1].room_end, 4.5);
        // The next line starts before this one's end plus the guard: room is the end.
        assert_eq!(lines[2].room_end, 11.0);
        // The media ends inside the segment: room never goes below the end.
        assert_eq!(lines[3].room_end, 12.0);
        assert!((lines[0].slot_sec() - 2.0).abs() < 1e-9);
        assert!((lines[0].room_sec() - 2.38).abs() < 1e-9);
    }

    #[test]
    fn blank_and_empty_segments_are_dropped() {
        let lines = lines(
            &[
                seg(0.0, 1.0, "  "),
                seg(2.0, 2.0, "x"),
                seg(3.0, 4.0, "Yes."),
            ],
            9.0,
        );
        assert_eq!(lines.len(), 1);
        assert_eq!(lines[0].index, 0);
    }
}
