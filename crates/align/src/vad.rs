//! Speech activity detection with Silero VAD v5 on ONNX Runtime.
//!
//! Whisper writes text for whatever it hears, including music and silence
//! ("Thanks for watching!", "Sous-titrage ST' 501"), and its segment times
//! often start in the silence before a line. The VAD gives the caption
//! pipeline an independent answer to "is anyone speaking here?", used to drop
//! captions that cover no speech and to keep cues off silent stretches.
//!
//! The model is a small recurrent network that scores 32 ms frames; frames
//! are fed in order, with the model's recurrent state and the last 64
//! samples of context carried from one frame to the next.

use std::path::Path;

use ndarray::{arr0, Array2, Array3};
use ort::session::{builder::GraphOptimizationLevel, Session};
use ort::value::Value;

use crate::AlignError;

/// Samples per scored frame at 16 kHz.
pub const FRAME: usize = 512;
const CONTEXT: usize = 64;
const FRAME_SEC: f64 = FRAME as f64 / 16_000.0;

/// Thresholds of Silero's reference `get_speech_timestamps`.
#[derive(Debug, Clone, Copy)]
pub struct VadParams {
    /// A frame at or above this probability starts or continues speech.
    pub threshold: f32,
    /// Speech ends only once probability drops below this...
    pub neg_threshold: f32,
    /// ...for at least this long.
    pub min_silence_sec: f64,
    /// Shorter bursts are not speech.
    pub min_speech_sec: f64,
    /// Margin added on both sides of every region.
    pub pad_sec: f64,
}

impl Default for VadParams {
    fn default() -> Self {
        Self {
            threshold: 0.5,
            neg_threshold: 0.35,
            min_silence_sec: 0.1,
            min_speech_sec: 0.25,
            pad_sec: 0.03,
        }
    }
}

pub struct Vad {
    session: Session,
}

impl Vad {
    pub fn load(path: &Path) -> Result<Self, AlignError> {
        let load = |e: ort::Error| AlignError::Load(format!("{}: {e}", path.display()));
        let session = Session::builder()
            .map_err(load)?
            .with_optimization_level(GraphOptimizationLevel::Level3)
            .map_err(load)?
            .with_intra_threads(1)
            .map_err(load)?
            .commit_from_file(path)
            .map_err(load)?;
        Ok(Self { session })
    }

    /// Speech probability of each 32 ms frame of 16 kHz mono `pcm`.
    pub fn probabilities(&self, pcm: &[f32]) -> Result<Vec<f32>, AlignError> {
        let mut stream = VadStream::new();
        stream.push(self, pcm)?;
        stream.flush(self)?;
        Ok(stream.probs)
    }
}

/// Live speech detection: audio arrives in pieces of any size and each
/// complete 32 ms frame is scored once, with the model's recurrent state and
/// context carried across calls. Scoring a whole buffer in one call or in
/// pieces gives the same probabilities.
#[derive(Debug, Clone)]
pub struct VadStream {
    state: Array3<f32>,
    context: Vec<f32>,
    pending: Vec<f32>,
    /// Consecutive frames scored as non-speech.
    quiet: usize,
    /// Probability of every frame scored so far, from the stream start.
    pub probs: Vec<f32>,
}

/// Queries start this long before the span they ask about, so a region
/// already open there is found with its true hysteresis.
const QUERY_MARGIN_SEC: f64 = 2.0;
/// How far back [`VadStream::closed_utterance`] looks (twice the live
/// session's longest buffer).
const CLOSED_LOOKBACK_SEC: f64 = 30.0;

/// Non-speech frames (~1 s) after which the recurrent state is reset.
///
/// Scored continuously for minutes, Silero's state drifts and can collapse:
/// on a 5-minute programme it reported no speech at all after ~3.5 minutes
/// while a fresh state still heard 16–20 s per 27 s window. A reset during
/// a pause costs nothing on a healthy state, and a collapsed state reads as
/// silence, so it is restored within a second.
const RESET_AFTER_QUIET_FRAMES: usize = 31;

impl Default for VadStream {
    fn default() -> Self {
        Self::new()
    }
}

impl VadStream {
    pub fn new() -> Self {
        Self {
            state: Array3::<f32>::zeros((2, 1, 128)),
            context: vec![0f32; CONTEXT],
            pending: Vec::new(),
            quiet: 0,
            probs: Vec::new(),
        }
    }

    /// Seconds of audio scored so far.
    pub fn scored_sec(&self) -> f64 {
        self.probs.len() as f64 * FRAME_SEC
    }

    /// Score the complete frames of `pcm` (a partial frame waits for more).
    pub fn push(&mut self, vad: &Vad, pcm: &[f32]) -> Result<(), AlignError> {
        self.pending.extend_from_slice(pcm);
        let whole = self.pending.len() / FRAME * FRAME;
        let frames: Vec<f32> = self.pending.drain(..whole).collect();
        self.score(vad, &frames)
    }

    /// End of input: score the last partial frame, zero-padded.
    pub fn flush(&mut self, vad: &Vad) -> Result<(), AlignError> {
        let rest = std::mem::take(&mut self.pending);
        self.score(vad, &rest)
    }

    /// Seconds of speech heard in `[from, to)` (seconds since the stream
    /// start), among the frames scored so far.
    pub fn speech_within(&self, from: f64, to: f64) -> f64 {
        speech_within(
            &self.regions_since(from - QUERY_MARGIN_SEC, &VadParams::default()),
            from,
            to,
        )
    }

    /// The end of the latest utterance already followed by `silence_sec` of
    /// silence, if any: the moment it is safe to finalise that utterance.
    /// Only the last [`CLOSED_LOOKBACK_SEC`] are searched.
    pub fn closed_utterance(&self, silence_sec: f64) -> Option<f64> {
        let params = VadParams {
            min_silence_sec: silence_sec,
            ..Default::default()
        };
        let scored = self.scored_sec();
        self.regions_since(scored - CLOSED_LOOKBACK_SEC, &params)
            .into_iter()
            .rev()
            .find(|&(_, e)| scored - e >= silence_sec - 0.05)
            .map(|(_, e)| e)
    }

    /// Speech regions of the frames from `since` on, in stream seconds. A
    /// live stream runs for hours: queries look at a recent span only, so
    /// their cost does not grow with the session.
    fn regions_since(&self, since: f64, params: &VadParams) -> Vec<(f64, f64)> {
        let first = ((since.max(0.0) / FRAME_SEC) as usize).min(self.probs.len());
        let offset = first as f64 * FRAME_SEC;
        speech_regions(&self.probs[first..], params)
            .into_iter()
            .map(|(s, e)| (s + offset, e + offset))
            .collect()
    }

    fn score(&mut self, vad: &Vad, pcm: &[f32]) -> Result<(), AlignError> {
        let infer = |e: ort::Error| AlignError::Inference(e.to_string());
        let (state, context, probs, quiet) = (
            &mut self.state,
            &mut self.context,
            &mut self.probs,
            &mut self.quiet,
        );
        let session = &vad.session;
        for chunk in pcm.chunks(FRAME) {
            let mut input = Vec::with_capacity(CONTEXT + FRAME);
            input.extend_from_slice(context);
            input.extend_from_slice(chunk);
            input.resize(CONTEXT + FRAME, 0.0);
            context.copy_from_slice(&input[FRAME..]);
            let input = Array2::from_shape_vec((1, CONTEXT + FRAME), input)
                .map_err(|e| AlignError::Inference(e.to_string()))?;
            let outputs = session
                .run(vec![
                    ("input", Value::from_array(input).map_err(infer)?.into_dyn()),
                    (
                        "state",
                        Value::from_array(state.clone()).map_err(infer)?.into_dyn(),
                    ),
                    (
                        "sr",
                        Value::from_array(arr0(16_000i64))
                            .map_err(infer)?
                            .into_dyn(),
                    ),
                ])
                .map_err(infer)?;
            let p = outputs["output"]
                .try_extract_tensor::<f32>()
                .map_err(infer)?;
            let p = p.iter().next().copied().unwrap_or(0.0);
            probs.push(p);
            let next = outputs["stateN"]
                .try_extract_tensor::<f32>()
                .map_err(infer)?;
            *state = next
                .to_owned()
                .into_shape_with_order((2, 1, 128))
                .map_err(|e| AlignError::Inference(e.to_string()))?;
            *quiet = if p < VadParams::default().neg_threshold {
                *quiet + 1
            } else {
                0
            };
            if *quiet >= RESET_AFTER_QUIET_FRAMES {
                state.fill(0.0);
                context.fill(0.0);
                *quiet = 0;
            }
        }
        Ok(())
    }
}

/// Speech regions `[start, end)` in seconds from frame probabilities,
/// following Silero's reference hysteresis.
pub fn speech_regions(probs: &[f32], params: &VadParams) -> Vec<(f64, f64)> {
    let min_silence = (params.min_silence_sec / FRAME_SEC).ceil() as usize;
    let mut raw: Vec<(usize, usize)> = Vec::new();
    let mut start: Option<usize> = None;
    let mut silence_from: Option<usize> = None;
    for (i, &p) in probs.iter().enumerate() {
        if p >= params.threshold {
            silence_from = None;
            start.get_or_insert(i);
        } else if p < params.neg_threshold {
            if let Some(s) = start {
                let from = *silence_from.get_or_insert(i);
                if i + 1 - from >= min_silence {
                    raw.push((s, from));
                    start = None;
                    silence_from = None;
                }
            }
        }
    }
    if let Some(s) = start {
        raw.push((s, silence_from.unwrap_or(probs.len())));
    }
    let mut regions: Vec<(f64, f64)> = Vec::new();
    let total = probs.len() as f64 * FRAME_SEC;
    for (s, e) in raw {
        let (s, e) = (s as f64 * FRAME_SEC, e as f64 * FRAME_SEC);
        if e - s < params.min_speech_sec {
            continue;
        }
        let (s, e) = (
            (s - params.pad_sec).max(0.0),
            (e + params.pad_sec).min(total),
        );
        match regions.last_mut() {
            Some(last) if s <= last.1 => last.1 = last.1.max(e),
            _ => regions.push((s, e)),
        }
    }
    regions
}

/// Seconds of `[start, end)` covered by `regions` (sorted, disjoint).
pub fn speech_within(regions: &[(f64, f64)], start: f64, end: f64) -> f64 {
    regions
        .iter()
        .map(|&(s, e)| (e.min(end) - s.max(start)).max(0.0))
        .sum()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stream_queries_on_a_recent_span_match_the_whole_stream() {
        // Ten minutes of 1.6 s speech / 1.6 s silence.
        let mut stream = VadStream::new();
        stream.probs = (0..18_750)
            .map(|i| if (i / 50) % 2 == 0 { 0.9 } else { 0.1 })
            .collect();
        let all = speech_regions(&stream.probs, &VadParams::default());
        let (from, to) = (583.3, 598.3);
        let expected = speech_within(&all, from, to);
        assert!(expected > 5.0);
        assert!((stream.speech_within(from, to) - expected).abs() < 1e-9);
        let params = VadParams {
            min_silence_sec: 0.5,
            ..Default::default()
        };
        let scored = stream.scored_sec();
        let latest = speech_regions(&stream.probs, &params)
            .into_iter()
            .rev()
            .find(|&(_, e)| scored - e >= 0.45)
            .map(|(_, e)| e);
        let got = stream.closed_utterance(0.5).expect("an utterance closed");
        assert!((got - latest.expect("reference")).abs() < 1e-9, "{got}");
    }

    fn frames(pattern: &[(f32, usize)]) -> Vec<f32> {
        pattern
            .iter()
            .flat_map(|&(p, n)| std::iter::repeat_n(p, n))
            .collect()
    }

    #[test]
    fn regions_follow_hysteresis_and_minimums() {
        let params = VadParams {
            pad_sec: 0.0,
            ..Default::default()
        };
        // 10 frames silence, 20 speech, 2 dips (shorter than min silence),
        // 10 speech, 20 silence, 3 frames burst (too short), silence.
        let probs = frames(&[
            (0.1, 10),
            (0.9, 20),
            (0.2, 2),
            (0.9, 10),
            (0.1, 20),
            (0.9, 3),
            (0.1, 10),
        ]);
        let regions = speech_regions(&probs, &params);
        assert_eq!(regions.len(), 1, "{regions:?}");
        let (s, e) = regions[0];
        assert!((s - 10.0 * FRAME_SEC).abs() < 1e-9);
        assert!((e - 42.0 * FRAME_SEC).abs() < 1e-9);
    }

    #[test]
    fn values_between_thresholds_continue_speech() {
        let probs = frames(&[(0.9, 10), (0.4, 30), (0.9, 10), (0.0, 10)]);
        let regions = speech_regions(&probs, &VadParams::default());
        assert_eq!(regions.len(), 1);
    }

    #[test]
    fn speech_within_sums_overlap() {
        let regions = [(1.0, 2.0), (3.0, 5.0)];
        assert!((speech_within(&regions, 1.5, 4.0) - 1.5).abs() < 1e-9);
        assert_eq!(speech_within(&regions, 2.0, 3.0), 0.0);
    }
}
