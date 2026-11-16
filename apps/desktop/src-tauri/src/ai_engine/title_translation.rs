//! Whole-title translation (E3): every line of a transcript, in timeline
//! order and bounded batches, through the same cache as the player's
//! translated captions, so the player (and dubbing later) find it done.
//!
//! The work is resumable by construction: translated lines are cached as each
//! batch finishes, and a later run gets them back without a model call.

use std::future::Future;
use std::time::Duration;

use nova_engine::retry::Backoff;
use nova_storage::{SourceSegment, TranscriptRepository};
use sqlx::SqlitePool;

use crate::caption_session::CaptionCue;
use crate::commands::translation::{language_base, translatable};
use crate::ipc::ApiError;
use crate::model_runtime::RuntimeCancellation;

/// Lines per batch, as for the player's translation stage.
pub const BATCH: usize = 8;
/// Failed batches in a row before the job gives up (it can be submitted
/// again; everything translated so far stays cached).
const MAX_FAILURES: u32 = 5;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TranslateOutcome {
    Complete,
    Stopped,
}

/// Translate every translatable line of `transcript_id` into `target`.
/// `translate(lines, source language)` translates one batch (cache first);
/// `checkpoint()` runs between batches and returns `false` once the job is
/// stopped; `progress(done, total)` follows each batch. A failed batch waits
/// per `backoff` (production: [`Backoff::stage`]) before its next try.
#[allow(clippy::too_many_arguments)]
pub async fn run<T, Fut, C, CFut>(
    pool: &SqlitePool,
    transcript_id: i64,
    stop: &RuntimeCancellation,
    mut backoff: Backoff,
    translate: T,
    checkpoint: C,
    progress: impl Fn(usize, usize),
) -> Result<TranslateOutcome, ApiError>
where
    T: Fn(Vec<SourceSegment>, String) -> Fut,
    Fut: Future<Output = Result<Vec<CaptionCue>, ApiError>>,
    C: Fn() -> CFut,
    CFut: Future<Output = bool>,
{
    let repo = TranscriptRepository::new(pool);
    let language = repo.language(transcript_id).await?;
    let source = language_base(&language).ok_or_else(|| {
        ApiError::InvalidInput("Translation supports English, French and Arabic dialogue".into())
    })?;
    let lines: Vec<SourceSegment> = repo
        .segments_with_ids(transcript_id)
        .await?
        .into_iter()
        .filter(|s| translatable(&s.text))
        .collect();
    let total = lines.len();
    progress(0, total);
    let mut failures = 0;
    let mut done = 0;
    for batch in lines.chunks(BATCH) {
        loop {
            if stop.is_cancelled() || !checkpoint().await {
                return Ok(TranslateOutcome::Stopped);
            }
            match translate(batch.to_vec(), source.clone()).await {
                Ok(_) => {
                    backoff.succeeded();
                    failures = 0;
                    break;
                }
                Err(_) if stop.is_cancelled() => return Ok(TranslateOutcome::Stopped),
                Err(e @ ApiError::InvalidInput(_)) => return Err(e),
                Err(e) => {
                    failures += 1;
                    if failures >= MAX_FAILURES {
                        return Err(e);
                    }
                    let wait = backoff.failed().after;
                    if !sleep_unless_stopped(wait, stop).await {
                        return Ok(TranslateOutcome::Stopped);
                    }
                }
            }
        }
        done += batch.len();
        progress(done, total);
    }
    Ok(TranslateOutcome::Complete)
}

async fn sleep_unless_stopped(wait: Duration, stop: &RuntimeCancellation) -> bool {
    tokio::select! {
        biased;
        _ = stop.cancelled() => false,
        _ = tokio::time::sleep(wait) => true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};

    use nova_core::TranscriptSegment;
    use nova_storage::init_profile_db;

    async fn transcript(lines: &[&str], language: &str) -> (tempfile::TempDir, SqlitePool, i64) {
        let dir = tempfile::tempdir().unwrap();
        let pool = init_profile_db(dir.path().join("p.db").to_str().unwrap())
            .await
            .unwrap();
        let repo = TranscriptRepository::new(&pool);
        let id = repo
            .get_or_create_transcript("key", "movie", 1, 0, language, "m", "a.vtt", "a.json")
            .await
            .unwrap();
        let segments: Vec<TranscriptSegment> = lines
            .iter()
            .enumerate()
            .map(|(i, text)| TranscriptSegment {
                seq: i as i64,
                start_sec: i as f64 * 3.0,
                end_sec: i as f64 * 3.0 + 2.5,
                text: (*text).into(),
                words: None,
            })
            .collect();
        repo.append_segments(id, &segments).await.unwrap();
        (dir, pool, id)
    }

    fn fast() -> Backoff {
        Backoff::new(Duration::from_millis(1), Duration::from_millis(2))
    }

    fn cues(lines: &[SourceSegment]) -> Vec<CaptionCue> {
        lines
            .iter()
            .map(|s| CaptionCue {
                segment_id: s.id,
                start: s.start_sec,
                end: s.end_sec,
                text: format!("fr:{}", s.text),
            })
            .collect()
    }

    #[tokio::test]
    async fn every_translatable_line_goes_once_in_order_in_bounded_batches() {
        let mut texts: Vec<String> = (0..19).map(|i| format!("line {i}")).collect();
        texts[4] = "   ".into(); // skipped, like the player's stage
        let refs: Vec<&str> = texts.iter().map(String::as_str).collect();
        let (_dir, pool, id) = transcript(&refs, "en").await;
        let seen = Mutex::new(Vec::<(usize, String)>::new());
        let reports = Mutex::new(Vec::new());
        let outcome = run(
            &pool,
            id,
            &RuntimeCancellation::default(),
            fast(),
            |lines, source| {
                seen.lock()
                    .unwrap()
                    .extend(lines.iter().map(|l| (lines.len(), l.text.clone())));
                assert_eq!(source, "en");
                let out = cues(&lines);
                async move { Ok(out) }
            },
            || async { true },
            |done, total| reports.lock().unwrap().push((done, total)),
        )
        .await
        .unwrap();
        assert_eq!(outcome, TranslateOutcome::Complete);
        let seen = seen.into_inner().unwrap();
        let order: Vec<String> = seen.iter().map(|(_, t)| t.clone()).collect();
        let expected: Vec<String> = texts
            .iter()
            .filter(|t| !t.trim().is_empty())
            .cloned()
            .collect();
        assert_eq!(order, expected);
        assert!(seen.iter().all(|(n, _)| *n <= BATCH));
        assert_eq!(
            reports.into_inner().unwrap(),
            vec![(0, 18), (8, 18), (16, 18), (18, 18)]
        );
    }

    #[tokio::test]
    async fn a_stop_ends_the_run_between_batches() {
        let refs: Vec<String> = (0..30).map(|i| format!("line {i}")).collect();
        let refs: Vec<&str> = refs.iter().map(String::as_str).collect();
        let (_dir, pool, id) = transcript(&refs, "en").await;
        let stop = RuntimeCancellation::default();
        let batches = AtomicUsize::new(0);
        let outcome = run(
            &pool,
            id,
            &stop,
            fast(),
            |lines, _| {
                if batches.fetch_add(1, Ordering::SeqCst) == 1 {
                    stop.cancel();
                }
                let out = cues(&lines);
                async move { Ok(out) }
            },
            || async { true },
            |_, _| {},
        )
        .await
        .unwrap();
        assert_eq!(outcome, TranslateOutcome::Stopped);
        assert_eq!(batches.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn a_failed_checkpoint_stops_the_run() {
        let (_dir, pool, id) = transcript(&["a", "b"], "en").await;
        let outcome = run(
            &pool,
            id,
            &RuntimeCancellation::default(),
            fast(),
            |_, _| async { panic!("no batch after a failed checkpoint") },
            || async { false },
            |_, _| {},
        )
        .await
        .unwrap();
        assert_eq!(outcome, TranslateOutcome::Stopped);
    }

    #[tokio::test]
    async fn transient_errors_are_retried_then_give_up() {
        let (_dir, pool, id) = transcript(&["a", "b"], "fr").await;
        let calls = Arc::new(AtomicUsize::new(0));
        // Two failures, then success: the run completes.
        let outcome = run(
            &pool,
            id,
            &RuntimeCancellation::default(),
            fast(),
            |lines, _| {
                let n = calls.fetch_add(1, Ordering::SeqCst);
                let out = cues(&lines);
                async move {
                    if n < 2 {
                        Err(ApiError::Internal("busy".into()))
                    } else {
                        Ok(out)
                    }
                }
            },
            || async { true },
            |_, _| {},
        )
        .await
        .unwrap();
        assert_eq!(outcome, TranslateOutcome::Complete);
        assert_eq!(calls.load(Ordering::SeqCst), 3);

        // Always failing: the run fails after the bounded number of tries.
        calls.store(0, Ordering::SeqCst);
        let error = run(
            &pool,
            id,
            &RuntimeCancellation::default(),
            fast(),
            |_, _| {
                calls.fetch_add(1, Ordering::SeqCst);
                async { Err(ApiError::Internal("down".into())) }
            },
            || async { true },
            |_, _| {},
        )
        .await
        .unwrap_err();
        assert!(matches!(error, ApiError::Internal(_)));
        assert_eq!(calls.load(Ordering::SeqCst), MAX_FAILURES as usize);
    }

    #[tokio::test]
    async fn unsupported_dialogue_and_invalid_input_end_the_run() {
        let (_dir, pool, id) = transcript(&["hola"], "es").await;
        let error = run(
            &pool,
            id,
            &RuntimeCancellation::default(),
            fast(),
            |_, _| async { Ok(vec![]) },
            || async { true },
            |_, _| {},
        )
        .await
        .unwrap_err();
        assert!(matches!(error, ApiError::InvalidInput(_)));

        let (_dir, pool, id) = transcript(&["hello"], "en").await;
        let error = run(
            &pool,
            id,
            &RuntimeCancellation::default(),
            fast(),
            |_, _| async { Err(ApiError::InvalidInput("no route".into())) },
            || async { true },
            |_, _| {},
        )
        .await
        .unwrap_err();
        assert!(matches!(error, ApiError::InvalidInput(_)));
    }
}
