//! WebVTT generation with the post-processing rules from
//! `docs/reference/whisper.md`:
//! - merge cues shorter than 1.5s into the neighbouring cue, within the
//!   subtitle limits ([`MAX_CUE_CHARS`], [`MAX_CUE_SEC`]),
//! - wrap cue text to two lines at natural boundaries ([`nova_align::cues::break_lines`]),
//! - trim whitespace.
//!
//! Pure and deterministic so it can be unit-tested without a model.

use nova_core::TranscriptSegment;

use nova_align::cues::{break_lines, MAX_CUE_CHARS, MAX_CUE_SEC};

const MIN_CUE_SEC: f64 = 1.5;
/// Don't merge across a silence longer than this — likely a speaker/scene change.
const MAX_MERGE_GAP_SEC: f64 = 0.5;

/// Render transcript segments as a WebVTT document.
pub fn segments_to_vtt(segments: &[TranscriptSegment]) -> String {
    let cues = merge_short_cues(segments);

    let mut out = String::from("WEBVTT\n");
    for (i, cue) in cues.iter().enumerate() {
        out.push('\n');
        out.push_str(&(i + 1).to_string());
        out.push('\n');
        out.push_str(&format_timestamp(cue.start_sec));
        out.push_str(" --> ");
        out.push_str(&format_timestamp(cue.end_sec));
        out.push('\n');
        out.push_str(&break_lines(&cue.text));
        out.push('\n');
    }
    out
}

struct Cue {
    start_sec: f64,
    end_sec: f64,
    text: String,
}

/// Grow cues shorter than [`MIN_CUE_SEC`] by absorbing the following segment,
/// unless separated by a gap larger than [`MAX_MERGE_GAP_SEC`].
fn merge_short_cues(segments: &[TranscriptSegment]) -> Vec<Cue> {
    let mut cues: Vec<Cue> = Vec::new();
    for seg in segments {
        let text = seg.text.trim();
        if text.is_empty() {
            continue;
        }
        if let Some(last) = cues.last_mut() {
            let last_dur = last.end_sec - last.start_sec;
            let gap = seg.start_sec - last.end_sec;
            // Never undo the cue limits `nova_align::cues::resegment` set.
            let fits = last.text.chars().count() + 1 + text.chars().count() <= MAX_CUE_CHARS
                && seg.end_sec - last.start_sec <= MAX_CUE_SEC;
            if last_dur < MIN_CUE_SEC && gap <= MAX_MERGE_GAP_SEC && fits {
                last.end_sec = seg.end_sec;
                last.text.push(' ');
                last.text.push_str(text);
                continue;
            }
        }
        cues.push(Cue {
            start_sec: seg.start_sec,
            end_sec: seg.end_sec,
            text: text.to_string(),
        });
    }
    cues
}

/// `HH:MM:SS.mmm` per the WebVTT spec.
fn format_timestamp(sec: f64) -> String {
    let total_ms = (sec.max(0.0) * 1000.0).round() as u64;
    let ms = total_ms % 1000;
    let total_s = total_ms / 1000;
    let s = total_s % 60;
    let m = (total_s / 60) % 60;
    let h = total_s / 3600;
    format!("{h:02}:{m:02}:{s:02}.{ms:03}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use nova_align::cues::MAX_LINE_CHARS;
    use nova_core::TranscriptSegment;

    fn seg(seq: i64, start: f64, end: f64, text: &str) -> TranscriptSegment {
        TranscriptSegment {
            seq,
            start_sec: start,
            end_sec: end,
            text: text.to_string(),
            words: None,
        }
    }

    #[test]
    fn short_cues_are_not_merged_past_the_subtitle_limits() {
        let long = "word ".repeat(16);
        let vtt = segments_to_vtt(&[seg(0, 0.0, 1.2, long.trim()), seg(1, 1.5, 3.5, long.trim())]);
        assert_eq!(vtt.matches(" --> ").count(), 2, "{vtt}");
        // Short ones that fit are still merged.
        let vtt = segments_to_vtt(&[seg(0, 0.0, 1.0, "Hello"), seg(1, 1.2, 2.5, "there.")]);
        assert_eq!(vtt.matches(" --> ").count(), 1, "{vtt}");
    }

    #[test]
    fn header_and_basic_cue() {
        let vtt = segments_to_vtt(&[seg(0, 0.0, 2.0, "Hello world.")]);
        assert!(vtt.starts_with("WEBVTT\n"));
        assert!(vtt.contains("00:00:00.000 --> 00:00:02.000"));
        assert!(vtt.contains("Hello world."));
    }

    #[test]
    fn short_cue_merges_into_neighbour() {
        // A 0.4s cue followed closely by another should merge into one cue.
        let vtt = segments_to_vtt(&[
            seg(0, 0.0, 0.4, "Wait"),
            seg(1, 0.5, 2.5, "what did you say?"),
        ]);
        // One cue index ("1"), spanning 0.0 -> 2.5, text joined.
        assert!(vtt.contains("00:00:00.000 --> 00:00:02.500"));
        assert!(vtt.contains("Wait what did you say?"));
        // There must not be a second cue.
        assert!(!vtt.contains("\n2\n"));
    }

    #[test]
    fn long_line_wraps_to_two_balanced_lines() {
        let long = "This caption line is long enough that it no longer fits on one line";
        let wrapped = break_lines(long);
        let lines: Vec<&str> = wrapped.split('\n').collect();
        assert_eq!(lines.len(), 2, "must be exactly two lines");
        assert!(lines[0].chars().count() <= MAX_LINE_CHARS);
        assert!(lines[1].chars().count() <= MAX_LINE_CHARS);
    }

    #[test]
    fn timestamp_formats_hours() {
        assert_eq!(format_timestamp(3661.5), "01:01:01.500");
    }
}
