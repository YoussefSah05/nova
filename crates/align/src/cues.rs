//! Broadcast-style caption segmentation.
//!
//! Whisper cuts segments by character count (`max_len`), so a cue often ends
//! mid-phrase ("I told him that the" / "car was red") or is a two-word
//! fragment shown for a third of a second. Professional subtitles follow
//! published rules instead; the ones used here come from the Netflix Timed
//! Text Style Guide and the BBC subtitle guidelines:
//!
//! - at most two lines of [`MAX_LINE_CHARS`] characters, so a cue holds at
//!   most [`MAX_CUE_CHARS`];
//! - a cue lasts at most [`MAX_CUE_SEC`];
//! - a cue is not a flash: fragments shorter than [`MIN_CUE_SEC`] join a
//!   neighbour when the result still fits;
//! - cues and lines break at natural boundaries: after a sentence end, then
//!   after a clause mark, then before a conjunction or preposition, never
//!   right after an article.
//!
//! Text is kept on one line here. Stored segments are what translation and
//! search read, and a hard line break would make the translator handle each
//! half-sentence alone; [`break_lines`] wraps at display time instead.
//!
//! Pure and deterministic: no model, no I/O.

use nova_core::{TranscriptSegment, TranscriptWord};

/// Characters per subtitle line (Netflix: 42 for Latin and Arabic scripts).
pub const MAX_LINE_CHARS: usize = 42;
/// Two lines per cue.
pub const MAX_CUE_CHARS: usize = 2 * MAX_LINE_CHARS;
/// Longest a single cue stays on screen.
pub const MAX_CUE_SEC: f64 = 7.0;
/// Shortest cue (Netflix: 5/6 s); shorter fragments join a neighbour.
pub const MIN_CUE_SEC: f64 = 5.0 / 6.0;
/// Fragments are not joined across a pause this long (a new utterance).
const MAX_JOIN_GAP_SEC: f64 = 0.6;

/// Re-cut a run of consecutive segments into caption-sized cues.
///
/// Segments with word timings are merged and split on word boundaries;
/// segments without them are passed through (only line breaking applies).
pub fn resegment(segments: Vec<TranscriptSegment>) -> Vec<TranscriptSegment> {
    let mut out: Vec<TranscriptSegment> = Vec::with_capacity(segments.len());
    for seg in segments {
        let timed = seg.words.as_ref().is_some_and(|w| !w.is_empty());
        if !timed {
            out.push(seg);
            continue;
        }
        // Join a flash fragment (either side) when the pair still fits.
        if let Some(last) = out.last_mut() {
            if can_join(last, &seg) {
                join(last, seg);
                continue;
            }
        }
        out.push(seg);
    }
    out.into_iter().flat_map(split_long).collect()
}

fn chars(s: &str) -> usize {
    s.chars().count()
}

fn duration(s: &TranscriptSegment) -> f64 {
    s.end_sec - s.start_sec
}

/// Whether the segment ends a sentence, so whatever follows starts anew.
fn closes_sentence(text: &str) -> bool {
    text.trim_end()
        .trim_end_matches(['"', '\'', '»', '”', ')'])
        .ends_with(['.', '?', '!', '…', '؟'])
}

fn can_join(a: &TranscriptSegment, b: &TranscriptSegment) -> bool {
    if a.words.as_ref().is_none_or(|w| w.is_empty()) {
        return false;
    }
    let flash = duration(a) < MIN_CUE_SEC || duration(b) < MIN_CUE_SEC;
    // A fragment that is not a full sentence also joins its continuation.
    let dangling = !closes_sentence(&a.text) && chars(&a.text) < MAX_LINE_CHARS / 2;
    (flash || dangling)
        && b.start_sec - a.end_sec <= MAX_JOIN_GAP_SEC
        && chars(&a.text) + 1 + chars(&b.text) <= MAX_CUE_CHARS
        && b.end_sec - a.start_sec <= MAX_CUE_SEC
}

fn join(a: &mut TranscriptSegment, b: TranscriptSegment) {
    a.end_sec = a.end_sec.max(b.end_sec);
    a.text = format!("{} {}", a.text.trim(), b.text.trim());
    if let (Some(w), Some(more)) = (&mut a.words, b.words) {
        w.extend(more);
    }
}

/// Split a cue that is too long to read or to stay up, recursively, at the
/// best boundary near its middle.
fn split_long(seg: TranscriptSegment) -> Vec<TranscriptSegment> {
    let too_long = chars(&seg.text) > MAX_CUE_CHARS || duration(&seg) > MAX_CUE_SEC;
    let words = match &seg.words {
        Some(w) if too_long && w.len() >= 2 => w.clone(),
        _ => return vec![seg],
    };
    let texts: Vec<&str> = words.iter().map(|w| w.word.trim()).collect();
    let gaps: Vec<f64> = words
        .windows(2)
        .map(|p| (p[1].start_sec - p[0].end_sec).max(0.0))
        .collect();
    let at = best_break(&texts, Some(&gaps));
    let (left, right) = words.split_at(at);
    let mut out = split_long(from_words(seg.seq, left));
    out.extend(split_long(from_words(seg.seq, right)));
    out
}

fn from_words(seq: i64, words: &[TranscriptWord]) -> TranscriptSegment {
    TranscriptSegment {
        seq,
        start_sec: words.first().map_or(0.0, |w| w.start_sec),
        end_sec: words.last().map_or(0.0, |w| w.end_sec),
        text: words
            .iter()
            .map(|w| w.word.trim())
            .collect::<Vec<_>>()
            .join(" "),
        words: Some(words.to_vec()),
    }
}

/// Words that should not end a line or cue: articles and determiners.
const NO_BREAK_AFTER: &[&str] = &[
    "a", "an", "the", "my", "your", "his", "her", "our", "their", "this", "that's", "le", "la",
    "les", "l'", "un", "une", "des", "du", "au", "aux", "mon", "ma", "mes", "ton", "ta", "ce",
    "cette", "ces", "son", "sa", "ses",
];

/// Words a line or cue may start with: conjunctions and prepositions.
const BREAK_BEFORE: &[&str] = &[
    "and", "but", "or", "so", "because", "if", "when", "while", "which", "who", "that", "to", "of",
    "in", "on", "at", "for", "with", "from", "et", "mais", "ou", "donc", "parce", "quand", "si",
    "qui", "que", "pour", "avec", "dans", "sur", "de", "و", "ثم", "لكن", "أو", "في", "على", "من",
    "إلى", "عن", "لأن", "إذا",
];

fn bare(word: &str) -> String {
    word.trim_matches(|c: char| !c.is_alphanumeric() && c != '\'')
        .to_lowercase()
}

/// How good a break after `texts[i]` (before `texts[i + 1]`) is.
fn boundary_score(texts: &[&str], i: usize, gap: Option<f64>) -> f64 {
    let here = texts[i];
    let next = bare(texts[i + 1]);
    if NO_BREAK_AFTER.contains(&bare(here).as_str()) {
        return -10.0;
    }
    let mut score = if closes_sentence(here) {
        6.0
    } else if here.ends_with([',', ';', ':', '،', '؛']) || matches!(here, "-" | "–" | "—") {
        4.0
    } else if BREAK_BEFORE.contains(&next.as_str()) {
        2.0
    } else {
        0.0
    };
    if let Some(g) = gap {
        // A pause is where the speaker phrases; 0.3 s counts like a comma.
        score += (g / 0.3).min(1.0) * 3.0;
    }
    score
}

/// Index of the first word after the best break: a natural boundary,
/// weighed against how unevenly it splits the text.
fn best_break(texts: &[&str], gaps: Option<&[f64]>) -> usize {
    let total: usize = texts.iter().map(|t| chars(t)).sum::<usize>() + texts.len() - 1;
    let mut best = (f64::NEG_INFINITY, texts.len() / 2);
    let mut left = 0usize;
    for i in 0..texts.len() - 1 {
        left += chars(texts[i]) + usize::from(i > 0);
        let right = total - left - 1;
        let score = boundary_score(texts, i, gaps.map(|g| g[i]));
        // Each character of imbalance costs a little; a boundary is worth
        // moving roughly ten characters off-centre for.
        let imbalance = left.abs_diff(right) as f64 / 10.0;
        let value = score - imbalance;
        if value > best.0 {
            best = (value, i + 1);
        }
    }
    best.1
}

/// Wrap caption text to at most two lines of [`MAX_LINE_CHARS`] for display.
///
/// Text that fits stays on one line. Otherwise the break goes at the best
/// natural boundary; when both halves fit either way, the bottom line is
/// preferred longer (the "pyramid" shape that keeps eyes low). Text longer
/// than two lines is still broken once: it is never cut.
pub fn break_lines(text: &str) -> String {
    let text = text.trim();
    if chars(text) <= MAX_LINE_CHARS || text.contains('\n') {
        return text.to_string();
    }
    let words: Vec<&str> = text.split_whitespace().collect();
    if words.len() < 2 {
        return text.to_string();
    }
    let mut at = best_break(&words, None);
    let line_len = |ws: &[&str]| ws.iter().map(|w| chars(w)).sum::<usize>() + ws.len() - 1;
    // Keep both lines within the limit when a break allows it.
    while at > 1 && line_len(&words[..at]) > MAX_LINE_CHARS {
        at -= 1;
    }
    while at < words.len() - 1 && line_len(&words[at..]) > MAX_LINE_CHARS {
        at += 1;
    }
    format!("{}\n{}", words[..at].join(" "), words[at..].join(" "))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Words at 0.3 s each with no gaps, except a pause before `pause_at`.
    fn seg(start: f64, text: &str, pause_at: Option<usize>) -> TranscriptSegment {
        let mut t = start;
        let words: Vec<TranscriptWord> = text
            .split_whitespace()
            .enumerate()
            .map(|(i, w)| {
                if Some(i) == pause_at {
                    t += 0.5;
                }
                let word = TranscriptWord {
                    start_sec: t,
                    end_sec: t + 0.3,
                    word: w.to_string(),
                };
                t += 0.3;
                word
            })
            .collect();
        from_words(0, &words)
    }

    #[test]
    fn a_flash_fragment_joins_its_continuation() {
        let out = resegment(vec![
            seg(0.0, "Wait,", None),
            seg(0.4, "what did you say?", None),
        ]);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].text, "Wait, what did you say?");
        assert_eq!(out[0].words.as_ref().unwrap().len(), 5);
    }

    #[test]
    fn separate_utterances_are_not_joined() {
        // Each half is a full, readable sentence: no reason to join.
        let out = resegment(vec![
            seg(0.0, "I know what you did last summer.", None),
            seg(3.0, "And I will tell everyone.", None),
        ]);
        assert_eq!(out.len(), 2);
    }

    #[test]
    fn a_long_cue_splits_at_the_sentence_end_not_mid_phrase() {
        let text = "We should leave before the storm gets here. \
                    The roads to the north close every winter when it snows";
        let out = resegment(vec![seg(0.0, text, None)]);
        assert!(out.len() >= 2, "{out:?}");
        assert_eq!(out[0].text, "We should leave before the storm gets here.");
        for cue in &out {
            assert!(chars(&cue.text) <= MAX_CUE_CHARS, "{}", cue.text);
            assert!(duration(cue) <= MAX_CUE_SEC);
        }
    }

    #[test]
    fn a_long_cue_prefers_the_speakers_pause() {
        let text = "they found the old house at the end of the road \
                    nobody had lived there for at least twenty years or more";
        // The speaker pauses before "nobody" (word 11).
        let out = resegment(vec![seg(0.0, text, Some(11))]);
        assert!(out[1].text.starts_with("nobody"), "{out:?}");
    }

    #[test]
    fn a_cue_never_ends_on_an_article() {
        let words = ["I", "saw", "the", "dog", "and", "the", "cat", "today"];
        let at = best_break(&words, None);
        assert_ne!(bare(words[at - 1]), "the");
        assert_eq!(words[at], "and", "breaks before the conjunction");
    }

    #[test]
    fn short_text_stays_on_one_line() {
        assert_eq!(break_lines("  Hello there.  "), "Hello there.");
    }

    #[test]
    fn long_text_breaks_into_two_lines_within_the_limit_at_a_clause() {
        let wrapped =
            break_lines("If you want to come with us tonight, you need to be ready by eight");
        let lines: Vec<&str> = wrapped.lines().collect();
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0], "If you want to come with us tonight,");
        assert!(lines.iter().all(|l| chars(l) <= MAX_LINE_CHARS));
    }

    #[test]
    fn arabic_breaks_before_a_conjunction() {
        let wrapped =
            break_lines("ذهبت إلى السوق صباح اليوم مع أخي الصغير و اشترينا الكثير من الفاكهة");
        let lines: Vec<&str> = wrapped.lines().collect();
        assert_eq!(lines.len(), 2);
        assert!(
            lines.iter().all(|l| chars(l) <= MAX_LINE_CHARS),
            "{wrapped}"
        );
    }

    #[test]
    fn segments_without_word_timings_pass_through() {
        let plain = TranscriptSegment {
            seq: 3,
            start_sec: 0.0,
            end_sec: 9.0,
            text: "x ".repeat(60),
            words: None,
        };
        assert_eq!(resegment(vec![plain.clone()]), vec![plain]);
    }

    #[test]
    fn a_spaced_dash_is_a_clause_break() {
        let text = break_lines("The plan was simple - we leave before dawn and never look back");
        assert_eq!(text.lines().next(), Some("The plan was simple -"), "{text}");
    }
}
