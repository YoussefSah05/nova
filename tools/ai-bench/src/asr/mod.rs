//! Speech recognition benchmark: engines, the streaming policy and the
//! virtual-clock runner.
//!
//! Streaming is simulated on a virtual clock rather than waited out in real
//! time: a step can start only once its audio would have arrived and the
//! engine is free, and its measured compute time is added. Latencies are
//! therefore what a live viewer would see, at a fraction of the wall time.

pub mod apple;
pub mod local_agreement;
pub mod run;
pub mod vod;
pub mod whisper;

use std::path::Path;
use std::process::Command;
use std::time::Instant;

use anyhow::{bail, Context, Result};
use serde::Serialize;

use crate::metrics::{cer, wer, ErrorRate};
use crate::text::normalize;
use local_agreement::{LocalAgreement, Word};

pub const SAMPLE_RATE: usize = 16_000;

pub struct Decode {
    pub words: Vec<Word>,
    pub language: Option<String>,
}

/// An engine that decodes a whole audio buffer (whisper-style). Streaming
/// comes from the policy re-decoding a sliding buffer.
pub trait BufferDecoder {
    fn decode(
        &mut self,
        pcm: &[f32],
        offset_sec: f64,
        prompt: &str,
        language: Option<&str>,
    ) -> Result<Decode>;
}

/// A benchmark candidate: offline decoding of one clip, and live streaming of
/// a programme. Whisper-style engines get both from [`run_offline`] and
/// [`run_stream`]; natively streaming engines (Apple) implement them directly.
pub trait AsrCandidate {
    fn offline(&mut self, pcm: &[f32], language: Option<&str>) -> Result<OfflineResult>;
    fn stream(&mut self, pcm: &[f32], cfg: &StreamConfig) -> Result<StreamResult>;
    /// Whether `offline(.., None)` reports a detected language.
    fn detects_language(&self) -> bool {
        true
    }
}

impl<T: BufferDecoder> AsrCandidate for T {
    fn offline(&mut self, pcm: &[f32], language: Option<&str>) -> Result<OfflineResult> {
        run_offline(self, pcm, language)
    }
    fn stream(&mut self, pcm: &[f32], cfg: &StreamConfig) -> Result<StreamResult> {
        run_stream(self, pcm, cfg)
    }
}

/// Decode any audio file to 16 kHz mono f32 with ffmpeg.
pub fn load_audio(path: &Path) -> Result<Vec<f32>> {
    let out = Command::new("ffmpeg")
        .args(["-nostdin", "-v", "error", "-i"])
        .arg(path)
        .args(["-ac", "1", "-ar", "16000", "-f", "f32le", "pipe:1"])
        .output()
        .context("running ffmpeg")?;
    if !out.status.success() {
        bail!("ffmpeg could not decode {}", path.display());
    }
    Ok(out
        .stdout
        .chunks_exact(4)
        .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]]))
        .collect())
}

#[derive(Debug, Clone)]
pub struct StreamConfig {
    /// New audio between decodes.
    pub step_sec: f64,
    /// Longest buffer before it is trimmed at the committed point.
    pub max_buffer_sec: f64,
    pub prompt_words: usize,
    pub language: Option<String>,
    /// End-of-speech commit: a Silero VAD that, once an utterance is
    /// followed by `silence_sec` of silence, commits it without waiting for
    /// a second agreeing decode (whisper_streaming's VAD controller).
    pub endpoint: Option<Endpoint>,
    /// AlignAtt-style commit (Papi et al. 2023, SimulStreaming): commit a
    /// word in one pass once the model has aligned the following word at
    /// least this long before the end of the audio, i.e. the word was heard
    /// in full and is not being guessed at the buffer edge.
    pub align_guard_sec: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Endpoint {
    pub vad: std::path::PathBuf,
    pub silence_sec: f64,
}

/// Words may end a little after the VAD's region end (whisper timestamps).
const ENDPOINT_SLACK_SEC: f64 = 0.3;
/// The hypothesis must reach the utterance end this closely before it is
/// trusted to be complete; otherwise whisper has not decoded it all yet.
const ENDPOINT_REACH_SEC: f64 = 0.8;

/// A buffer with less speech than this is not worth a decode.
const MIN_DECODE_SPEECH_SEC: f64 = 0.15;
/// Silence kept at the head of the buffer once nothing is pending.
const SILENT_KEEP_SEC: f64 = 0.3;

/// Seconds of VAD speech in `[from, to)`.
fn speech_sec(probs: &[f32], from: f64, to: f64) -> f64 {
    const FRAME_SEC: f64 = nova_align::vad::FRAME as f64 / SAMPLE_RATE as f64;
    let frames = ((to / FRAME_SEC) as usize).min(probs.len());
    let regions =
        nova_align::vad::speech_regions(&probs[..frames], &nova_align::VadParams::default());
    nova_align::vad::speech_within(&regions, from, to)
}

/// The latest utterance in `[.., until)` that is already followed by
/// `silence_sec` of silence: its end in seconds.
fn closed_utterance(probs: &[f32], until: f64, silence_sec: f64) -> Option<f64> {
    const FRAME_SEC: f64 = nova_align::vad::FRAME as f64 / SAMPLE_RATE as f64;
    let frames = ((until / FRAME_SEC) as usize).min(probs.len());
    let params = nova_align::VadParams {
        min_silence_sec: silence_sec,
        ..Default::default()
    };
    let prefix_end = frames as f64 * FRAME_SEC;
    nova_align::vad::speech_regions(&probs[..frames], &params)
        .into_iter()
        .rev()
        .find(|&(_, e)| prefix_end - e >= silence_sec - 0.05)
        .map(|(_, e)| e)
}

/// A committed word with when it was first shown and when it was committed
/// (virtual or wall seconds since stream start). Its own start/end are the
/// engine's timestamps, used only to assign it to an utterance.
#[derive(Debug, Clone, Serialize)]
pub struct TimedWord {
    pub start: f64,
    pub end: f64,
    pub shown_at: f64,
    pub committed_at: f64,
}

#[derive(Debug, Default, Serialize)]
pub struct StreamResult {
    pub audio_sec: f64,
    pub compute_sec: f64,
    pub steps: usize,
    /// Virtual time when any text first appeared.
    pub first_text_at: Option<f64>,
    /// Per word: first shown (provisional or committed) minus its spoken end.
    pub shown_lag: Vec<f64>,
    /// Per word: committed minus its spoken end.
    pub committed_lag: Vec<f64>,
    /// Provisional words later replaced by different text.
    pub retracted_words: usize,
    pub committed_words: usize,
    /// Committed by the end-of-stream flush, excluded from the lag figures.
    pub flushed_words: usize,
    /// Committed early by the end-of-speech rule (also in `committed_words`).
    pub endpoint_commits: usize,
    /// Steps not decoded because the buffer held no speech.
    pub skipped_steps: usize,
    /// Committed words (flush excluded), for reference-timed latency.
    #[serde(skip)]
    pub timeline: Vec<TimedWord>,
    /// Whether a real-time engine kept pace with the audio (None: simulated).
    pub keeps_up: Option<bool>,
    #[serde(skip)]
    pub text: String,
}

struct Seen {
    key: String,
    start: f64,
    at: f64,
}

fn first_seen(seen: &mut Vec<Seen>, word: &Word, now: f64) -> f64 {
    let key = normalize(&word.text);
    if let Some(s) = seen
        .iter()
        .find(|s| s.key == key && (s.start - word.start).abs() < 0.6)
    {
        return s.at;
    }
    seen.push(Seen {
        key,
        start: word.start,
        at: now,
    });
    now
}

/// Stream `pcm` through `decoder` with LocalAgreement-2 on a virtual clock.
pub fn run_stream(
    decoder: &mut dyn BufferDecoder,
    pcm: &[f32],
    cfg: &StreamConfig,
) -> Result<StreamResult> {
    let total = pcm.len() as f64 / SAMPLE_RATE as f64;
    let mut la = LocalAgreement::default();
    let mut result = StreamResult {
        audio_sec: total,
        ..Default::default()
    };
    let (mut clock, mut buffer_start) = (0.0f64, 0.0f64);
    let mut next_audio = cfg.step_sec.min(total);
    let mut shown: Vec<Word> = Vec::new();
    let mut seen: Vec<Seen> = Vec::new();
    // Silero is causal (state carried frame to frame), so scoring the whole
    // programme up front gives the same frames a live run would see; only
    // the prefix up to each step's audio is consulted. Its cost (~1 ms per
    // second of audio) is negligible next to the decodes.
    let vad_probs = match &cfg.endpoint {
        Some(ep) => Some(
            nova_align::Vad::load(&ep.vad)
                .and_then(|v| v.probabilities(pcm))
                .map_err(|e| anyhow::anyhow!("VAD: {e}"))?,
        ),
        None => None,
    };
    let mut endpoint_at = f64::NEG_INFINITY;
    loop {
        // Start when this step's audio has arrived and the engine is free; a
        // late start decodes everything that arrived meanwhile.
        let start = clock.max(next_audio);
        let audio_end = start.min(total);
        // VAD gate: a buffer with no speech is not decoded (whisper writes
        // text for silence). Pending provisional words wait for speech.
        if let (Some(_), Some(probs)) = (&cfg.endpoint, vad_probs.as_deref()) {
            if speech_sec(probs, buffer_start, audio_end) < MIN_DECODE_SPEECH_SEC {
                if std::env::var_os("NOVA_BENCH_TRACE").is_some() {
                    eprintln!(
                        "skip at={audio_end:.2} buf={buffer_start:.2} speech={:.2} shown={}",
                        speech_sec(probs, buffer_start, audio_end),
                        shown.len()
                    );
                }
                if shown.is_empty() {
                    buffer_start = buffer_start.max(audio_end - SILENT_KEEP_SEC);
                }
                result.skipped_steps += 1;
                if audio_end >= total {
                    break;
                }
                clock = start;
                next_audio = (audio_end + cfg.step_sec).min(total);
                continue;
            }
        }
        let from = (buffer_start * SAMPLE_RATE as f64) as usize;
        let to = (audio_end * SAMPLE_RATE as f64) as usize;
        let began = Instant::now();
        let decode = decoder.decode(
            &pcm[from..to],
            buffer_start,
            &la.prompt(buffer_start, cfg.prompt_words),
            cfg.language.as_deref(),
        )?;
        let spent = began.elapsed().as_secs_f64();
        result.compute_sec += spent;
        result.steps += 1;
        clock = start + spent;

        let mut hypothesis = decode.words;
        local_agreement::truncate_repetition(&mut hypothesis);
        if std::env::var_os("NOVA_BENCH_TRACE").is_some() {
            eprintln!(
                "step at={audio_end:.2} buf={buffer_start:.2} committed_until={:.2} | {}",
                la.committed_until(),
                hypothesis
                    .iter()
                    .map(|w| format!("{}[{:.2}-{:.2}]", w.text, w.start, w.end))
                    .collect::<Vec<_>>()
                    .join(" ")
            );
        }
        let out = la.step_guarded(
            hypothesis,
            buffer_start,
            cfg.align_guard_sec.map(|g| audio_end - g),
        );
        let now_shown: Vec<Word> = out
            .committed
            .iter()
            .chain(&out.provisional)
            .cloned()
            .collect();
        let kept = shown
            .iter()
            .zip(&now_shown)
            .take_while(|(a, b)| normalize(&a.text) == normalize(&b.text))
            .count();
        result.retracted_words += shown.len().saturating_sub(kept);
        for w in &now_shown {
            first_seen(&mut seen, w, clock);
        }
        if result.first_text_at.is_none() && !now_shown.is_empty() {
            result.first_text_at = Some(clock);
        }
        for w in &out.committed {
            let first = first_seen(&mut seen, w, clock);
            result.shown_lag.push(first - w.end);
            result.committed_lag.push(clock - w.end);
            result.timeline.push(TimedWord {
                start: w.start,
                end: w.end,
                shown_at: first,
                committed_at: clock,
            });
        }
        shown = out.provisional;

        // End-of-speech commit: an utterance the VAD heard close is final
        // now, provided this hypothesis actually reached its end.
        if let (Some(ep), Some(probs)) = (&cfg.endpoint, vad_probs.as_deref()) {
            if let Some(end) = closed_utterance(probs, audio_end, ep.silence_sec) {
                let limit = end + ENDPOINT_SLACK_SEC;
                let reached = shown
                    .iter()
                    .take_while(|w| w.end <= limit)
                    .last()
                    .map_or(la.committed_until(), |w| w.end)
                    >= end - ENDPOINT_REACH_SEC;
                if end > endpoint_at && reached {
                    endpoint_at = end;
                    let done = la.commit_through(limit);
                    for w in &done {
                        let first = first_seen(&mut seen, w, clock);
                        result.shown_lag.push(first - w.end);
                        result.committed_lag.push(clock - w.end);
                        result.timeline.push(TimedWord {
                            start: w.start,
                            end: w.end,
                            shown_at: first,
                            committed_at: clock,
                        });
                    }
                    result.endpoint_commits += done.len();
                    shown.drain(..done.len());
                    // Nothing left of this utterance: drop its audio so the
                    // next decode starts on the new one (shorter, faster).
                    if std::env::var_os("NOVA_BENCH_TRACE").is_some() {
                        eprintln!(
                            "endpoint at={audio_end:.2} end={end:.2} committed={} left={} buf={buffer_start:.2} | {}",
                            done.len(),
                            shown.len(),
                            done.iter().map(|w| w.text.trim()).collect::<Vec<_>>().join(" ")
                        );
                    }
                    if shown.first().is_none_or(|w| w.start >= end) {
                        buffer_start = buffer_start.max(end.min(audio_end));
                    }
                }
            }
        }

        if audio_end >= total {
            break;
        }
        if audio_end - buffer_start > cfg.max_buffer_sec {
            // Prefer a committed sentence end; otherwise keep half a second
            // of committed audio, which the text alignment strips again.
            buffer_start = la
                .trim_point(buffer_start)
                .unwrap_or_else(|| (la.committed_until() - 0.5).max(buffer_start))
                .max(audio_end - 2.0 * cfg.max_buffer_sec);
        }
        next_audio = (audio_end + cfg.step_sec).min(total);
    }
    // Words committed only because the input ended are not steady-state
    // latency (a live channel never ends): counted, not timed.
    result.flushed_words = la.flush().len();
    result.committed_words = la.committed().len();
    result.text = la
        .committed()
        .iter()
        .map(|w| w.text.as_str())
        .collect::<Vec<_>>()
        .join(" ");
    Ok(result)
}

#[derive(Debug, Default, Serialize)]
pub struct OfflineResult {
    pub audio_sec: f64,
    pub compute_sec: f64,
    #[serde(skip)]
    pub text: String,
    pub language: Option<String>,
}

/// One decode of the whole clip: the quality ceiling and raw speed.
pub fn run_offline(
    decoder: &mut dyn BufferDecoder,
    pcm: &[f32],
    language: Option<&str>,
) -> Result<OfflineResult> {
    let began = Instant::now();
    let decode = decoder.decode(pcm, 0.0, "", language)?;
    Ok(OfflineResult {
        audio_sec: pcm.len() as f64 / SAMPLE_RATE as f64,
        compute_sec: began.elapsed().as_secs_f64(),
        text: decode
            .words
            .iter()
            .map(|w| w.text.as_str())
            .collect::<Vec<_>>()
            .join(" "),
        language: decode.language,
    })
}

/// Quality of a hypothesis against its reference.
pub fn score(reference: &str, hypothesis: &str) -> (ErrorRate, ErrorRate) {
    (wer(reference, hypothesis), cer(reference, hypothesis))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A fake engine that "hears" a fixed script: each word becomes
    /// decodable once its audio is in the buffer, and costs 0.1 s per call.
    struct Scripted {
        script: Vec<(&'static str, f64, f64)>,
    }

    impl BufferDecoder for Scripted {
        fn decode(&mut self, pcm: &[f32], offset: f64, _: &str, _: Option<&str>) -> Result<Decode> {
            std::thread::sleep(std::time::Duration::from_millis(100));
            let end = offset + pcm.len() as f64 / SAMPLE_RATE as f64;
            let words = self
                .script
                .iter()
                .filter(|(_, s, e)| *s >= offset - 0.01 && *e <= end)
                .map(|(t, s, e)| Word {
                    text: t.to_string(),
                    start: *s,
                    end: *e,
                })
                .collect();
            Ok(Decode {
                words,
                language: Some("en".into()),
            })
        }
    }

    #[test]
    fn streaming_commits_every_word_with_bounded_lag() {
        let script = vec![
            ("one", 0.2, 0.6),
            ("two", 1.2, 1.6),
            ("three", 2.2, 2.6),
            ("four", 3.2, 3.6),
        ];
        let pcm = vec![0.0f32; 4 * SAMPLE_RATE];
        let cfg = StreamConfig {
            step_sec: 1.0,
            max_buffer_sec: 15.0,
            prompt_words: 10,
            language: None,
            endpoint: None,
            align_guard_sec: None,
        };
        let r = run_stream(&mut Scripted { script }, &pcm, &cfg).unwrap();
        assert_eq!(r.text, "one two three four");
        assert_eq!(r.committed_words, 4);
        assert_eq!(r.retracted_words, 0);
        // Shown about one step after spoken; committed one step later.
        assert!(
            r.shown_lag.iter().all(|l| *l > 0.0 && *l < 1.6),
            "{:?}",
            r.shown_lag
        );
        assert!(r
            .committed_lag
            .iter()
            .zip(&r.shown_lag)
            .all(|(c, s)| c >= s));
        assert!(r.first_text_at.unwrap() < 1.2);
    }
}
