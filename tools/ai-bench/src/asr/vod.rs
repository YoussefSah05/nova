//! VOD caption path: the windowed recognition Nova runs for films and
//! episodes (`apps/desktop/src-tauri/src/caption_session.rs`), replayed on
//! long programmes so its quality and its cues can be scored.
//!
//! Mirrors the app's loop: a 27 s window plus a 3 s lead-in, whisper
//! segments of at most 60 characters, an end-based overlap stitch, and a
//! 1.5 s trailing guard whose segments the next window re-reads. Cues then
//! get the app's display rules (optional re-segmentation, reading pad).
//!
//! What differs from the app: this engine has no DTW or CTC aligner, so word
//! times are whisper's token times. Timing-dependent figures (durations,
//! reading speed) are therefore rougher than in the app; text, line and
//! boundary figures are not affected.

use std::path::PathBuf;
use std::time::Instant;

use anyhow::Result;
use nova_align::cues::{break_lines, MAX_LINE_CHARS};
use nova_core::{TranscriptSegment, TranscriptWord};
use serde::Serialize;

use super::local_agreement::{truncate_repetition, Word};
use super::{BufferDecoder, SAMPLE_RATE};

const WINDOW_SEC: f64 = 27.0;
const OVERLAP_SEC: f64 = 3.0;
const MAX_LEN_CHARS: usize = 60;
const TRAILING_GUARD_SEC: f64 = 1.5;
const MIN_ADVANCE_SEC: f64 = 5.0;
const PROMPT_TAIL_WORDS: usize = 12;
const EPS: f64 = 1e-3;
/// Silence-aligned cut: look this far back from the full window for a pause.
const CUT_SEARCH_SEC: f64 = 6.0;
const MIN_CUT_SILENCE_SEC: f64 = 0.2;
/// Display limits scored (Netflix Timed Text Style Guide).
const MAX_CPS: f64 = 17.0;
const MIN_CUE_SEC: f64 = 5.0 / 6.0;
const MAX_CUE_SEC: f64 = 7.0;
/// The previous VTT wrap: two balanced lines of up to 70 characters.
const LEGACY_LINE_CHARS: usize = 70;

#[derive(Debug, Clone, Serialize)]
pub struct VodConfig {
    /// Silero VAD model, for the options below that need it.
    pub vad: Option<PathBuf>,
    /// Cut windows inside a pause instead of at a fixed length.
    pub silence_cut: bool,
    /// Advance coverage past the last decoded segment only when the VAD
    /// hears no speech after it. Whisper sometimes stops decoding early in
    /// a window (typically after a long pause); without this, the window's
    /// undecoded speech is marked covered and never read.
    pub speech_advance: bool,
    /// Drop a hallucinated phrase loop at the end of a window.
    pub repetition_filter: bool,
    /// Re-cut cues to subtitle rules and wrap lines at natural boundaries.
    pub resegment: bool,
}

#[derive(Debug, Default)]
pub struct VodResult {
    pub audio_sec: f64,
    pub compute_sec: f64,
    pub windows: usize,
    pub text: String,
    pub cues: Vec<TranscriptSegment>,
    /// Cues as shown: one string per line.
    pub lines: Vec<Vec<String>>,
}

/// Run the windowed caption path over `pcm`.
pub fn run_vod(
    decoder: &mut dyn BufferDecoder,
    pcm: &[f32],
    language: &str,
    cfg: &VodConfig,
) -> Result<VodResult> {
    let total = pcm.len() as f64 / SAMPLE_RATE as f64;
    let vad = match &cfg.vad {
        Some(path) => Some(
            nova_align::Vad::load(path)
                .and_then(|v| v.probabilities(pcm))
                .map_err(|e| anyhow::anyhow!("VAD: {e}"))?,
        ),
        None => None,
    };
    let mut result = VodResult {
        audio_sec: total,
        ..Default::default()
    };
    let mut gap_start = 0.0f64;
    let mut prompt = String::new();
    while gap_start < total - EPS {
        let audio_start = (gap_start - OVERLAP_SEC).max(0.0);
        let mut window_end = (gap_start + WINDOW_SEC).min(total);
        if let (Some(probs), true, false) = (&vad, cfg.silence_cut, window_end >= total - EPS) {
            window_end = silence_cut(probs, gap_start + WINDOW_SEC - CUT_SEARCH_SEC, window_end)
                .unwrap_or(window_end);
        }
        let from = (audio_start * SAMPLE_RATE as f64) as usize;
        let to = ((window_end * SAMPLE_RATE as f64) as usize).min(pcm.len());
        let began = Instant::now();
        let decode = decoder.decode(&pcm[from..to], audio_start, &prompt, Some(language))?;
        result.compute_sec += began.elapsed().as_secs_f64();
        result.windows += 1;

        let mut words = decode.words;
        if cfg.repetition_filter {
            truncate_repetition(&mut words);
        }
        // End-based stitch: words the previous window already showed go.
        words.retain(|w| w.end > gap_start + EPS);
        let segments = whisper_segments(&words);
        let reached_eof = window_end >= total - EPS;
        let (keep, mut advance) = split_complete(&segments, gap_start, window_end, reached_eof);
        if std::env::var_os("NOVA_BENCH_TRACE").is_some() {
            eprintln!(
                "vod win gap={gap_start:.2} audio=[{audio_start:.2},{window_end:.2}] words={} keep_end={:.2} advance={advance:.2}",
                words.len(),
                keep.last().map_or(0.0, |s| s.end_sec),
            );
        }
        if let (Some(probs), true, false) = (&vad, cfg.speech_advance, reached_eof) {
            advance = speech_aware_advance(probs, &keep, gap_start, advance);
        }
        if !keep.is_empty() {
            let tail: Vec<&str> = keep
                .iter()
                .flat_map(|s| s.text.split_whitespace())
                .collect();
            prompt = tail[tail.len().saturating_sub(PROMPT_TAIL_WORDS)..].join(" ");
            let mut keep = if cfg.resegment {
                nova_align::cues::resegment(keep)
            } else {
                keep
            };
            nova_align::pad_for_reading(&mut keep);
            result.cues.extend(keep);
        }
        gap_start = advance.max(gap_start + EPS);
    }
    result.text = result
        .cues
        .iter()
        .map(|c| c.text.trim())
        .collect::<Vec<_>>()
        .join(" ");
    result.lines = result
        .cues
        .iter()
        .map(|c| {
            let shown = if cfg.resegment {
                break_lines(&c.text)
            } else {
                legacy_wrap(&c.text)
            };
            shown.lines().map(str::to_string).collect()
        })
        .collect();
    Ok(result)
}

/// Where coverage may advance to: the app's rule
/// (`nova_align::coverage`) on VAD regions known up to `advance`.
fn speech_aware_advance(
    probs: &[f32],
    keep: &[TranscriptSegment],
    gap_start: f64,
    advance: f64,
) -> f64 {
    const FRAME_SEC: f64 = nova_align::vad::FRAME as f64 / SAMPLE_RATE as f64;
    let heard_to = keep.iter().fold(gap_start, |m, s| m.max(s.end_sec));
    let frames = ((advance / FRAME_SEC) as usize + 1).min(probs.len());
    let regions =
        nova_align::vad::speech_regions(&probs[..frames], &nova_align::VadParams::default());
    nova_align::coverage::speech_aware_advance(
        &regions,
        gap_start,
        heard_to,
        advance,
        MIN_ADVANCE_SEC,
    )
}

/// The latest instant in `[from, until]` inside a pause of at least
/// [`MIN_CUT_SILENCE_SEC`]: the middle of the last such pause.
fn silence_cut(probs: &[f32], from: f64, until: f64) -> Option<f64> {
    const FRAME_SEC: f64 = nova_align::vad::FRAME as f64 / SAMPLE_RATE as f64;
    let regions = nova_align::vad::speech_regions(probs, &nova_align::VadParams::default());
    let mut best = None;
    let mut prev_end = 0.0f64;
    for &(s, e) in regions.iter().chain(std::iter::once(&(
        probs.len() as f64 * FRAME_SEC,
        probs.len() as f64 * FRAME_SEC,
    ))) {
        if s - prev_end >= MIN_CUT_SILENCE_SEC {
            let mid = ((prev_end + s) / 2.0).clamp(prev_end, s);
            let at = mid.min(until);
            if at >= from && at > prev_end - EPS {
                best = Some(at);
            }
        }
        prev_end = e;
        if prev_end > until {
            break;
        }
    }
    best
}

/// Group words as whisper does with `--max-len 60 --split-on-word`: a new
/// segment once the next word would pass the limit, and after a sentence end.
fn whisper_segments(words: &[Word]) -> Vec<TranscriptSegment> {
    let mut out: Vec<TranscriptSegment> = Vec::new();
    let mut current: Vec<TranscriptWord> = Vec::new();
    let flush = |current: &mut Vec<TranscriptWord>, out: &mut Vec<TranscriptSegment>| {
        if current.is_empty() {
            return;
        }
        let text = current
            .iter()
            .map(|w| w.word.as_str())
            .collect::<Vec<_>>()
            .join(" ");
        out.push(TranscriptSegment {
            seq: out.len() as i64,
            start_sec: current[0].start_sec,
            end_sec: current[current.len() - 1].end_sec,
            text,
            words: Some(std::mem::take(current)),
        });
    };
    for w in words {
        let len: usize = current.iter().map(|w| w.word.chars().count() + 1).sum();
        if !current.is_empty() && len + w.text.chars().count() > MAX_LEN_CHARS {
            flush(&mut current, &mut out);
        }
        current.push(TranscriptWord {
            start_sec: w.start,
            end_sec: w.end,
            word: w.text.clone(),
        });
        if w.text.ends_with(['.', '?', '!', '؟']) {
            flush(&mut current, &mut out);
        }
    }
    flush(&mut current, &mut out);
    out
}

/// The app's `split_complete`: drop segments inside the trailing guard (the
/// next window re-reads them) and decide how far coverage advances.
fn split_complete(
    segments: &[TranscriptSegment],
    gap_start: f64,
    window_end: f64,
    reached_eof: bool,
) -> (Vec<TranscriptSegment>, f64) {
    if segments.is_empty() {
        return (Vec::new(), window_end);
    }
    if reached_eof {
        return (segments.to_vec(), window_end);
    }
    let cut = window_end - TRAILING_GUARD_SEC;
    let complete: Vec<TranscriptSegment> = segments
        .iter()
        .filter(|s| s.end_sec <= cut)
        .cloned()
        .collect();
    if complete.len() == segments.len() {
        (complete, window_end)
    } else if let Some(last) = complete.last() {
        let advance = last.end_sec.max(gap_start + EPS);
        (complete, advance)
    } else {
        let max_end = segments.iter().fold(0.0f64, |m, s| m.max(s.end_sec));
        (segments.to_vec(), max_end.max(gap_start + MIN_ADVANCE_SEC))
    }
}

/// The previous VTT wrap (before broadcast rules), for the baseline.
fn legacy_wrap(text: &str) -> String {
    let text = text.trim();
    if text.chars().count() <= LEGACY_LINE_CHARS {
        return text.to_string();
    }
    let words: Vec<&str> = text.split_whitespace().collect();
    let target = text.chars().count() / 2;
    let (mut best, mut best_dist, mut running) = (1usize, usize::MAX, 0usize);
    for (i, w) in words.iter().enumerate() {
        running += w.chars().count() + usize::from(i > 0);
        if i + 1 < words.len() && running.abs_diff(target) < best_dist {
            best_dist = running.abs_diff(target);
            best = i + 1;
        }
    }
    format!("{}\n{}", words[..best].join(" "), words[best..].join(" "))
}

/// Subtitle-rule figures for a set of shown cues, as shares of all cues or
/// lines, plus cues with no reference speech under them.
#[derive(Debug, Default, Serialize, Clone)]
pub struct CueStats {
    pub cues: usize,
    pub lines: usize,
    pub lines_over_42: f64,
    pub cues_over_2_lines: f64,
    pub cues_over_17_cps: f64,
    pub cues_too_short: f64,
    pub cues_too_long: f64,
    /// Line or cue ends right after an article/determiner.
    pub breaks_after_article: f64,
    /// Cue ends at a sentence end or clause mark.
    pub cue_ends_at_punctuation: f64,
    /// Cues that overlap no reference speech span.
    pub phantom_cues: usize,
    pub phantom_per_hour: f64,
}

const ARTICLES: &[&str] = &[
    "a", "an", "the", "my", "your", "his", "her", "our", "their", "le", "la", "les", "un", "une",
    "des", "du", "au", "aux", "mon", "ma", "mes", "ce", "cette", "ces", "son", "sa", "ses",
];

fn bare(w: &str) -> String {
    w.trim_matches(|c: char| !c.is_alphanumeric())
        .to_lowercase()
}

/// Score `cues` (with their shown `lines`) against reference speech spans.
pub fn cue_stats(
    cues: &[TranscriptSegment],
    lines: &[Vec<String>],
    speech: &[(f64, f64)],
    audio_sec: f64,
) -> CueStats {
    let n = cues.len().max(1) as f64;
    let all_lines: Vec<&String> = lines.iter().flatten().collect();
    let nl = all_lines.len().max(1) as f64;
    let share = |count: usize, of: f64| count as f64 / of;
    let ends_on_article = |s: &str| {
        s.split_whitespace()
            .last()
            .is_some_and(|w| ARTICLES.contains(&bare(w).as_str()))
    };
    let phantom = cues
        .iter()
        .filter(|c| {
            !speech
                .iter()
                .any(|&(s, e)| c.start_sec < e && c.end_sec > s)
        })
        .count();
    let breaks = lines
        .iter()
        .flat_map(|ls| ls.iter())
        .filter(|l| ends_on_article(l))
        .count();
    CueStats {
        cues: cues.len(),
        lines: all_lines.len(),
        lines_over_42: share(
            all_lines
                .iter()
                .filter(|l| l.chars().count() > MAX_LINE_CHARS)
                .count(),
            nl,
        ),
        cues_over_2_lines: share(lines.iter().filter(|l| l.len() > 2).count(), n),
        cues_over_17_cps: share(
            cues.iter()
                .filter(|c| {
                    c.text.chars().count() as f64 / (c.end_sec - c.start_sec).max(0.01) > MAX_CPS
                })
                .count(),
            n,
        ),
        cues_too_short: share(
            cues.iter()
                .filter(|c| c.end_sec - c.start_sec < MIN_CUE_SEC - EPS)
                .count(),
            n,
        ),
        cues_too_long: share(
            cues.iter()
                .filter(|c| c.end_sec - c.start_sec > MAX_CUE_SEC + EPS)
                .count(),
            n,
        ),
        breaks_after_article: share(breaks, nl),
        cue_ends_at_punctuation: share(
            cues.iter()
                .filter(|c| {
                    c.text
                        .trim_end()
                        .ends_with(['.', '?', '!', '…', '؟', ',', ';', ':', '،'])
                })
                .count(),
            n,
        ),
        phantom_cues: phantom,
        phantom_per_hour: phantom as f64 / (audio_sec / 3600.0).max(1e-9),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn w(text: &str, start: f64) -> Word {
        Word {
            text: text.into(),
            start,
            end: start + 0.3,
        }
    }

    #[test]
    fn segments_split_at_sentence_ends_and_the_length_cap() {
        let words = vec![w("Hi.", 0.0), w("How", 0.5), w("are", 0.8), w("you?", 1.1)];
        let segs = whisper_segments(&words);
        assert_eq!(segs.len(), 2);
        assert_eq!(segs[1].text, "How are you?");
        let long: Vec<Word> = (0..30).map(|i| w("word", i as f64 * 0.3)).collect();
        assert!(whisper_segments(&long)
            .iter()
            .all(|s| s.text.chars().count() <= MAX_LEN_CHARS));
    }

    #[test]
    fn the_cut_lands_in_the_last_pause_of_the_search_range() {
        // 32 ms frames: speech, a 0.64 s pause at ~20 s, speech to the end.
        let frame = nova_align::vad::FRAME as f64 / SAMPLE_RATE as f64;
        let n = (27.0 / frame) as usize;
        let mut probs = vec![0.9f32; n];
        let (p0, p1) = ((20.0 / frame) as usize, (20.64 / frame) as usize);
        probs[p0..p1].iter_mut().for_each(|p| *p = 0.0);
        let at = silence_cut(&probs, 18.0, 27.0).unwrap();
        assert!((20.0..20.7).contains(&at), "{at}");
        assert!(
            silence_cut(&probs, 21.0, 27.0).is_none(),
            "no pause after 21 s"
        );
    }

    #[test]
    fn coverage_stops_where_whisper_stopped_but_speech_went_on() {
        let frame = nova_align::vad::FRAME as f64 / SAMPLE_RATE as f64;
        let mut probs = vec![0.0f32; (27.0 / frame) as usize];
        for (from, to) in [(0.0, 5.0), (10.0, 15.0)] {
            probs[(from / frame) as usize..(to / frame) as usize]
                .iter_mut()
                .for_each(|p| *p = 0.9);
        }
        let seg = |end: f64| TranscriptSegment {
            seq: 0,
            start_sec: 0.0,
            end_sec: end,
            text: "x".into(),
            words: None,
        };
        // Whisper decoded only the first utterance: resume before the second.
        let at = speech_aware_advance(&probs, &[seg(5.0)], 0.0, 27.0);
        assert!((9.5..10.0).contains(&at), "{at}");
        // Everything heard was decoded: advance to the window end.
        assert_eq!(speech_aware_advance(&probs, &[seg(15.0)], 0.0, 27.0), 27.0);
        // Nothing decoded over speech at the start: forced progress.
        assert_eq!(
            speech_aware_advance(&probs, &[], 0.0, 27.0),
            MIN_ADVANCE_SEC
        );
    }

    #[test]
    fn phantom_cues_are_those_over_no_speech() {
        let cue = |s: f64, e: f64| TranscriptSegment {
            seq: 0,
            start_sec: s,
            end_sec: e,
            text: "x".into(),
            words: None,
        };
        let cues = [cue(0.0, 1.0), cue(5.0, 6.0)];
        let lines = vec![vec!["x".to_string()], vec!["x".to_string()]];
        let stats = cue_stats(&cues, &lines, &[(0.5, 2.0)], 3600.0);
        assert_eq!(stats.phantom_cues, 1);
        assert_eq!(stats.phantom_per_hour, 1.0);
    }
}
