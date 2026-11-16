//! Whole-title jobs (E3): transcribe a title from start to end, and translate
//! it when asked, in the background, through the profile's durable job queue.
//!
//! A job is a `jobs` row of kind [`KIND`] whose payload names the title
//! ([`TitleRequest`]). The queue runs one at a time per profile and requeues a
//! job the app quit in the middle of; the work itself resumes from what is
//! stored (transcript coverage, cached translations), so a resumed job only
//! does what is left. Stages run in dependency order (`nova_engine::job`).

use std::collections::HashMap;
use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};

use nova_engine::job::{stages, JobState, Service, Stage};
use nova_jobs::{JobFuture, JobHandler, JobPermit, JobQueue, ReadyFuture};
use nova_storage::{Job, JobRecord, JobRepository, PlaybackRepository, TranscriptRepository};
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use tokio::sync::Mutex;

use super::title_translation::{self, TranslateOutcome};
use super::transcript_writer::TranscriptWriters;
use crate::caption_session::{
    content_key, transcribe_title, SessionIdent, StartCtx, TitleOutcome, TitleRun,
};
use crate::commands::translation::{language_base, translate_lines, TranslateContext};
use crate::model_runtime::{ModelRuntimeManager, RuntimeCancellation};
use crate::resource_policy::{AdmissionController, JobSlot, SlotWait, WorkClass};

/// The `jobs.kind` of whole-title jobs.
pub const KIND: &str = "ai_title";
/// What a stopped job records as its error, so the API reports it cancelled.
pub const CANCELLED: &str = "cancelled";
/// Progress events per job, at most (state changes are always sent).
const PROGRESS_EVERY: Duration = Duration::from_secs(2);
/// How long the title's duration probe may take.
const PROBE_DEADLINE: Duration = Duration::from_secs(15);
/// Queue priority: the user asked for it.
const PRIORITY: i64 = 400;
/// The job lane class. Not allowed during playback: a title job reads the
/// stream from the provider, and many IPTV accounts allow one or two
/// connections, so a second one could cut off what the user is watching.
/// The job pauses at its next window while anything plays and goes on after.
const SLOT_CLASS: WorkClass = WorkClass::Background;
/// Jobs returned by [`list`].
const LISTED: i64 = 50;
/// Cancels remembered for claimed jobs that have not started yet.
const EARLY_CANCELS: usize = 64;

/// What a job does, stored as its payload. Ids only: the stream URL stays in
/// the catalog.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TitleRequest {
    pub media_kind: String,
    pub media_id: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audio_track: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub track_lang: Option<String>,
    pub services: Vec<Service>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_lang: Option<String>,
}

impl TitleRequest {
    /// Check and normalise a request, so equal requests have equal payloads
    /// (the queue coalesces them).
    pub fn normalized(mut self) -> Result<Self, String> {
        if !matches!(self.media_kind.as_str(), "vod" | "episode") {
            return Err("Only movies and episodes can be prepared in full".into());
        }
        self.services.sort();
        self.services.dedup();
        if self.services.is_empty() {
            return Err("Choose what to prepare".into());
        }
        let translate = self.services.contains(&Service::Translate);
        self.target_lang = match (translate, self.target_lang.as_deref()) {
            (false, _) => None,
            (true, target) => Some(
                target
                    .and_then(language_base)
                    .ok_or("Choose English, French or Arabic")?,
            ),
        };
        self.track_lang = self
            .track_lang
            .map(|l| l.trim().to_string())
            .filter(|l| !l.is_empty());
        Ok(self)
    }

    pub fn payload(&self) -> String {
        serde_json::to_string(self).expect("a title request serialises")
    }

    pub fn parse(payload: &str) -> Result<Self, String> {
        serde_json::from_str::<Self>(payload)
            .map_err(|_| "invalid title job".to_string())?
            .normalized()
    }
}

/// A title job as the UI sees it, in `ai_title_jobs_list` and on the
/// `ai:title:progress` event.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct AiTitleJob {
    #[cfg_attr(test, ts(type = "number"))]
    pub job_id: i64,
    pub profile_id: String,
    pub media_kind: String,
    #[cfg_attr(test, ts(type = "number"))]
    pub media_id: i64,
    pub audio_track: Option<u32>,
    #[cfg_attr(test, ts(type = r#"Array<"transcribe" | "translate">"#))]
    pub services: Vec<Service>,
    pub target_lang: Option<String>,
    #[cfg_attr(
        test,
        ts(type = r#""queued" | "running" | "waiting" | "done" | "failed" | "cancelled""#)
    )]
    pub state: JobState,
    /// The stage running now (running jobs only).
    #[cfg_attr(test, ts(type = r#""transcribe" | "translate" | null"#))]
    pub stage: Option<Stage>,
    /// Seconds of the title transcribed (running jobs only).
    pub covered_sec: Option<f64>,
    pub duration_sec: Option<f64>,
    pub translated_lines: Option<u32>,
    pub total_lines: Option<u32>,
    /// Why a `waiting` job waits.
    #[cfg_attr(test, ts(type = r#""playback" | "memory" | "busy" | null"#))]
    pub wait_reason: Option<SlotWait>,
    pub error: Option<String>,
}

impl AiTitleJob {
    fn new(job_id: i64, profile_id: &str, request: &TitleRequest, state: JobState) -> Self {
        Self {
            job_id,
            profile_id: profile_id.to_string(),
            media_kind: request.media_kind.clone(),
            media_id: request.media_id,
            audio_track: request.audio_track,
            services: request.services.clone(),
            target_lang: request.target_lang.clone(),
            state,
            stage: None,
            covered_sec: None,
            duration_sec: None,
            translated_lines: None,
            total_lines: None,
            wait_reason: None,
            error: None,
        }
    }

    /// A stored job (not running in this process).
    pub fn from_record(profile_id: &str, record: &JobRecord) -> Option<Self> {
        let request = TitleRequest::parse(&record.payload).ok()?;
        let state = match (record.state.as_str(), record.last_error.as_deref()) {
            ("queued", _) => JobState::Queued,
            // Running in a previous process; it is requeued on the next start.
            ("running", _) => JobState::Queued,
            ("done", _) => JobState::Done,
            ("failed", Some(CANCELLED)) => JobState::Cancelled,
            _ => JobState::Failed,
        };
        let mut job = Self::new(record.id, profile_id, &request, state);
        if state == JobState::Failed {
            job.error = record.last_error.clone();
        }
        Some(job)
    }
}

pub type Emit = Arc<dyn Fn(&AiTitleJob) + Send + Sync>;

/// Running title jobs: their cancellation and latest progress.
#[derive(Default)]
pub struct TitleLive {
    jobs: StdMutex<HashMap<i64, Running>>,
    /// Cancelled after the queue claimed them but before they started.
    cancelled_early: StdMutex<std::collections::VecDeque<i64>>,
}

struct Running {
    cancel: RuntimeCancellation,
    snapshot: AiTitleJob,
    last_emit: Instant,
}

impl TitleLive {
    fn start(&self, snapshot: AiTitleJob) -> RuntimeCancellation {
        let cancel = RuntimeCancellation::default();
        let mut jobs = self.lock();
        let mut early = lock(&self.cancelled_early);
        if let Some(at) = early.iter().position(|id| *id == snapshot.job_id) {
            early.remove(at);
            cancel.cancel();
        }
        drop(early);
        jobs.insert(
            snapshot.job_id,
            Running {
                cancel: cancel.clone(),
                snapshot,
                last_emit: Instant::now(),
            },
        );
        cancel
    }

    /// Change job `id`'s snapshot; send it when `force`d or due.
    fn update(&self, id: i64, emit: &Emit, force: bool, change: impl FnOnce(&mut AiTitleJob)) {
        let sent = {
            let mut jobs = self.lock();
            let Some(running) = jobs.get_mut(&id) else {
                return;
            };
            change(&mut running.snapshot);
            (force || running.last_emit.elapsed() >= PROGRESS_EVERY).then(|| {
                running.last_emit = Instant::now();
                running.snapshot.clone()
            })
        };
        if let Some(snapshot) = sent {
            emit(&snapshot);
        }
    }

    fn finish(&self, id: i64) -> Option<AiTitleJob> {
        self.lock().remove(&id).map(|r| r.snapshot)
    }

    /// Stop job `id` at its next window or batch. `claimed`: the queue has
    /// taken it, so if it has not started yet it stops as it starts. `false`
    /// when it is neither running nor claimed.
    pub fn cancel(&self, id: i64, claimed: bool) -> bool {
        let jobs = self.lock();
        if let Some(running) = jobs.get(&id) {
            running.cancel.cancel();
            return true;
        }
        if claimed {
            let mut early = lock(&self.cancelled_early);
            // Bounded: only claimed jobs between claim and start are here;
            // one that finished first leaves a stale id, dropped oldest first.
            if early.len() >= EARLY_CANCELS {
                early.pop_front();
            }
            if !early.contains(&id) {
                early.push_back(id);
            }
        }
        claimed
    }

    pub fn snapshot(&self, id: i64) -> Option<AiTitleJob> {
        self.lock().get(&id).map(|r| r.snapshot.clone())
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<i64, Running>> {
        lock(&self.jobs)
    }
}

fn lock<T>(mutex: &StdMutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|p| p.into_inner())
}

/// Reports one job's progress.
#[derive(Clone)]
pub struct Reporter {
    id: i64,
    live: Arc<TitleLive>,
    emit: Emit,
}

impl Reporter {
    fn stage(&self, stage: Stage) {
        self.live
            .update(self.id, &self.emit, true, |s| s.stage = Some(stage));
    }

    pub fn duration(&self, duration_sec: Option<f64>) {
        self.live.update(self.id, &self.emit, false, |s| {
            s.duration_sec = duration_sec
        });
    }

    pub fn covered(&self, covered_sec: f64) {
        self.live.update(self.id, &self.emit, false, |s| {
            s.covered_sec = Some(covered_sec)
        });
    }

    /// The job waits for `reason` (`Some`) or runs again (`None`).
    pub fn paused(&self, reason: Option<SlotWait>) {
        self.live.update(self.id, &self.emit, true, |s| {
            s.state = if reason.is_some() {
                JobState::Waiting
            } else {
                JobState::Running
            };
            s.wait_reason = reason;
        });
    }

    pub fn translated(&self, done: usize, total: usize) {
        self.live.update(self.id, &self.emit, done == total, |s| {
            s.translated_lines = Some(done as u32);
            s.total_lines = Some(total as u32);
        });
    }
}

/// Everything a stage of one job gets.
pub struct JobCtx {
    pub id: i64,
    pub request: TitleRequest,
    pub stop: RuntimeCancellation,
    pub slot: Arc<Mutex<JobSlot>>,
    pub report: Reporter,
}

/// How the transcription stage ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Transcribed {
    /// The title is transcribed; `None` when it has no speech at all.
    Complete {
        transcript_id: Option<i64>,
    },
    Stopped,
}

pub type WorkFuture<T> = Pin<Box<dyn Future<Output = Result<T, String>> + Send>>;

/// The stages of a title job. The app runs the real models
/// ([`AppTitleWork`]); tests script them.
pub trait TitleWork: Send + Sync + 'static {
    /// Transcribe the whole title, or reuse a complete transcript.
    fn transcribe(&self, job: Arc<JobCtx>) -> WorkFuture<Transcribed>;
    /// Translate every line of `transcript_id` into the job's target.
    fn translate(&self, job: Arc<JobCtx>, transcript_id: i64) -> WorkFuture<TranslateOutcome>;
}

/// The queue's handler for [`KIND`].
pub struct TitleJobHandler {
    pub profile_id: String,
    pub admission: Arc<AdmissionController>,
    pub live: Arc<TitleLive>,
    pub work: Arc<dyn TitleWork>,
    pub emit: Emit,
}

impl JobHandler for TitleJobHandler {
    fn ready(&self) -> ReadyFuture {
        let admission = Arc::clone(&self.admission);
        Box::pin(async move {
            let slot = admission
                .acquire_job_slot(SLOT_CLASS, &RuntimeCancellation::default())
                .await
                .map_err(|_| "job admission cancelled".to_string())?;
            Ok(Box::new(slot) as JobPermit)
        })
    }

    fn handle(&self, job: Job, permit: JobPermit) -> JobFuture {
        let profile_id = self.profile_id.clone();
        let live = Arc::clone(&self.live);
        let work = Arc::clone(&self.work);
        let emit = Arc::clone(&self.emit);
        Box::pin(async move {
            let slot = permit
                .downcast::<JobSlot>()
                .map_err(|_| "job started without a resource slot".to_string())?;
            // An hour of work must not hold up an import waiting for the slot.
            let slot = Arc::new(Mutex::new(slot.yielding_to_peers()));
            let request = TitleRequest::parse(&job.payload)?;
            let snapshot = AiTitleJob::new(job.id, &profile_id, &request, JobState::Running);
            emit(&snapshot);
            let stop = live.start(snapshot);
            let ctx = Arc::new(JobCtx {
                id: job.id,
                request,
                stop,
                slot,
                report: Reporter {
                    id: job.id,
                    live: Arc::clone(&live),
                    emit: Arc::clone(&emit),
                },
            });
            let result = run(work.as_ref(), Arc::clone(&ctx)).await;
            if let Some(mut last) = live.finish(job.id) {
                last.state = match &result {
                    Ok(()) => JobState::Done,
                    Err(e) if e == CANCELLED => JobState::Cancelled,
                    Err(_) => JobState::Failed,
                };
                last.stage = None;
                last.wait_reason = None;
                last.error = result.as_ref().err().filter(|e| *e != CANCELLED).cloned();
                emit(&last);
            }
            result
        })
    }
}

/// The job's stages, in dependency order. `Err(CANCELLED)` when stopped.
async fn run(work: &dyn TitleWork, ctx: Arc<JobCtx>) -> Result<(), String> {
    let mut transcript_id = None;
    for stage in stages(&ctx.request.services) {
        if ctx.stop.is_cancelled() {
            return Err(CANCELLED.into());
        }
        ctx.report.stage(stage);
        match stage {
            Stage::Transcribe => match work.transcribe(Arc::clone(&ctx)).await? {
                Transcribed::Complete { transcript_id: id } => transcript_id = id,
                Transcribed::Stopped => return Err(CANCELLED.into()),
            },
            Stage::Translate => {
                // A title with no speech has nothing to translate.
                let Some(id) = transcript_id else { continue };
                if work.translate(Arc::clone(&ctx), id).await? == TranslateOutcome::Stopped {
                    return Err(CANCELLED.into());
                }
            }
        }
    }
    Ok(())
}

/// The real stages: the caption session loop in title mode and the cached
/// translator.
pub struct AppTitleWork {
    pub app: tauri::AppHandle,
    pub profile_id: String,
    pub pool: Arc<SqlitePool>,
    pub runtime: Arc<ModelRuntimeManager>,
    pub writers: Arc<TranscriptWriters>,
    pub app_data: PathBuf,
}

impl TitleWork for AppTitleWork {
    fn transcribe(&self, job: Arc<JobCtx>) -> WorkFuture<Transcribed> {
        let app = self.app.clone();
        let profile_id = self.profile_id.clone();
        let pool = Arc::clone(&self.pool);
        let runtime = Arc::clone(&self.runtime);
        let writers = Arc::clone(&self.writers);
        let app_data = self.app_data.clone();
        Box::pin(async move {
            let request = &job.request;
            let track = request.audio_track.unwrap_or(0) as i64;
            let resolved = PlaybackRepository::new(&pool)
                .resolve_stream_url(&request.media_kind, request.media_id)
                .await
                .map_err(|_| "This title is no longer in the library".to_string())?;
            let key = content_key(&resolved.upstream_url);
            let stored = || async {
                TranscriptRepository::new(&pool)
                    .get_for_media_track(&key, &request.media_kind, request.media_id, track)
                    .await
                    .map_err(|e| e.to_string())
            };
            if let Some(existing) = stored().await? {
                if TranscriptRepository::new(&pool)
                    .is_complete(existing.id)
                    .await
                    .map_err(|e| e.to_string())?
                {
                    return Ok(Transcribed::Complete {
                        transcript_id: Some(existing.id),
                    });
                }
            }
            // Knowing the end lets the loop stop there; without it, decoded
            // end-of-stream evidence ends it, as for a player.
            let duration = nova_media::probe_stream(&resolved.upstream_url, PROBE_DEADLINE)
                .await
                .ok()
                .and_then(|p| p.duration_sec)
                .filter(|d| d.is_finite() && *d > 0.0);
            job.report.duration(duration);
            let (report, paused) = (job.report.clone(), job.report.clone());
            let ctx = StartCtx {
                session_id: format!("title-job-{}", job.id),
                profile_id,
                app,
                pool: Arc::clone(&pool),
                media_kind: request.media_kind.clone(),
                media_id: request.media_id,
                from_sec: 0.0,
                duration_sec: duration,
                audio_track: request.audio_track,
                track_lang: request.track_lang.clone(),
                models_dir: app_data.join("models").join("whisper"),
                model_root: app_data.clone(),
                runtime,
                transcripts_dir: app_data.join("transcripts"),
                ident: SessionIdent::default(),
                writers,
                title: Some(TitleRun {
                    progress: Box::new(move |covered| report.covered(covered)),
                    slot: Arc::clone(&job.slot),
                    paused: Box::new(move |reason| paused.paused(reason)),
                }),
            };
            match transcribe_title(ctx, &job.stop).await? {
                TitleOutcome::Stopped => Ok(Transcribed::Stopped),
                TitleOutcome::Complete => Ok(Transcribed::Complete {
                    transcript_id: stored().await?.map(|t| t.id),
                }),
            }
        })
    }

    fn translate(&self, job: Arc<JobCtx>, transcript_id: i64) -> WorkFuture<TranslateOutcome> {
        let pool = Arc::clone(&self.pool);
        let runtime = Arc::clone(&self.runtime);
        let root = Arc::new(self.app_data.clone());
        Box::pin(async move {
            let target = job
                .request
                .target_lang
                .clone()
                .ok_or("Choose English, French or Arabic")?;
            let translate = |lines, source: String| {
                let (runtime, root, pool, job) = (
                    Arc::clone(&runtime),
                    Arc::clone(&root),
                    Arc::clone(&pool),
                    Arc::clone(&job),
                );
                let target = target.clone();
                async move {
                    let ctx = TranslateContext {
                        runtime: &runtime,
                        root: &root,
                        pool: &pool,
                        cancel: &job.stop,
                        due: None,
                        class: WorkClass::Explicit,
                    };
                    translate_lines(&ctx, lines, &source, &target).await
                }
            };
            let checkpoint = || {
                let job = Arc::clone(&job);
                async move {
                    let report = job.report.clone();
                    job.slot
                        .lock()
                        .await
                        .checkpoint_reporting(&job.stop, &move |reason| report.paused(reason))
                        .await
                        .is_ok()
                }
            };
            let report = job.report.clone();
            title_translation::run(
                &pool,
                transcript_id,
                &job.stop,
                nova_engine::retry::Backoff::stage(),
                translate,
                checkpoint,
                move |done, total| report.translated(done, total),
            )
            .await
            .map_err(|e| e.message().to_string())
        })
    }
}

/// Queue `request`, or return the job already queued or running for it.
/// Returns the job id and whether it already existed.
pub async fn submit(
    pool: &SqlitePool,
    queue: &Arc<JobQueue>,
    request: TitleRequest,
) -> Result<(i64, bool), String> {
    let request = request.normalized()?;
    let payload = request.payload();
    let repo = JobRepository::new(pool);
    if let Some(id) = repo
        .active_id(KIND, &payload)
        .await
        .map_err(|e| e.to_string())?
    {
        return Ok((id, true));
    }
    let (id, inserted) = repo
        .enqueue_unique(KIND, &payload, PRIORITY)
        .await
        .map_err(|e| e.to_string())?;
    queue.kick();
    Ok((id, !inserted))
}

/// Cancel job `id`: a queued job is removed, a running one stops at its next
/// window or batch (recorded as cancelled). `false` if it had finished.
pub async fn cancel(pool: &SqlitePool, live: &TitleLive, id: i64) -> Result<bool, String> {
    let repo = JobRepository::new(pool);
    if repo
        .delete_queued_id(KIND, id)
        .await
        .map_err(|e| e.to_string())?
        > 0
    {
        return Ok(true);
    }
    // Claimed rows are `running`; one may not have reached the handler yet.
    let claimed = repo
        .list_recent(KIND, LISTED)
        .await
        .map_err(|e| e.to_string())?
        .iter()
        .any(|r| r.id == id && r.state == "running");
    Ok(live.cancel(id, claimed))
}

/// The profile's recent title jobs, newest first; running ones with their
/// live progress.
pub async fn list(
    pool: &SqlitePool,
    live: &TitleLive,
    profile_id: &str,
) -> Result<Vec<AiTitleJob>, String> {
    let records = JobRepository::new(pool)
        .list_recent(KIND, LISTED)
        .await
        .map_err(|e| e.to_string())?;
    Ok(records
        .iter()
        .filter_map(|r| {
            live.snapshot(r.id)
                .or_else(|| AiTitleJob::from_record(profile_id, r))
        })
        .collect())
}

#[cfg(test)]
mod tests;
