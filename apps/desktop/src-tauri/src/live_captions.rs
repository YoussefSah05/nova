//! Captions for a live channel on the TV.
//!
//! A live channel goes to the TV through the local remux, which also writes
//! its audio as short WAV chunks ([`nova_media::remux`]'s audio tap): one
//! upstream connection for picture and captions. This follows the tap's chunk
//! list and, while captions are on, recognizes each chunk with the speech
//! engine films use ([`crate::caption_session::recognize`]). The cues stay in
//! memory (a live channel has no stored transcript) for the proxy's subtitle
//! rendition, which waits for a segment's span to be transcribed.
//!
//! It never builds a lag: when recognition falls behind, older chunks are
//! skipped (their span has no captions) to stay near the live edge.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use nova_hls_proxy::{CaptionFuture, CaptionSource, CaptionWindow, Cue};
use nova_media::read_wav_16k_mono;
use nova_media::remux::{read_chunk_list, AudioChunk, CHUNK_LIST};
use nova_transcribe::whisper::normalize_whisper_lang;
use nova_transcribe::{default_model, TranscribeOptions};

use crate::caption_session::{recognize, Engine, Models, Recognized, Window};
use crate::model_runtime::{ModelRuntimeManager, RuntimeCancellation};
use crate::resource_policy::WorkClass;

/// How often the chunk list is read.
const POLL: Duration = Duration::from_millis(250);
/// Cues kept behind the newest (the TV is held back far less).
const KEEP_SEC: f64 = 300.0;
/// More chunks than this waiting: recognition is behind; skip to the newest.
const MAX_BACKLOG: usize = 2;
/// Longest caption line, as for films.
const MAX_LEN_CHARS: u32 = 60;
/// Prompt context carried from the previous chunk (characters).
const PROMPT_TAIL_CHARS: usize = 200;

/// One live channel's captions, transcribed while they are on.
#[derive(Clone)]
pub struct LiveCaptions {
    inner: Arc<Inner>,
}

struct Inner {
    /// The profile's database, for its caption style (absent in tests).
    pool: Option<Arc<sqlx::SqlitePool>>,
    cues: Mutex<VecDeque<Cue>>,
    /// Media time transcribed up to, in centiseconds.
    transcribed_cs: AtomicU64,
    on: AtomicBool,
    /// Recognition can't run (no speech model): segments don't wait.
    unavailable: AtomicBool,
    stopped: AtomicBool,
    cancel: RuntimeCancellation,
}

impl LiveCaptions {
    /// Follow the audio tap in `asr_dir` until [`Self::stop`] or the folder
    /// goes (the session was released).
    pub fn start(
        asr_dir: PathBuf,
        runtime: Arc<ModelRuntimeManager>,
        model_root: PathBuf,
        pool: Arc<sqlx::SqlitePool>,
    ) -> Self {
        let captions = Self {
            inner: Arc::new(Inner {
                pool: Some(pool),
                cues: Mutex::new(VecDeque::new()),
                transcribed_cs: AtomicU64::new(0),
                on: AtomicBool::new(false),
                unavailable: AtomicBool::new(false),
                stopped: AtomicBool::new(false),
                cancel: RuntimeCancellation::default(),
            }),
        };
        let inner = Arc::clone(&captions.inner);
        tauri::async_runtime::spawn(async move {
            follow(inner, asr_dir, runtime, model_root).await;
        });
        captions
    }

    /// Transcribe while on; while off, chunks are dropped unread.
    pub fn set_on(&self, on: bool) {
        self.inner.on.store(on, Ordering::SeqCst);
    }

    pub fn stop(&self) {
        self.inner.stopped.store(true, Ordering::SeqCst);
        self.inner.cancel.cancel();
    }
}

impl CaptionSource for LiveCaptions {
    fn window(&self, from_sec: f64, to_sec: f64) -> CaptionFuture {
        let inner = Arc::clone(&self.inner);
        Box::pin(async move {
            let mut window = inner.window(from_sec, to_sec);
            if let Some(pool) = &inner.pool {
                window.style = Some(crate::airplay_captions::profile_cue_style(pool).await);
            }
            window
        })
    }
}

impl Inner {
    fn window(&self, from: f64, to: f64) -> CaptionWindow {
        let cues = self
            .cues
            .lock()
            .map(|cues| {
                cues.iter()
                    .filter(|c| c.end_sec > from && c.start_sec < to)
                    .cloned()
                    .collect()
            })
            .unwrap_or_default();
        let transcribed = self.transcribed_cs.load(Ordering::SeqCst) as f64 / 100.0;
        CaptionWindow {
            cues,
            ready: transcribed >= to
                || !self.on.load(Ordering::SeqCst)
                || self.unavailable.load(Ordering::SeqCst)
                || self.stopped.load(Ordering::SeqCst),
            style: None,
        }
    }

    fn transcribed(&self, sec: f64) {
        self.transcribed_cs
            .fetch_max((sec.max(0.0) * 100.0) as u64, Ordering::SeqCst);
    }

    fn add(&self, new: Vec<Cue>, newest: f64) {
        if let Ok(mut cues) = self.cues.lock() {
            cues.extend(new);
            while cues.front().is_some_and(|c| c.end_sec < newest - KEEP_SEC) {
                cues.pop_front();
            }
        }
    }
}

/// The chunks to recognize now: those after `done` (by file), all but the
/// newest `MAX_BACKLOG` skipped when recognition is behind.
fn due(chunks: &[AudioChunk], done: Option<&str>) -> (Vec<AudioChunk>, Vec<AudioChunk>) {
    let new: Vec<AudioChunk> = chunks
        .iter()
        .filter(|c| done.is_none_or(|d| c.file.as_str() > d))
        .cloned()
        .collect();
    let skip = new.len().saturating_sub(MAX_BACKLOG);
    let (skipped, due) = new.split_at(skip);
    (due.to_vec(), skipped.to_vec())
}

async fn follow(
    inner: Arc<Inner>,
    asr_dir: PathBuf,
    runtime: Arc<ModelRuntimeManager>,
    model_root: PathBuf,
) {
    let model = default_model();
    let models = Models {
        runtime: &runtime,
        root: &model_root,
    };
    let mut done: Option<String> = None;
    let mut language: Option<String> = None;
    let mut prompt: Option<String> = None;
    let mut worker_unavailable = false;
    loop {
        if inner.stopped.load(Ordering::SeqCst) || !asr_dir.is_dir() {
            tracing::info!("live captions: stopped");
            return;
        }
        let list = tokio::fs::read_to_string(asr_dir.join(CHUNK_LIST))
            .await
            .unwrap_or_default();
        let (due, skipped) = due(&read_chunk_list(&list), done.as_deref());
        for chunk in &skipped {
            tracing::debug!(file = %chunk.file, "live captions: behind, chunk skipped");
            discard(&asr_dir, chunk);
            inner.transcribed(chunk.end_sec);
            done = Some(chunk.file.clone());
        }
        for chunk in due {
            if inner.stopped.load(Ordering::SeqCst) {
                return;
            }
            done = Some(chunk.file.clone());
            if !inner.on.load(Ordering::SeqCst) {
                discard(&asr_dir, &chunk);
                inner.transcribed(chunk.end_sec);
                continue;
            }
            let started = std::time::Instant::now();
            let cues = match recognize_chunk(
                models,
                &model,
                &asr_dir,
                &chunk,
                language.as_deref(),
                prompt.clone(),
                &mut worker_unavailable,
                &inner,
            )
            .await
            {
                Ok((cues, detected)) => {
                    if language.is_none() && !cues.is_empty() {
                        language = detected.and_then(|l| normalize_whisper_lang(&l));
                    }
                    cues
                }
                Err(e) => {
                    tracing::warn!(error = %e, file = %chunk.file, "live captions: chunk failed");
                    Vec::new()
                }
            };
            if let Some(last) = cues.iter().rev().find(|c| !c.text.is_empty()) {
                let text = last.text.as_str();
                let cut = text.len().saturating_sub(PROMPT_TAIL_CHARS);
                let cut = (cut..=text.len())
                    .find(|i| text.is_char_boundary(*i))
                    .unwrap_or(text.len());
                prompt = Some(text[cut..].to_string());
            }
            tracing::debug!(
                file = %chunk.file,
                end = chunk.end_sec,
                cues = cues.len(),
                ms = started.elapsed().as_millis() as u64,
                "live captions: chunk recognized"
            );
            inner.add(cues, chunk.end_sec);
            inner.transcribed(chunk.end_sec);
        }
        tokio::time::sleep(POLL).await;
    }
}

/// Recognize one chunk: its cues (on the stream's timeline) and the language
/// heard.
#[allow(clippy::too_many_arguments)]
async fn recognize_chunk(
    models: Models<'_>,
    model: &nova_transcribe::WhisperModel,
    asr_dir: &Path,
    chunk: &AudioChunk,
    language: Option<&str>,
    prompt: Option<String>,
    worker_unavailable: &mut bool,
    inner: &Inner,
) -> Result<(Vec<Cue>, Option<String>), String> {
    // Moved into a folder of its own, removed with it once recognized.
    let work = tempfile::Builder::new()
        .prefix("nova-live-asr-")
        .tempdir()
        .map_err(|e| e.to_string())?;
    let wav = work.path().join(&chunk.file);
    tokio::fs::rename(asr_dir.join(&chunk.file), &wav)
        .await
        .map_err(|e| format!("taking the chunk: {e}"))?;
    // The list's start can be early (see `AudioChunk`); its end is exact.
    let samples = read_wav_16k_mono(&wav)
        .await
        .map_err(|e| format!("reading the chunk: {e}"))?
        .len();
    let audio_start = (chunk.end_sec - samples as f64 / 16_000.0).max(0.0);

    let lease = match models
        .runtime
        .acquire_at(models.root, model.id, WorkClass::Realtime, &inner.cancel)
        .await
    {
        Ok(lease) => lease,
        Err(e) => {
            // Live captions only use an installed model; nothing to wait for.
            if !inner.unavailable.swap(true, Ordering::SeqCst) {
                tracing::warn!(error = %e, "live captions: speech model unavailable");
            }
            return Ok((Vec::new(), None));
        }
    };
    inner.unavailable.store(false, Ordering::SeqCst);
    let opts = TranscribeOptions {
        language: language.map(str::to_string),
        model_id: model.id.to_string(),
        dtw_preset: model.dtw_preset.to_string(),
        initial_prompt: prompt,
        max_len: MAX_LEN_CHARS,
    };
    let engine = if *worker_unavailable {
        Engine::Cli
    } else {
        Engine::WorkerTimed
    };
    let Recognized { raw, .. } = recognize(
        models,
        model,
        lease,
        WorkClass::Realtime,
        Window {
            work,
            wav,
            audio_start,
        },
        opts,
        engine,
        worker_unavailable,
        &inner.cancel,
    )
    .await
    .map_err(|e| match e {
        crate::caption_session::RecognizeError::Decode(e)
        | crate::caption_session::RecognizeError::Other(e) => e,
    })?;
    let detected = Some(raw.language.clone()).filter(|l| !l.is_empty() && l != "und");
    let cues = raw
        .segments
        .into_iter()
        .filter(|s| !s.text.trim().is_empty() && s.end_sec > s.start_sec)
        .map(|s| Cue {
            start_sec: s.start_sec,
            end_sec: s.end_sec,
            text: s.text.trim().to_string(),
        })
        .collect();
    Ok((cues, detected))
}

/// Drop a chunk that won't be recognized.
fn discard(asr_dir: &Path, chunk: &AudioChunk) {
    let _ = std::fs::remove_file(asr_dir.join(&chunk.file));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chunk(n: u32) -> AudioChunk {
        AudioChunk {
            file: format!("chunk_{n:05}.wav"),
            start_sec: f64::from(n) * 5.0,
            end_sec: f64::from(n + 1) * 5.0,
        }
    }

    #[test]
    fn chunks_after_the_last_done_are_due_and_a_backlog_is_skipped() {
        let list = [chunk(0), chunk(1), chunk(2), chunk(3), chunk(4)];
        let (due_now, skipped) = due(&list, Some("chunk_00000.wav"));
        let names = |c: &[AudioChunk]| c.iter().map(|c| c.file.clone()).collect::<Vec<_>>();
        assert_eq!(names(&due_now), ["chunk_00003.wav", "chunk_00004.wav"]);
        assert_eq!(names(&skipped), ["chunk_00001.wav", "chunk_00002.wav"]);
        let (due_now, skipped) = due(&list[..2], None);
        assert_eq!(names(&due_now), ["chunk_00000.wav", "chunk_00001.wav"]);
        assert!(skipped.is_empty());
        assert!(due(&list, Some("chunk_00004.wav")).0.is_empty());
    }

    fn inner() -> Inner {
        Inner {
            pool: None,
            cues: Mutex::new(VecDeque::new()),
            transcribed_cs: AtomicU64::new(0),
            on: AtomicBool::new(true),
            unavailable: AtomicBool::new(false),
            stopped: AtomicBool::new(false),
            cancel: RuntimeCancellation::default(),
        }
    }

    fn cue(start: f64, end: f64) -> Cue {
        Cue {
            start_sec: start,
            end_sec: end,
            text: format!("{start}"),
        }
    }

    #[test]
    fn a_span_is_ready_once_transcribed_or_when_nothing_will_transcribe_it() {
        let inner = inner();
        inner.add(vec![cue(1.0, 2.0), cue(6.0, 7.0)], 10.0);
        inner.transcribed(5.0);
        let first = inner.window(0.0, 4.0);
        assert!(first.ready);
        assert_eq!(first.cues, [cue(1.0, 2.0)]);
        assert!(!inner.window(5.0, 9.0).ready);
        // Captions off, or no model: nothing to wait for.
        inner.on.store(false, Ordering::SeqCst);
        assert!(inner.window(5.0, 9.0).ready);
        inner.on.store(true, Ordering::SeqCst);
        inner.unavailable.store(true, Ordering::SeqCst);
        assert!(inner.window(5.0, 9.0).ready);
        // The transcribed mark never goes back.
        inner.transcribed(2.0);
        assert!(inner.window(0.0, 5.0).ready);
    }

    #[test]
    fn old_cues_are_let_go() {
        let inner = inner();
        inner.add(vec![cue(1.0, 2.0)], 2.0);
        inner.add(vec![cue(400.0, 401.0)], 401.0);
        assert_eq!(inner.cues.lock().unwrap().len(), 1);
    }
}
