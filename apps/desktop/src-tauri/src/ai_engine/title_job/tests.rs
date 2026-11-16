use std::sync::atomic::{AtomicUsize, Ordering};

use nova_storage::init_profile_db;

use super::*;
use crate::resource_policy::ResourceBudget;

const DEADLINE: Duration = Duration::from_secs(5);

fn request(services: &[Service], target: Option<&str>) -> TitleRequest {
    TitleRequest {
        media_kind: "vod".into(),
        media_id: 7,
        audio_track: None,
        track_lang: None,
        services: services.to_vec(),
        target_lang: target.map(Into::into),
    }
}

/// Stages scripted by the test.
#[derive(Default)]
struct Script {
    transcript: Option<i64>,
    /// Block transcription until the job is stopped.
    block: bool,
    /// Wait once for playback during transcription.
    pause: bool,
    calls: StdMutex<Vec<String>>,
    runs: AtomicUsize,
}

impl TitleWork for Script {
    fn transcribe(&self, job: Arc<JobCtx>) -> WorkFuture<Transcribed> {
        self.calls.lock().unwrap().push("transcribe".into());
        self.runs.fetch_add(1, Ordering::SeqCst);
        let (transcript_id, block, pause) = (self.transcript, self.block, self.pause);
        Box::pin(async move {
            job.report.duration(Some(5400.0));
            if pause {
                job.report.paused(Some(SlotWait::Playback));
                job.report.paused(None);
            }
            job.report.covered(5400.0);
            if block {
                job.stop.cancelled().await;
                return Ok(Transcribed::Stopped);
            }
            Ok(Transcribed::Complete { transcript_id })
        })
    }

    fn translate(&self, job: Arc<JobCtx>, transcript_id: i64) -> WorkFuture<TranslateOutcome> {
        self.calls
            .lock()
            .unwrap()
            .push(format!("translate:{transcript_id}"));
        Box::pin(async move {
            job.report.translated(10, 10);
            Ok(TranslateOutcome::Complete)
        })
    }
}

struct Harness {
    _dir: tempfile::TempDir,
    pool: Arc<SqlitePool>,
    queue: Arc<JobQueue>,
    live: Arc<TitleLive>,
    events: Arc<StdMutex<Vec<AiTitleJob>>>,
}

async fn harness(work: Arc<Script>) -> Harness {
    let dir = tempfile::tempdir().unwrap();
    let pool = Arc::new(
        init_profile_db(dir.path().join("p.db").to_str().unwrap())
            .await
            .unwrap(),
    );
    let live = Arc::new(TitleLive::default());
    let events = Arc::new(StdMutex::new(Vec::new()));
    let sink = Arc::clone(&events);
    let handler = TitleJobHandler {
        profile_id: "p".into(),
        admission: Arc::new(AdmissionController::new(ResourceBudget::DEFAULT)),
        live: Arc::clone(&live),
        work,
        emit: Arc::new(move |job: &AiTitleJob| sink.lock().unwrap().push(job.clone())),
    };
    let queue = Arc::new(JobQueue::new(Arc::clone(&pool), KIND, Arc::new(handler)));
    Harness {
        _dir: dir,
        pool,
        queue,
        live,
        events,
    }
}

impl Harness {
    async fn until_state(&self, id: i64, state: JobState) -> AiTitleJob {
        tokio::time::timeout(DEADLINE, async {
            loop {
                let jobs = list(&self.pool, &self.live, "p").await.unwrap();
                if let Some(job) = jobs
                    .into_iter()
                    .find(|j| j.job_id == id && j.state == state)
                {
                    return job;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap_or_else(|_| panic!("job {id} never reached {state:?}"))
    }

    fn last_event(&self) -> AiTitleJob {
        self.events.lock().unwrap().last().cloned().unwrap()
    }
}

#[tokio::test]
async fn stages_run_in_dependency_order_and_translation_gets_the_transcript() {
    let work = Arc::new(Script {
        transcript: Some(42),
        ..Script::default()
    });
    let h = harness(Arc::clone(&work)).await;
    let (id, existed) = submit(
        &h.pool,
        &h.queue,
        request(&[Service::Translate], Some("fr-FR")),
    )
    .await
    .unwrap();
    assert!(!existed);
    h.until_state(id, JobState::Done).await;
    assert_eq!(
        *work.calls.lock().unwrap(),
        vec!["transcribe".to_string(), "translate:42".into()]
    );
    let last = h.last_event();
    assert_eq!(last.state, JobState::Done);
    assert_eq!(last.target_lang.as_deref(), Some("fr"));
    assert_eq!(last.services, vec![Service::Translate]);
    assert_eq!(
        (last.translated_lines, last.total_lines),
        (Some(10), Some(10))
    );
    assert_eq!(last.covered_sec, Some(5400.0));
    assert!(h.live.snapshot(id).is_none(), "nothing kept once finished");
}

#[tokio::test]
async fn a_title_without_speech_has_nothing_to_translate() {
    let work = Arc::new(Script::default());
    let h = harness(Arc::clone(&work)).await;
    let (id, _) = submit(
        &h.pool,
        &h.queue,
        request(&[Service::Translate], Some("ar")),
    )
    .await
    .unwrap();
    h.until_state(id, JobState::Done).await;
    assert_eq!(*work.calls.lock().unwrap(), vec!["transcribe".to_string()]);
}

#[tokio::test]
async fn cancelling_a_running_job_records_it_cancelled() {
    let work = Arc::new(Script {
        block: true,
        ..Script::default()
    });
    let h = harness(Arc::clone(&work)).await;
    let (id, _) = submit(&h.pool, &h.queue, request(&[Service::Transcribe], None))
        .await
        .unwrap();
    let running = h.until_state(id, JobState::Running).await;
    assert_eq!(running.stage, Some(Stage::Transcribe));
    assert!(cancel(&h.pool, &h.live, id).await.unwrap());
    let cancelled = h.until_state(id, JobState::Cancelled).await;
    assert_eq!(cancelled.error, None);
    assert_eq!(h.last_event().state, JobState::Cancelled);
}

#[tokio::test]
async fn a_queued_job_is_removed_on_cancel_and_a_finished_one_is_left_alone() {
    let h = harness(Arc::new(Script::default())).await;
    // Queued without a kick: it stays queued.
    let payload = request(&[Service::Transcribe], None)
        .normalized()
        .unwrap()
        .payload();
    let id = JobRepository::new(&h.pool)
        .enqueue(KIND, &payload, 0)
        .await
        .unwrap();
    assert!(cancel(&h.pool, &h.live, id).await.unwrap());
    assert!(list(&h.pool, &h.live, "p").await.unwrap().is_empty());
    assert!(!cancel(&h.pool, &h.live, id).await.unwrap());
}

#[tokio::test]
async fn an_identical_request_returns_the_active_job() {
    let work = Arc::new(Script {
        block: true,
        ..Script::default()
    });
    let h = harness(Arc::clone(&work)).await;
    let first = request(&[Service::Translate, Service::Transcribe], Some("fr"));
    let (id, _) = submit(&h.pool, &h.queue, first).await.unwrap();
    h.until_state(id, JobState::Running).await;
    // Same work, written differently: services in another order, a region.
    let again = request(&[Service::Transcribe, Service::Translate], Some("fr-CA"));
    assert_eq!(submit(&h.pool, &h.queue, again).await.unwrap(), (id, true));
    // Another target is another job.
    let other = request(&[Service::Translate], Some("ar"));
    let (other_id, existed) = submit(&h.pool, &h.queue, other).await.unwrap();
    assert!(!existed);
    assert_ne!(other_id, id);
    cancel(&h.pool, &h.live, id).await.unwrap();
    cancel(&h.pool, &h.live, other_id).await.unwrap();
}

#[tokio::test]
async fn a_job_left_running_by_a_quit_is_requeued_and_finishes() {
    let work = Arc::new(Script {
        transcript: Some(1),
        ..Script::default()
    });
    let h = harness(Arc::clone(&work)).await;
    let payload = request(&[Service::Transcribe], None)
        .normalized()
        .unwrap()
        .payload();
    let repo = JobRepository::new(&h.pool);
    let id = repo.enqueue(KIND, &payload, 0).await.unwrap();
    // The previous process claimed it and quit.
    assert_eq!(repo.claim_next(KIND).await.unwrap().unwrap().id, id);
    let shown = list(&h.pool, &h.live, "p").await.unwrap();
    assert_eq!(
        shown[0].state,
        JobState::Queued,
        "shown as waiting to resume"
    );

    h.queue.recover_interrupted().await.unwrap();
    h.queue.kick();
    h.until_state(id, JobState::Done).await;
    assert_eq!(work.runs.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn a_job_cancelled_between_claim_and_start_stops_at_once() {
    let live = TitleLive::default();
    // Neither running nor claimed: nothing to stop, nothing remembered.
    assert!(!live.cancel(9, false));
    let job = AiTitleJob::new(
        9,
        "p",
        &request(&[Service::Transcribe], None),
        JobState::Running,
    );
    assert!(!live.start(job).is_cancelled());
    live.finish(9);
    // Claimed, not started yet: reported as cancelled, stopped at start.
    assert!(live.cancel(9, true));
    let job = AiTitleJob::new(
        9,
        "p",
        &request(&[Service::Transcribe], None),
        JobState::Running,
    );
    assert!(live.start(job).is_cancelled());
    // Only once.
    let job = AiTitleJob::new(
        9,
        "p",
        &request(&[Service::Transcribe], None),
        JobState::Running,
    );
    assert!(!live.start(job).is_cancelled());
}

#[test]
fn requests_are_validated_and_normalised() {
    let ok = request(
        &[Service::Translate, Service::Transcribe, Service::Translate],
        Some(" FR "),
    )
    .normalized()
    .unwrap();
    assert_eq!(ok.target_lang.as_deref(), Some("fr"));
    let ok = request(&[Service::Translate, Service::Transcribe], Some("fr-FR"))
        .normalized()
        .unwrap();
    assert_eq!(ok.services, vec![Service::Transcribe, Service::Translate]);
    assert_eq!(ok.target_lang.as_deref(), Some("fr"));

    // A target without translation is dropped.
    let plain = request(&[Service::Transcribe], Some("fr"))
        .normalized()
        .unwrap();
    assert_eq!(plain.target_lang, None);

    let live = TitleRequest {
        media_kind: "live".into(),
        ..request(&[Service::Transcribe], None)
    };
    assert!(live.normalized().is_err());
    assert!(request(&[], None).normalized().is_err());
    assert!(request(&[Service::Translate], None).normalized().is_err());
    assert!(request(&[Service::Translate], Some("de"))
        .normalized()
        .is_err());
}

#[test]
fn payloads_round_trip_and_hold_ids_only() {
    let req = TitleRequest {
        audio_track: Some(1),
        track_lang: Some("fre".into()),
        ..request(&[Service::Translate], Some("en"))
    }
    .normalized()
    .unwrap();
    let payload = req.payload();
    assert_eq!(
        payload,
        r#"{"mediaKind":"vod","mediaId":7,"audioTrack":1,"trackLang":"fre","services":["translate"],"targetLang":"en"}"#
    );
    assert_eq!(TitleRequest::parse(&payload).unwrap(), req);
    assert!(TitleRequest::parse("{}").is_err());
}

#[test]
fn stored_rows_map_to_api_states() {
    let payload = request(&[Service::Transcribe], None).payload();
    let record = |state: &str, error: Option<&str>| JobRecord {
        id: 1,
        payload: payload.clone(),
        state: state.into(),
        last_error: error.map(Into::into),
        created_at: 0,
        finished_at: None,
    };
    let state = |state, error| AiTitleJob::from_record("p", &record(state, error)).unwrap();
    assert_eq!(state("queued", None).state, JobState::Queued);
    assert_eq!(state("running", None).state, JobState::Queued);
    assert_eq!(state("done", None).state, JobState::Done);
    assert_eq!(state("failed", Some(CANCELLED)).state, JobState::Cancelled);
    let failed = state("failed", Some("Download the speech model first"));
    assert_eq!(failed.state, JobState::Failed);
    assert_eq!(
        failed.error.as_deref(),
        Some("Download the speech model first")
    );
}

#[tokio::test]
async fn a_waiting_job_says_why_and_runs_again() {
    let work = Arc::new(Script {
        pause: true,
        ..Script::default()
    });
    let h = harness(work).await;
    let (id, _) = submit(&h.pool, &h.queue, request(&[Service::Transcribe], None))
        .await
        .unwrap();
    h.until_state(id, JobState::Done).await;
    let seen: Vec<_> = h
        .events
        .lock()
        .unwrap()
        .iter()
        .map(|j| (j.state, j.wait_reason))
        .collect();
    let waiting = seen
        .iter()
        .position(|s| *s == (JobState::Waiting, Some(SlotWait::Playback)))
        .expect("the pause is reported");
    assert_eq!(seen[waiting + 1], (JobState::Running, None));
    assert_eq!(h.last_event().wait_reason, None);
}
