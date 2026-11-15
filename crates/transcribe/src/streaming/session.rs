//! A live transcription session: audio from a [`PcmQueue`], decoded on a
//! sliding buffer at a fixed step, committed by LocalAgreement-2.
//!
//! The settings are the AI22 v1 defaults (`docs/evaluations/ai22-2026-10-07.md`):
//! 1 s step, 15 s buffer, 24 prompt words. A 0.5 s step did not keep up.

use std::sync::Arc;

use nova_core::intelligence::{
    AsrSegment, AsrSession, AsrSessionConfig, AsrUpdate, EngineError, PcmQueue, ASR_SAMPLE_RATE,
};

use super::client::BufferDecoder;
use super::policy::{truncate_repetition, LocalAgreement, Word};
use super::protocol::{DecodeRequest, MAX_REQUEST_SAMPLES};

const SAMPLE_RATE: f64 = ASR_SAMPLE_RATE as f64;
/// Longest buffer before it is trimmed at a committed point.
const MAX_BUFFER_SEC: f64 = 15.0;
const PROMPT_WORDS: usize = 24;
/// Detected language is trusted (and then kept) only from a buffer this
/// long: on a second of audio whisper's detection flips between decodes.
const LANGUAGE_LOCK_SEC: f64 = 3.0;
/// ...and only from a decode with real speech: on music or silence whisper
/// still names a language, usually a wrong one.
const LANGUAGE_LOCK_WORDS: usize = 3;
/// End-of-speech commit: an utterance followed by this much silence is
/// final at once, instead of after a second agreeing decode.
const ENDPOINT_SILENCE_SEC: f64 = 0.5;
/// Words may end a little after the VAD's region end (whisper timestamps).
const ENDPOINT_SLACK_SEC: f64 = 0.3;
/// The hypothesis must reach the utterance end this closely before it is
/// trusted to be complete; otherwise whisper has not decoded it all yet.
const ENDPOINT_REACH_SEC: f64 = 0.8;
/// VAD gate: a buffer with less speech than this is not decoded. Whisper
/// writes text for silence, and once an utterance is committed early the
/// buffer often holds nothing else.
const MIN_DECODE_SPEECH_SEC: f64 = 0.15;
/// Silence kept at the head of a silent buffer when nothing is pending.
const SILENT_KEEP_SEC: f64 = 0.3;

/// End-of-speech detection fed the same audio as the session. Times are
/// seconds since the detector's first sample.
pub trait SpeechEnd: Send {
    fn push(&mut self, pcm: &[f32]);
    /// End of the latest utterance already followed by `silence_sec` of
    /// silence.
    fn closed_utterance(&self, silence_sec: f64) -> Option<f64>;
    /// Seconds of speech heard in `[from, to)`, or `None` if unknown (the
    /// buffer is then decoded as usual).
    fn speech_sec(&self, from: f64, to: f64) -> Option<f64>;
    /// Start over (seek, channel change, a gap in the audio).
    fn reset(&mut self);
}

/// [`SpeechEnd`] on Silero VAD, scored as audio arrives.
pub struct VadEndpoint {
    vad: Arc<nova_align::Vad>,
    stream: nova_align::VadStream,
    failed: bool,
}

impl VadEndpoint {
    pub fn new(vad: Arc<nova_align::Vad>) -> Self {
        Self {
            vad,
            stream: nova_align::VadStream::new(),
            failed: false,
        }
    }
}

impl SpeechEnd for VadEndpoint {
    fn push(&mut self, pcm: &[f32]) {
        // A VAD failure only turns the early commit off: agreement still
        // commits every word.
        if !self.failed {
            if let Err(e) = self.stream.push(&self.vad, pcm) {
                tracing::warn!("end-of-speech VAD disabled: {e}");
                self.failed = true;
            }
        }
    }

    fn closed_utterance(&self, silence_sec: f64) -> Option<f64> {
        (!self.failed)
            .then(|| self.stream.closed_utterance(silence_sec))
            .flatten()
    }

    fn speech_sec(&self, from: f64, to: f64) -> Option<f64> {
        (!self.failed).then(|| self.stream.speech_within(from, to))
    }

    fn reset(&mut self) {
        self.stream = nova_align::VadStream::new();
    }
}

pub struct StreamingSession {
    decoder: Arc<dyn BufferDecoder>,
    audio: PcmQueue,
    step_sec: f64,
    requested_language: Option<String>,
    language: Option<String>,
    /// Audio not yet trimmed, starting at `buffer_start` (session seconds).
    buffer: Vec<f32>,
    buffer_start: f64,
    decoded_until: f64,
    /// Stream time, in ms, that session second 0 corresponds to.
    origin_ms: u64,
    policy: LocalAgreement,
    /// `audio.dropped()` already accounted for as a gap.
    dropped_seen: u64,
    endpoint: Option<Box<dyn SpeechEnd>>,
    /// Session second of the end-of-speech detector's first sample.
    endpoint_origin: f64,
    /// Latest utterance end already committed early (session seconds).
    endpoint_at: f64,
}

impl StreamingSession {
    pub fn new(
        decoder: Arc<dyn BufferDecoder>,
        config: AsrSessionConfig,
        audio: PcmQueue,
    ) -> Result<Self, EngineError> {
        if config.sample_rate != ASR_SAMPLE_RATE {
            return Err(EngineError::UnsupportedAudio);
        }
        Ok(Self {
            decoder,
            step_sec: (config.step_ms.max(100) as f64) / 1000.0,
            language: config.language.clone(),
            requested_language: config.language,
            buffer: Vec::new(),
            buffer_start: 0.0,
            decoded_until: 0.0,
            origin_ms: 0,
            policy: LocalAgreement::default(),
            dropped_seen: audio.dropped(),
            audio,
            endpoint: None,
            endpoint_origin: 0.0,
            endpoint_at: f64::NEG_INFINITY,
        })
    }

    /// Commit each utterance as soon as it is followed by silence. Without
    /// it, words wait for two consecutive decodes to agree.
    pub fn with_endpoint(mut self, endpoint: Box<dyn SpeechEnd>) -> Self {
        self.endpoint = Some(endpoint);
        self
    }

    /// Move newly queued audio into the buffer, feeding the detector too.
    fn take_audio(&mut self) {
        let before = self.buffer.len();
        self.audio.drain_into(&mut self.buffer);
        if let Some(ep) = &mut self.endpoint {
            ep.push(&self.buffer[before..]);
        }
    }

    /// End-of-speech commit after a step: the provisional words of an
    /// utterance the detector heard close, if the hypothesis reached its end.
    fn commit_closed_utterance(&mut self, provisional: &mut Vec<Word>) -> Vec<Word> {
        let Some(end) = self
            .endpoint
            .as_ref()
            .and_then(|ep| ep.closed_utterance(ENDPOINT_SILENCE_SEC))
            .map(|e| e + self.endpoint_origin)
        else {
            return Vec::new();
        };
        let limit = end + ENDPOINT_SLACK_SEC;
        let reached = provisional
            .iter()
            .take_while(|w| w.end <= limit)
            .last()
            .map_or(self.policy.committed_until(), |w| w.end)
            >= end - ENDPOINT_REACH_SEC;
        if end <= self.endpoint_at || !reached {
            return Vec::new();
        }
        self.endpoint_at = end;
        let done = self.policy.commit_through(limit);
        provisional.drain(..done.len());
        // Nothing left of this utterance: drop its audio so the next decode
        // starts on the new one (shorter, faster).
        if provisional.first().is_none_or(|w| w.start >= end) {
            self.drop_audio_before(end.min(self.received_until()));
        }
        done
    }

    /// VAD gate: true if the buffer holds too little speech to decode. A
    /// silent buffer with nothing pending is trimmed to its tail, so the
    /// next utterance starts a short buffer.
    fn skip_silent_buffer(&mut self) -> bool {
        let received = self.received_until();
        let Some(speech) = self.endpoint.as_ref().and_then(|ep| {
            ep.speech_sec(
                self.buffer_start - self.endpoint_origin,
                received - self.endpoint_origin,
            )
        }) else {
            return false;
        };
        if speech >= MIN_DECODE_SPEECH_SEC {
            return false;
        }
        if !self.policy.has_pending() {
            self.drop_audio_before(received - SILENT_KEEP_SEC);
        }
        self.decoded_until = received;
        true
    }

    fn received_until(&self) -> f64 {
        self.buffer_start + self.buffer.len() as f64 / SAMPLE_RATE
    }

    fn segment(&self, words: &[Word]) -> Option<AsrSegment> {
        let (first, last) = (words.first()?, words.last()?);
        let ms = |sec: f64| self.origin_ms + (sec.max(0.0) * 1000.0).round() as u64;
        Some(AsrSegment {
            start_ms: ms(first.start),
            end_ms: ms(last.end),
            text: words
                .iter()
                .map(|w| w.text.as_str())
                .collect::<Vec<_>>()
                .join(" "),
        })
    }

    fn drop_audio_before(&mut self, start: f64) {
        let cut = ((start - self.buffer_start) * SAMPLE_RATE).round() as usize;
        let cut = cut.min(self.buffer.len());
        self.buffer.drain(..cut);
        self.buffer_start += cut as f64 / SAMPLE_RATE;
    }

    /// Decode the whole buffer once and advance the policy.
    fn step(&mut self) -> Result<Vec<AsrUpdate>, EngineError> {
        // Never send more than the encoder window: a worker that fell far
        // behind skips ahead instead of failing every step.
        let overflow = self.buffer.len().saturating_sub(MAX_REQUEST_SAMPLES);
        if overflow > 0 {
            let start = self.buffer_start + overflow as f64 / SAMPLE_RATE;
            self.drop_audio_before(start);
        }
        let request = DecodeRequest {
            samples: self.buffer.len(),
            offset_sec: self.buffer_start,
            prompt: self.policy.prompt(self.buffer_start, PROMPT_WORDS),
            language: self.language.clone(),
            max_len: 0,
            timing: None,
        };
        let decoded = self.decoder.decode(&request, &self.buffer)?;
        self.decoded_until = self.received_until();
        if self.language.is_none()
            && self.buffer.len() as f64 / SAMPLE_RATE >= LANGUAGE_LOCK_SEC
            && decoded.words.len() >= LANGUAGE_LOCK_WORDS
        {
            self.language = decoded.language.clone();
        }

        let mut hypothesis: Vec<Word> = decoded
            .words
            .into_iter()
            .map(|w| Word {
                text: w.text,
                start: w.start,
                end: w.end,
            })
            .collect();
        truncate_repetition(&mut hypothesis);
        let mut out = self.policy.step(hypothesis, self.buffer_start);
        let early = self.commit_closed_utterance(&mut out.provisional);
        out.committed.extend(early);

        let mut updates = Vec::with_capacity(2);
        if let Some(segment) = self.segment(&out.committed) {
            updates.push(AsrUpdate::Committed(vec![segment]));
        }
        // An empty provisional update clears the dimmed tail on screen.
        updates.push(AsrUpdate::Provisional(
            self.segment(&out.provisional).unwrap_or(AsrSegment {
                start_ms: self.origin_ms + (self.decoded_until * 1000.0) as u64,
                end_ms: self.origin_ms + (self.decoded_until * 1000.0) as u64,
                text: String::new(),
            }),
        ));

        let received = self.received_until();
        if received - self.buffer_start > MAX_BUFFER_SEC {
            // Prefer a committed sentence end; otherwise keep half a second of
            // committed audio, which the text alignment strips again.
            let start = self
                .policy
                .trim_point(self.buffer_start)
                .unwrap_or_else(|| (self.policy.committed_until() - 0.5).max(self.buffer_start))
                .max(received - 2.0 * MAX_BUFFER_SEC);
            self.drop_audio_before(start);
        }
        Ok(updates)
    }
}

impl StreamingSession {
    /// The queue dropped audio because decoding fell behind: what arrives
    /// next starts after a gap. Commit the pending tail and restart the
    /// buffer after the gap, so later timestamps stay on the media clock and
    /// whisper never decodes across a splice.
    fn skip_dropped_audio(&mut self) -> Vec<AsrUpdate> {
        let dropped = self.audio.dropped();
        let gap = dropped.saturating_sub(self.dropped_seen);
        self.dropped_seen = dropped;
        if gap == 0 {
            return Vec::new();
        }
        let resume = self.received_until() + gap as f64 / SAMPLE_RATE;
        if let Some(ep) = &mut self.endpoint {
            ep.reset();
        }
        self.endpoint_origin = resume;
        self.buffer.clear();
        self.buffer_start = resume;
        self.decoded_until = resume;
        let pending = self.policy.flush();
        self.segment(&pending)
            .map(|segment| vec![AsrUpdate::Committed(vec![segment])])
            .unwrap_or_default()
    }
}

impl AsrSession for StreamingSession {
    fn poll(&mut self) -> Result<Vec<AsrUpdate>, EngineError> {
        let mut updates = self.skip_dropped_audio();
        self.take_audio();
        if self.received_until() - self.decoded_until >= self.step_sec && !self.skip_silent_buffer()
        {
            updates.extend(self.step()?);
        }
        Ok(updates)
    }

    fn flush(&mut self) -> Result<Vec<AsrUpdate>, EngineError> {
        self.take_audio();
        let mut updates = if self.received_until() > self.decoded_until && !self.buffer.is_empty() {
            self.step()?
        } else {
            Vec::new()
        };
        updates.retain(|u| matches!(u, AsrUpdate::Committed(_)));
        let rest = self.policy.flush();
        if let Some(segment) = self.segment(&rest) {
            updates.push(AsrUpdate::Committed(vec![segment]));
        }
        Ok(updates)
    }

    fn reset(&mut self, restart_ms: u64) {
        self.audio.clear();
        self.dropped_seen = self.audio.dropped();
        self.buffer.clear();
        self.buffer_start = 0.0;
        self.decoded_until = 0.0;
        self.origin_ms = restart_ms;
        self.policy = LocalAgreement::default();
        if let Some(ep) = &mut self.endpoint {
            ep.reset();
        }
        self.endpoint_origin = 0.0;
        self.endpoint_at = f64::NEG_INFINITY;
        // A channel change may change the spoken language.
        self.language = self.requested_language.clone();
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::*;
    use crate::streaming::protocol::{Accel, Decoded, WireWord};

    /// Replays scripted hypotheses and records what it was asked.
    struct Scripted {
        hypotheses: Mutex<Vec<Vec<(&'static str, f64)>>>,
        requests: Mutex<Vec<DecodeRequest>>,
        detected: Option<&'static str>,
    }

    impl Scripted {
        fn new(hypotheses: Vec<Vec<(&'static str, f64)>>) -> Arc<Self> {
            Arc::new(Self {
                hypotheses: Mutex::new(hypotheses.into_iter().rev().collect()),
                requests: Mutex::new(Vec::new()),
                detected: Some("fr"),
            })
        }
    }

    impl BufferDecoder for Scripted {
        fn decode(&self, request: &DecodeRequest, pcm: &[f32]) -> Result<Decoded, EngineError> {
            assert_eq!(pcm.len(), request.samples);
            self.requests.lock().unwrap().push(request.clone());
            let words = self.hypotheses.lock().unwrap().pop().unwrap_or_default();
            Ok(Decoded {
                words: words
                    .into_iter()
                    .map(|(text, start)| WireWord {
                        text: text.into(),
                        start,
                        end: start + 0.3,
                        segment: 0,
                    })
                    .collect(),
                language: self.detected.map(str::to_string),
                accel: Accel::Metal,
                decode_ms: 1,
                timing: None,
            })
        }
    }

    fn config(language: Option<&str>) -> AsrSessionConfig {
        AsrSessionConfig {
            language: language.map(str::to_string),
            sample_rate: ASR_SAMPLE_RATE,
            step_ms: 1000,
        }
    }

    fn seconds(s: f64) -> Vec<f32> {
        vec![0.0; (s * SAMPLE_RATE) as usize]
    }

    fn texts(updates: &[AsrUpdate]) -> Vec<String> {
        updates
            .iter()
            .map(|u| match u {
                AsrUpdate::Committed(s) => format!("C:{}", s[0].text),
                AsrUpdate::Provisional(s) => format!("P:{}", s.text),
            })
            .collect()
    }

    #[test]
    fn decodes_once_per_step_and_commits_on_agreement() {
        let decoder = Scripted::new(vec![
            vec![("bonjour", 0.1)],
            vec![("bonjour", 0.1), ("à", 0.6)],
            vec![("bonjour", 0.1), ("à", 0.6), ("tous", 1.2)],
        ]);
        let audio = PcmQueue::with_capacity(16_000 * 60);
        let mut session =
            StreamingSession::new(decoder.clone(), config(None), audio.clone()).unwrap();

        audio.push(&seconds(0.5));
        assert!(
            session.poll().unwrap().is_empty(),
            "less than one step of audio"
        );
        audio.push(&seconds(0.5));
        assert_eq!(texts(&session.poll().unwrap()), ["P:bonjour"]);
        audio.push(&seconds(1.0));
        assert_eq!(texts(&session.poll().unwrap()), ["C:bonjour", "P:à"]);
        audio.push(&seconds(1.0));
        assert_eq!(texts(&session.poll().unwrap()), ["C:à", "P:tous"]);
        assert_eq!(texts(&session.flush().unwrap()), ["C:tous"]);
        assert_eq!(decoder.requests.lock().unwrap().len(), 3);
    }

    /// Reports a fixed utterance end once this much audio has arrived.
    struct ClosesAt {
        end: f64,
        heard_by: f64,
        received: f64,
    }

    impl SpeechEnd for ClosesAt {
        fn push(&mut self, pcm: &[f32]) {
            self.received += pcm.len() as f64 / SAMPLE_RATE;
        }
        fn closed_utterance(&self, _silence_sec: f64) -> Option<f64> {
            (self.received >= self.heard_by).then_some(self.end)
        }
        fn speech_sec(&self, _from: f64, _to: f64) -> Option<f64> {
            None
        }
        fn reset(&mut self) {
            self.received = 0.0;
        }
    }

    #[test]
    fn an_utterance_followed_by_silence_commits_without_a_second_decode() {
        let decoder = Scripted::new(vec![
            // Speech to 1.4 s, then silence: one decode is enough.
            vec![("bonjour", 0.1), ("à", 0.6), ("tous", 1.1)],
            // The next utterance; the trimmed buffer no longer holds the first.
            vec![("ça", 2.6)],
        ]);
        let audio = PcmQueue::with_capacity(16_000 * 60);
        let mut session = StreamingSession::new(decoder.clone(), config(Some("fr")), audio.clone())
            .unwrap()
            .with_endpoint(Box::new(ClosesAt {
                end: 1.4,
                heard_by: 2.0,
                received: 0.0,
            }));
        audio.push(&seconds(2.0));
        assert_eq!(texts(&session.poll().unwrap()), ["C:bonjour à tous", "P:"]);
        audio.push(&seconds(1.0));
        assert_eq!(texts(&session.poll().unwrap()), ["P:ça"]);
        let requests = decoder.requests.lock().unwrap();
        assert!(
            requests[1].offset_sec >= 1.4 - 1e-6,
            "the finished utterance's audio was dropped: {}",
            requests[1].offset_sec
        );
    }

    /// Silence, then speech from `speech_from` on.
    struct SpeechFrom {
        speech_from: f64,
    }

    impl SpeechEnd for SpeechFrom {
        fn push(&mut self, _pcm: &[f32]) {}
        fn closed_utterance(&self, _silence_sec: f64) -> Option<f64> {
            None
        }
        fn speech_sec(&self, from: f64, to: f64) -> Option<f64> {
            Some((to - from.max(self.speech_from)).max(0.0))
        }
        fn reset(&mut self) {}
    }

    #[test]
    fn a_silent_buffer_is_not_decoded_and_is_trimmed() {
        let decoder = Scripted::new(vec![vec![("ça", 2.6)]]);
        let audio = PcmQueue::with_capacity(16_000 * 60);
        let mut session = StreamingSession::new(decoder.clone(), config(Some("fr")), audio.clone())
            .unwrap()
            .with_endpoint(Box::new(SpeechFrom { speech_from: 2.5 }));
        audio.push(&seconds(2.0));
        assert!(session.poll().unwrap().is_empty(), "silence is not decoded");
        assert!(decoder.requests.lock().unwrap().is_empty());
        audio.push(&seconds(1.0));
        assert_eq!(texts(&session.poll().unwrap()), ["P:ça"]);
        let requests = decoder.requests.lock().unwrap();
        assert_eq!(requests.len(), 1);
        assert!(
            (requests[0].offset_sec - (2.0 - SILENT_KEEP_SEC)).abs() < 1e-3,
            "the silence was trimmed: {}",
            requests[0].offset_sec
        );
    }

    #[test]
    fn an_utterance_is_not_committed_early_before_whisper_reaches_its_end() {
        // The detector closed speech at 3 s, but this decode stops at 1 s.
        let decoder = Scripted::new(vec![vec![("bonjour", 0.1), ("à", 0.6)]]);
        let audio = PcmQueue::with_capacity(16_000 * 60);
        let mut session = StreamingSession::new(decoder, config(Some("fr")), audio.clone())
            .unwrap()
            .with_endpoint(Box::new(ClosesAt {
                end: 3.0,
                heard_by: 0.0,
                received: 0.0,
            }));
        audio.push(&seconds(1.0));
        assert_eq!(texts(&session.poll().unwrap()), ["P:bonjour à"]);
    }

    #[test]
    fn detected_language_is_kept_once_the_buffer_is_long_enough() {
        let speech = vec![("il", 0.1), ("fait", 0.4), ("beau", 0.7)];
        let decoder = Scripted::new(vec![speech.clone(), speech.clone(), speech.clone(), speech]);
        let audio = PcmQueue::with_capacity(16_000 * 60);
        let mut session =
            StreamingSession::new(decoder.clone(), config(None), audio.clone()).unwrap();
        for _ in 0..4 {
            audio.push(&seconds(1.0));
            session.poll().unwrap();
        }
        let languages: Vec<Option<String>> = decoder
            .requests
            .lock()
            .unwrap()
            .iter()
            .map(|r| r.language.clone())
            .collect();
        assert_eq!(languages, [None, None, None, Some("fr".into())]);
    }

    #[test]
    fn reset_discards_pending_text_and_restarts_the_clock() {
        let decoder = Scripted::new(vec![
            vec![("old", 0.1)],
            vec![("new", 0.2)],
            vec![("new", 0.2)],
        ]);
        let audio = PcmQueue::with_capacity(16_000 * 60);
        let mut session =
            StreamingSession::new(decoder.clone(), config(Some("en")), audio.clone()).unwrap();
        audio.push(&seconds(1.0));
        session.poll().unwrap();
        audio.push(&seconds(0.4));
        session.reset(60_000);
        assert!(
            session.flush().unwrap().is_empty(),
            "nothing from before the seek"
        );
        audio.push(&seconds(1.0));
        session.poll().unwrap();
        audio.push(&seconds(1.0));
        let updates = session.poll().unwrap();
        let AsrUpdate::Committed(segments) = &updates[0] else {
            panic!("expected a commit");
        };
        assert_eq!(segments[0].text, "new");
        assert_eq!(
            segments[0].start_ms, 60_200,
            "times are in stream ms after the seek"
        );
        let first_after_reset = &decoder.requests.lock().unwrap()[1];
        assert_eq!(first_after_reset.offset_sec, 0.0);
        assert_eq!(first_after_reset.samples, 16_000);
    }

    #[test]
    fn the_buffer_is_trimmed_at_a_committed_sentence_end() {
        let sentence = vec![("one.", 0.2), ("two", 15.5)];
        let decoder = Scripted::new(vec![sentence.clone(), sentence]);
        let audio = PcmQueue::with_capacity(16_000 * 60);
        let mut session =
            StreamingSession::new(decoder.clone(), config(Some("en")), audio.clone()).unwrap();
        audio.push(&seconds(8.0));
        session.poll().unwrap();
        audio.push(&seconds(8.0));
        session.poll().unwrap();
        // "one." committed (ends 0.5 s) and the buffer passed 15 s: trimmed there.
        audio.push(&seconds(1.0));
        session.poll().unwrap();
        let last = decoder.requests.lock().unwrap().last().cloned().unwrap();
        assert!((last.offset_sec - 0.5).abs() < 1e-3, "{}", last.offset_sec);
        assert_eq!(last.prompt, "one.");
    }

    #[test]
    fn dropped_audio_becomes_a_gap_not_a_time_shift() {
        let decoder = Scripted::new(vec![vec![("avant", 0.2)], vec![("après", 0.3)]]);
        // Room for 2 s: pushing 3 s drops the oldest second.
        let audio = PcmQueue::with_capacity(32_000);
        let mut session =
            StreamingSession::new(decoder.clone(), config(Some("fr")), audio.clone()).unwrap();
        audio.push(&seconds(1.0));
        session.poll().unwrap();
        audio.push(&seconds(3.0));
        let updates = session.poll().unwrap();
        assert_eq!(
            texts(&updates)[0],
            "C:avant",
            "pending text committed at the gap"
        );
        let last = decoder.requests.lock().unwrap().last().cloned().unwrap();
        assert!(
            (last.offset_sec - 2.0).abs() < 1e-6,
            "resumes after the 1 s gap: {}",
            last.offset_sec
        );
        assert_eq!(last.samples, 32_000);
    }

    #[test]
    fn language_is_not_locked_from_a_decode_without_speech() {
        let decoder = Scripted::new(vec![vec![], vec![], vec![], vec![]]);
        let audio = PcmQueue::with_capacity(16_000 * 60);
        let mut session =
            StreamingSession::new(decoder.clone(), config(None), audio.clone()).unwrap();
        for _ in 0..4 {
            audio.push(&seconds(1.0));
            session.poll().unwrap();
        }
        assert!(decoder
            .requests
            .lock()
            .unwrap()
            .iter()
            .all(|r| r.language.is_none()));
    }

    #[test]
    fn other_sample_rates_are_refused() {
        let mut config = config(None);
        config.sample_rate = 48_000;
        assert!(matches!(
            StreamingSession::new(Scripted::new(vec![]), config, PcmQueue::with_capacity(1)),
            Err(EngineError::UnsupportedAudio)
        ));
    }
}
