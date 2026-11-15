//! The translation stage: translates the caption session's committed lines
//! around the playhead, in bounded batches, and sends the caller every
//! translated line it keeps.
//!
//! It follows the live session (its transcript and playhead) rather than a
//! snapshot, reads lines from the transcript store (the source of truth, so a
//! seek back re-reads them and the cache answers), and has one batch in flight
//! per session. Which lines are due and kept is `nova_engine::horizon`.

use std::collections::BTreeMap;
use std::future::Future;
use std::sync::Arc;
use std::time::{Duration, Instant};

use nova_engine::horizon::Horizon;
use nova_engine::retry::Backoff;
use nova_storage::{SourceSegment, TranscriptRepository};
use sqlx::SqlitePool;
use tokio::sync::watch;

use super::AiJobEvent;
use crate::caption_session::{CaptionCue, TranslationSource};
use crate::commands::translation::{language_base, translatable};
use crate::ipc::ApiError;
use crate::model_runtime::RuntimeCancellation;
use crate::resource_policy::MemoryPressure;

/// How often an idle stage looks again (the playhead moves even when no new
/// line arrives). The player polled at this rate before.
const IDLE_POLL: Duration = Duration::from_millis(300);
/// Upper bound on lines read per look; far above what a due window holds.
const WINDOW_LIMIT: i64 = 256;

/// How far ahead the stage works: its horizon, cut to the minimum lead while
/// the OS reports memory pressure.
pub struct Pace {
    pub horizon: Horizon,
    pub pressure: watch::Receiver<MemoryPressure>,
}

impl Pace {
    fn current(&self) -> Horizon {
        if *self.pressure.borrow() == MemoryPressure::Normal {
            self.horizon
        } else {
            self.horizon.constrained()
        }
    }
}

const UNSUPPORTED_SOURCE: &str =
    "Translation supports English, French and Arabic dialogue; source captions remain available";

/// Run until the job or its caption session is cancelled, or translation
/// cannot work at all (invalid input, unsupported dialogue language, storage
/// error), reported as [`AiJobEvent::Failed`]. A batch that fails otherwise is
/// reported once and retried with backoff ([`Backoff::stage`]); the next
/// success clears it. `translate(lines, source language, due)` translates one
/// batch into the job's target language; `due` is when its first line plays.
pub async fn run<T, Fut>(
    source: TranslationSource,
    job: RuntimeCancellation,
    pool: Arc<SqlitePool>,
    target_lang: String,
    pace: Pace,
    translate: T,
    emit: impl Fn(AiJobEvent),
) where
    T: Fn(Vec<SourceSegment>, String, Instant) -> Fut,
    Fut: Future<Output = Result<Vec<CaptionCue>, ApiError>>,
{
    let stopped = || job.is_cancelled() || source.cancel.is_cancelled();
    let repo = TranscriptRepository::new(&pool);
    // The transcript being translated and its source language.
    let mut current: Option<(i64, String)> = None;
    let mut kept: BTreeMap<i64, CaptionCue> = BTreeMap::new();
    let mut backoff = Backoff::stage();
    loop {
        if stopped() {
            return;
        }
        let Some(transcript_id) = source.transcript_id() else {
            if !idle(&source, &job).await {
                return;
            }
            continue;
        };
        if current.as_ref().map(|(id, _)| *id) != Some(transcript_id) {
            kept.clear();
            let language = match repo.language(transcript_id).await {
                Ok(language) => language,
                Err(e) => return fail(&emit, &stopped, ApiError::from(e)),
            };
            let Some(language) = language_base(&language) else {
                return fail(
                    &emit,
                    &stopped,
                    ApiError::InvalidInput(UNSUPPORTED_SOURCE.into()),
                );
            };
            current = Some((transcript_id, language));
        }
        let language = current.as_ref().map(|(_, l)| l.clone()).unwrap_or_default();

        let horizon = pace.current();
        let playhead = source.playhead();
        let window = match repo
            .segments_overlapping(
                transcript_id,
                playhead - horizon.due_behind,
                playhead + horizon.due_ahead,
                WINDOW_LIMIT,
            )
            .await
        {
            Ok(window) => window,
            Err(e) => return fail(&emit, &stopped, ApiError::from(e)),
        };
        let batch: Vec<SourceSegment> = horizon
            .next_batch(
                &window,
                playhead,
                |s| (s.start_sec, s.end_sec),
                // A line the translator cannot take is skipped, not retried.
                |s| kept.contains_key(&s.id) || !translatable(&s.text),
            )
            .into_iter()
            .cloned()
            .collect();
        if batch.is_empty() {
            if !idle(&source, &job).await {
                return;
            }
            continue;
        }

        let permit = tokio::select! {
            biased;
            _ = job.cancelled() => return,
            _ = source.cancel.cancelled() => return,
            permit = Arc::clone(&source.slot).acquire_owned() => permit,
        };
        let Ok(_permit) = permit else { return };
        // Playback runs at 1x: the first line plays this far from now.
        let lead = (batch[0].start_sec - playhead).max(0.0);
        let due = Instant::now() + Duration::from_secs_f64(lead);
        let result = translate(batch, language, due).await;
        if stopped() {
            return;
        }
        match result {
            Ok(cues) => {
                backoff.succeeded();
                for cue in cues {
                    kept.insert(cue.segment_id, cue);
                }
                kept.retain(|_, c| horizon.is_kept(c.start, c.end, playhead));
                let mut cues: Vec<CaptionCue> = kept.values().cloned().collect();
                cues.sort_by(|a, b| {
                    a.start
                        .total_cmp(&b.start)
                        .then(a.segment_id.cmp(&b.segment_id))
                });
                emit(AiJobEvent::Translated {
                    target_lang: target_lang.clone(),
                    cues,
                });
            }
            Err(e @ ApiError::InvalidInput(_)) => return fail(&emit, &stopped, e),
            Err(e) => {
                let retry = backoff.failed();
                if retry.report {
                    fail(&emit, &stopped, e);
                }
                drop(_permit);
                tokio::select! {
                    biased;
                    _ = job.cancelled() => return,
                    _ = source.cancel.cancelled() => return,
                    _ = tokio::time::sleep(retry.after) => {}
                }
            }
        }
    }
}

/// Wait for new lines, the next look, or cancellation (`false`).
async fn idle(source: &TranslationSource, job: &RuntimeCancellation) -> bool {
    tokio::select! {
        biased;
        _ = job.cancelled() => false,
        _ = source.cancel.cancelled() => false,
        _ = source.appended.notified() => true,
        _ = tokio::time::sleep(IDLE_POLL) => true,
    }
}

/// Report a failure, unless it is only the job being stopped.
fn fail(emit: &impl Fn(AiJobEvent), stopped: &impl Fn() -> bool, error: ApiError) {
    if !stopped() {
        emit(AiJobEvent::Failed {
            note: error.message().to_string(),
        });
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicI64, AtomicU64, AtomicUsize, Ordering};
    use std::sync::Mutex;

    use nova_core::TranscriptSegment;
    use tokio::sync::{mpsc, Notify};

    use super::*;

    struct Fixture {
        _dir: tempfile::TempDir,
        pool: Arc<SqlitePool>,
        transcript_id: Arc<AtomicI64>,
        playhead_cs: Arc<AtomicU64>,
    }

    /// A transcript in `language` with `lines` committed lines, one every 5 s.
    async fn fixture(language: &str, lines: usize) -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        let pool = nova_storage::init_profile_db(dir.path().join("profile.db").to_str().unwrap())
            .await
            .unwrap();
        let repo = TranscriptRepository::new(&pool);
        let id = repo
            .get_or_create_transcript("fixture", "vod", 1, 0, language, "m", "", "")
            .await
            .unwrap();
        let segments: Vec<TranscriptSegment> = (0..lines)
            .map(|i| TranscriptSegment {
                seq: i as i64,
                start_sec: i as f64 * 5.0,
                end_sec: i as f64 * 5.0 + 4.0,
                text: format!("line {i}"),
                words: None,
            })
            .collect();
        repo.append_segments(id, &segments).await.unwrap();
        Fixture {
            _dir: dir,
            pool: Arc::new(pool),
            transcript_id: Arc::new(AtomicI64::new(id)),
            playhead_cs: Arc::new(AtomicU64::new(0)),
        }
    }

    fn pace(pressure: MemoryPressure) -> Pace {
        Pace {
            horizon: Horizon::TRANSLATION,
            pressure: watch::channel(pressure).1,
        }
    }

    fn cue(s: &SourceSegment) -> CaptionCue {
        CaptionCue {
            segment_id: s.id,
            start: s.start_sec,
            end: s.end_sec,
            text: s.text.to_uppercase(),
        }
    }

    fn starts(event: &AiJobEvent) -> Vec<f64> {
        match event {
            AiJobEvent::Translated { cues, .. } => cues.iter().map(|c| c.start).collect(),
            AiJobEvent::Failed { note } => panic!("unexpected failure: {note}"),
        }
    }

    #[tokio::test]
    async fn translates_only_due_lines_in_order_in_bounded_batches() {
        let f = fixture("en", 40).await; // lines at 0, 5, ... 195 s
        let source =
            TranslationSource::scripted(Arc::clone(&f.transcript_id), Arc::clone(&f.playhead_cs));
        let job = RuntimeCancellation::default();
        let batches = Arc::new(Mutex::new(Vec::<Vec<f64>>::new()));
        let (tx, mut rx) = mpsc::unbounded_channel();
        let seen = Arc::clone(&batches);
        let stage = tokio::spawn(run(
            source,
            job.clone(),
            Arc::clone(&f.pool),
            "fr".into(),
            pace(MemoryPressure::Normal),
            move |lines: Vec<SourceSegment>, lang: String, _| {
                assert_eq!(lang, "en");
                seen.lock()
                    .unwrap()
                    .push(lines.iter().map(|s| s.start_sec).collect());
                async move { Ok(lines.iter().map(cue).collect()) }
            },
            move |event| tx.send(event).unwrap(),
        ));
        // Playhead 0: lines starting before 90 s are due, 18 of them.
        let mut last = Vec::new();
        for _ in 0..3 {
            last = starts(&rx.recv().await.unwrap());
        }
        assert_eq!(last.len(), 18);
        assert!(last.windows(2).all(|w| w[0] < w[1]));
        // Nothing else is due until the playhead moves.
        tokio::time::sleep(IDLE_POLL * 2).await;
        assert!(rx.try_recv().is_err());
        let sizes: Vec<usize> = batches.lock().unwrap().iter().map(Vec::len).collect();
        assert_eq!(sizes, [8, 8, 2]);

        // A seek to 150 s: lines from 140 s on become due; lines far behind
        // are dropped from what the caller is sent.
        f.playhead_cs.store(15_000, Ordering::SeqCst);
        let after_seek = starts(&rx.recv().await.unwrap());
        assert!(after_seek.contains(&140.0));
        assert!(after_seek.iter().all(|s| *s >= 115.0), "{after_seek:?}");
        job.cancel();
        stage.await.unwrap();
    }

    #[tokio::test]
    async fn a_job_cancelled_during_a_batch_sends_nothing_more() {
        let f = fixture("en", 4).await;
        let source =
            TranslationSource::scripted(Arc::clone(&f.transcript_id), Arc::clone(&f.playhead_cs));
        let job = RuntimeCancellation::default();
        let started = Arc::new(Notify::new());
        let release = Arc::new(Notify::new());
        let (tx, mut rx) = mpsc::unbounded_channel();
        let (s, r) = (Arc::clone(&started), Arc::clone(&release));
        let stage = tokio::spawn(run(
            source,
            job.clone(),
            Arc::clone(&f.pool),
            "fr".into(),
            pace(MemoryPressure::Normal),
            move |lines: Vec<SourceSegment>, _, _| {
                let (s, r) = (Arc::clone(&s), Arc::clone(&r));
                async move {
                    s.notify_one();
                    r.notified().await;
                    Ok(lines.iter().map(cue).collect())
                }
            },
            move |event| tx.send(event).unwrap(),
        ));
        started.notified().await;
        job.cancel();
        release.notify_one();
        stage.await.unwrap();
        assert!(rx.try_recv().is_err());
    }

    #[tokio::test]
    async fn invalid_input_is_reported_once_and_ends_the_stage() {
        let f = fixture("en", 4).await;
        let source =
            TranslationSource::scripted(Arc::clone(&f.transcript_id), Arc::clone(&f.playhead_cs));
        let calls = Arc::new(AtomicUsize::new(0));
        let (tx, mut rx) = mpsc::unbounded_channel();
        let counted = Arc::clone(&calls);
        run(
            source,
            RuntimeCancellation::default(),
            Arc::clone(&f.pool),
            "fr".into(),
            pace(MemoryPressure::Normal),
            move |_, _, _| {
                counted.fetch_add(1, Ordering::SeqCst);
                async { Err(ApiError::InvalidInput("Choose a translation pair".into())) }
            },
            move |event| tx.send(event).unwrap(),
        )
        .await;
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        match rx.try_recv().unwrap() {
            AiJobEvent::Failed { note } => assert_eq!(note, "Choose a translation pair"),
            other => panic!("{other:?}"),
        }
        assert!(rx.try_recv().is_err());
    }

    #[tokio::test]
    async fn a_transient_failure_is_reported_once_and_retried_until_it_clears() {
        let f = fixture("en", 4).await;
        let source =
            TranslationSource::scripted(Arc::clone(&f.transcript_id), Arc::clone(&f.playhead_cs));
        let job = RuntimeCancellation::default();
        let calls = Arc::new(AtomicUsize::new(0));
        let (tx, mut rx) = mpsc::unbounded_channel();
        let counted = Arc::clone(&calls);
        let stage = tokio::spawn(run(
            source,
            job.clone(),
            Arc::clone(&f.pool),
            "fr".into(),
            pace(MemoryPressure::Normal),
            move |lines: Vec<SourceSegment>, _, _| {
                let attempt = counted.fetch_add(1, Ordering::SeqCst);
                async move {
                    if attempt < 2 {
                        Err(ApiError::Conflict("Translation model is busy".into()))
                    } else {
                        Ok(lines.iter().map(cue).collect())
                    }
                }
            },
            move |event| tx.send(event).unwrap(),
        ));
        match rx.recv().await.unwrap() {
            AiJobEvent::Failed { note } => assert_eq!(note, "Translation model is busy"),
            other => panic!("{other:?}"),
        }
        // The second failure is not reported again; the third attempt works.
        assert_eq!(starts(&rx.recv().await.unwrap()), [0.0, 5.0, 10.0, 15.0]);
        assert_eq!(calls.load(Ordering::SeqCst), 3);
        job.cancel();
        stage.await.unwrap();
    }

    #[tokio::test]
    async fn lines_the_translator_cannot_take_are_skipped() {
        let f = fixture("en", 2).await;
        let id = f.transcript_id.load(Ordering::SeqCst);
        TranscriptRepository::new(&f.pool)
            .append_segments(
                id,
                &[TranscriptSegment {
                    seq: 2,
                    start_sec: 10.0,
                    end_sec: 11.0,
                    text: "   ".into(),
                    words: None,
                }],
            )
            .await
            .unwrap();
        let source =
            TranslationSource::scripted(Arc::clone(&f.transcript_id), Arc::clone(&f.playhead_cs));
        let job = RuntimeCancellation::default();
        let (tx, mut rx) = mpsc::unbounded_channel();
        let stage = tokio::spawn(run(
            source,
            job.clone(),
            Arc::clone(&f.pool),
            "fr".into(),
            pace(MemoryPressure::Normal),
            |lines: Vec<SourceSegment>, _, _| async move {
                assert!(lines.iter().all(|s| translatable(&s.text)));
                Ok(lines.iter().map(cue).collect())
            },
            move |event| tx.send(event).unwrap(),
        ));
        assert_eq!(starts(&rx.recv().await.unwrap()), [0.0, 5.0]);
        // The blank line is not offered again on later looks.
        tokio::time::sleep(IDLE_POLL * 2).await;
        assert!(rx.try_recv().is_err());
        job.cancel();
        stage.await.unwrap();
    }

    #[tokio::test]
    async fn unsupported_dialogue_language_fails_without_translating() {
        let f = fixture("ja", 4).await;
        let source =
            TranslationSource::scripted(Arc::clone(&f.transcript_id), Arc::clone(&f.playhead_cs));
        let (tx, mut rx) = mpsc::unbounded_channel();
        run(
            source,
            RuntimeCancellation::default(),
            Arc::clone(&f.pool),
            "fr".into(),
            pace(MemoryPressure::Normal),
            |_, _, _| async { panic!("nothing may be translated") },
            move |event| tx.send(event).unwrap(),
        )
        .await;
        match rx.try_recv().unwrap() {
            AiJobEvent::Failed { note } => assert_eq!(note, UNSUPPORTED_SOURCE),
            other => panic!("{other:?}"),
        }
    }

    #[tokio::test]
    async fn waits_for_a_transcript_and_follows_a_new_one() {
        let f = fixture("en", 2).await;
        let real = f.transcript_id.load(Ordering::SeqCst);
        f.transcript_id.store(0, Ordering::SeqCst); // no speech confirmed yet
        let source =
            TranslationSource::scripted(Arc::clone(&f.transcript_id), Arc::clone(&f.playhead_cs));
        let job = RuntimeCancellation::default();
        let (tx, mut rx) = mpsc::unbounded_channel();
        let stage = tokio::spawn(run(
            source,
            job.clone(),
            Arc::clone(&f.pool),
            "fr".into(),
            pace(MemoryPressure::Normal),
            |lines: Vec<SourceSegment>, _, _| async move { Ok(lines.iter().map(cue).collect()) },
            move |event| tx.send(event).unwrap(),
        ));
        tokio::time::sleep(IDLE_POLL).await;
        assert!(rx.try_recv().is_err());
        f.transcript_id.store(real, Ordering::SeqCst);
        assert_eq!(starts(&rx.recv().await.unwrap()), [0.0, 5.0]);
        job.cancel();
        stage.await.unwrap();
    }

    #[tokio::test]
    async fn under_memory_pressure_only_the_minimum_lead_is_translated() {
        let f = fixture("en", 40).await; // lines at 0, 5, ... 195 s
        let source =
            TranslationSource::scripted(Arc::clone(&f.transcript_id), Arc::clone(&f.playhead_cs));
        let job = RuntimeCancellation::default();
        let (pressure_tx, pressure) = watch::channel(MemoryPressure::Warn);
        let (tx, mut rx) = mpsc::unbounded_channel();
        let stage = tokio::spawn(run(
            source,
            job.clone(),
            Arc::clone(&f.pool),
            "fr".into(),
            Pace {
                horizon: Horizon::TRANSLATION,
                pressure,
            },
            |lines: Vec<SourceSegment>, _, _| async move { Ok(lines.iter().map(cue).collect()) },
            move |event| tx.send(event).unwrap(),
        ));
        // 30 s ahead of 0: lines at 0..25 s, six of them, in one batch.
        assert_eq!(starts(&rx.recv().await.unwrap()).len(), 6);
        tokio::time::sleep(IDLE_POLL * 2).await;
        assert!(rx.try_recv().is_err(), "nothing past the minimum lead");
        // Pressure eases: the full lead (lines before 90 s) is worked again.
        pressure_tx.send_replace(MemoryPressure::Normal);
        let mut last = Vec::new();
        for _ in 0..2 {
            last = starts(&rx.recv().await.unwrap());
        }
        assert_eq!(last.len(), 18);
        job.cancel();
        stage.await.unwrap();
    }

    #[tokio::test]
    async fn a_batch_is_due_when_its_first_line_plays() {
        let f = fixture("en", 40).await;
        f.playhead_cs.store(2_000, Ordering::SeqCst); // 20 s: first due line starts at 10 s
        let source =
            TranslationSource::scripted(Arc::clone(&f.transcript_id), Arc::clone(&f.playhead_cs));
        let job = RuntimeCancellation::default();
        let dues = Arc::new(Mutex::new(Vec::<(f64, Instant)>::new()));
        let (tx, mut rx) = mpsc::unbounded_channel();
        let seen = Arc::clone(&dues);
        let before = Instant::now();
        let stage = tokio::spawn(run(
            source,
            job.clone(),
            Arc::clone(&f.pool),
            "fr".into(),
            pace(MemoryPressure::Normal),
            move |lines: Vec<SourceSegment>, _, due| {
                seen.lock().unwrap().push((lines[0].start_sec, due));
                async move { Ok(lines.iter().map(cue).collect()) }
            },
            move |event| tx.send(event).unwrap(),
        ));
        for _ in 0..2 {
            rx.recv().await.unwrap();
        }
        job.cancel();
        stage.await.unwrap();
        let dues = dues.lock().unwrap();
        // A line already playing (or past) is due now; a later one, later.
        assert_eq!(dues[0].0, 10.0);
        assert!(dues[0].1 <= Instant::now());
        let ahead = dues[1].1.duration_since(before).as_secs_f64();
        assert!(
            dues[1].0 > 20.0 && (ahead - (dues[1].0 - 20.0)).abs() < 1.0,
            "{ahead}"
        );
    }
}
