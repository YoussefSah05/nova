//! The dub in the player, made while the title plays (D2 steps 5–6).
//!
//! Picking "Français (AI dub)" in the audio menu starts a dub session for the
//! title on the native player:
//!
//! - the HLS proxy serves the dub as an audio-only VOD playlist covering the
//!   whole title, which mpv adds as an audio track and switches to;
//! - a render loop dubs the title window by window (`nova_dub::window`) ahead of
//!   the playhead, from the stored transcript the caption session writes (it
//!   starts one when captions are off), and keeps each window on disk, so a
//!   title is dubbed once per audio track, language and voice;
//! - each 4 s segment is the dub where it is rendered and the original audio
//!   elsewhere. A segment the player reads ahead waits (up to [`MAX_HOLD`]) for
//!   its window, and is served as it stands once the playhead comes within
//!   [`NEAR_SEC`]: playback never waits on the dub.
//!
//! The dub runs in the Python dub worker, from the dub environment
//! ([`DubRuntime`]); without it no dub is offered.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};

use nova_dub::pipeline::{Route, Settings, SpeakerMethod};
use nova_dub::plan::{self, SourceLine};
use nova_dub::rendered::{self, Rendered};
use nova_dub::speakers::DEFAULT_THRESHOLD;
use nova_dub::window::{self, SpeakerBank, Title, Window};
use nova_dub::worker::Worker;
use nova_hls_proxy::{DubAudio, DubAudioSource, DubSegmentFuture, SessionRegistry};
use nova_media::pcm::{self, Pcm};
use nova_mpv_player::MpvEngine;
use nova_storage::TranscriptRepository;
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use sqlx::SqlitePool;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::Mutex;
use tokio::task::JoinHandle;

use crate::caption_session::CaptionSessionManager;
use crate::commands::translation::{language_base, translate_texts, TranslateContext};
use crate::model_runtime::{ModelRuntimeManager, RuntimeCancellation};
use crate::resource_policy::WorkClass;

/// The dub worker, written next to the environment that runs it.
const WORKER_SCRIPT: &str = include_str!("../resources/dub-worker/worker.py");
const SEPARATOR_MODEL: &str = "vocals_mel_band_roformer.ckpt";
/// The first window of a run (after a start or a seek), short so the dub is
/// heard soon.
const FIRST_WINDOW_SEC: f64 = 20.0;
/// Later windows.
const WINDOW_SEC: f64 = 60.0;
/// Nothing is rendered further than this ahead of the playhead.
const MAX_AHEAD_SEC: f64 = 240.0;
/// How far ahead of the playhead a run starts before any window has been
/// timed (the models load first).
const COLD_LEAD_SEC: f64 = 75.0;
/// Bounds on the lead once windows are timed.
const LEAD_RANGE: (f64, f64) = (20.0, 150.0);
/// Segments this close to the playhead are served at once, dubbed or not.
const NEAR_SEC: f64 = 6.0;
/// Longest a read-ahead segment waits for its window (mpv drops a read after
/// 60 s).
const MAX_HOLD: Duration = Duration::from_secs(40);
const POLL: Duration = Duration::from_millis(250);
const IDLE: Duration = Duration::from_secs(1);
const TICK: Duration = Duration::from_millis(250);
const WORKER_READY: Duration = Duration::from_secs(300);
const SEGMENT_DEADLINE: Duration = Duration::from_secs(30);
const LIMIT_DEADLINE: Duration = Duration::from_secs(120);
/// Lines before a window's start read with it, so the line plan merges a
/// sentence that began earlier the same way every time.
const LINE_LOOKBACK_SEC: f64 = 20.0;
const LINES_PER_READ: i64 = 100_000;
/// Gaps between transcribed windows smaller than this still count as covered.
const COVERAGE_SLACK_SEC: f64 = 0.25;
/// A caption session started for the dub is restarted at most this often.
const TRANSCRIBE_RETRY: Duration = Duration::from_secs(15);
/// Windows failing in a row before the session gives up.
const MAX_FAILURES: usize = 3;

/// The languages Nova dubs into, with their audio menu names.
pub const DUB_LANGUAGES: [(&str, &str); 3] = [
    ("fr", "Français (AI dub)"),
    ("ar", "العربية (AI dub)"),
    ("en", "English (AI dub)"),
];

/// The dub environment: a folder holding the dub worker's Python environment
/// (`envs/dub-worker`) and its model caches (`cache/hf`, `cache/separator`),
/// laid out as `tools/dub-bench/env.sh` makes it. `NOVA_DUB_ROOT` names it,
/// else `<app data>/dub`.
#[derive(Debug, Clone)]
pub struct DubRuntime {
    root: PathBuf,
}

impl DubRuntime {
    /// The dub folder, when the dub can run now (see `crate::dub_setup`).
    pub fn find(app_data: &Path) -> Option<Self> {
        crate::dub_setup::runtime(app_data)
    }

    pub fn at(root: PathBuf) -> Self {
        Self { root }
    }

    fn python(&self) -> PathBuf {
        self.root.join("envs/dub-worker/bin/python")
    }

    fn separator_dir(&self) -> PathBuf {
        self.root.join("cache/separator")
    }

    /// Where a title's dub tracks are kept.
    fn titles_dir(&self) -> PathBuf {
        self.root.join("titles")
    }

    pub(crate) async fn worker_command(&self) -> std::io::Result<tokio::process::Command> {
        let dir = self.root.join("worker");
        tokio::fs::create_dir_all(&dir).await?;
        let script = dir.join("worker.py");
        if tokio::fs::read_to_string(&script).await.ok().as_deref() != Some(WORKER_SCRIPT) {
            tokio::fs::write(&script, WORKER_SCRIPT).await?;
        }
        let cache = self.root.join("cache");
        let tmp = self.root.join("tmp");
        tokio::fs::create_dir_all(&tmp).await?;
        let mut command = tokio::process::Command::new(self.python());
        command
            .arg(&script)
            .env("HF_HOME", cache.join("hf"))
            .env("TORCH_HOME", cache.join("torch"))
            .env("XDG_CACHE_HOME", cache.join("xdg"))
            .env("TMPDIR", &tmp)
            .env("PYTORCH_ENABLE_MPS_FALLBACK", "1");
        // Moving HF_HOME moves where the login token is looked up too; keep the
        // user's own (gated models need it).
        if std::env::var_os("HF_TOKEN_PATH").is_none() {
            if let Some(home) = std::env::var_os("HOME") {
                command.env(
                    "HF_TOKEN_PATH",
                    PathBuf::from(home).join(".cache/huggingface/token"),
                );
            }
        }
        Ok(command)
    }
}

/// Where a dub session stands, for the player (`dub:progress`).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct DubStatus {
    pub lang: String,
    pub phase: DubPhase,
    /// Seconds dubbed from the playhead on, without a gap.
    pub dubbed_ahead_sec: f64,
    /// Seconds of the title dubbed so far.
    pub dubbed_sec: f64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub enum DubPhase {
    /// Loading the models.
    Starting,
    /// Waiting for the transcript to reach the next window.
    Waiting,
    Dubbing,
    /// Dubbed to the end of the title.
    Done,
    Failed,
}

/// One title's dub languages for the audio menu.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct DubLanguage {
    pub code: String,
    pub name: String,
}

/// State shared by the render loop, the playhead ticker and the proxy's segment
/// source.
struct Shared {
    rendered: Mutex<Rendered>,
    playhead_cs: AtomicU64,
    running: AtomicBool,
    status: StdMutex<DubStatus>,
}

impl Shared {
    fn playhead(&self) -> f64 {
        self.playhead_cs.load(Ordering::SeqCst) as f64 / 100.0
    }

    fn running(&self) -> bool {
        self.running.load(Ordering::SeqCst)
    }

    fn status(&self) -> DubStatus {
        self.status
            .lock()
            .map(|s| s.clone())
            .unwrap_or_else(|e| e.into_inner().clone())
    }

    fn set_phase(&self, phase: DubPhase, error: Option<String>) {
        if let Ok(mut status) = self.status.lock() {
            status.phase = phase;
            status.error = error;
        }
    }
}

/// What a session dubs.
pub struct DubRequest {
    pub profile_id: String,
    pub media_kind: String,
    pub media_id: i64,
    pub audio_track_index: Option<u32>,
    pub track_lang: Option<String>,
    pub lang: String,
    /// The native player session the dub track joins.
    pub player_token: String,
    pub duration_sec: f64,
}

struct ActiveDub {
    shared: Arc<Shared>,
    proxy_token: String,
    tasks: Vec<JoinHandle<()>>,
}

/// A dub worker started ahead of a dub, with the models a dub starts with loaded
/// (warm-up on intent, ADR 0014). A dub that starts adopts it.
enum Warm {
    Cold,
    Warming {
        root: PathBuf,
        tts: String,
    },
    Ready {
        root: PathBuf,
        tts: String,
        worker: Box<Worker>,
        /// Bumped on each use; the idle stop only ends the generation it saw.
        generation: u64,
    },
}

/// A warm worker nobody uses is stopped after this (memory is a budget).
pub const WARM_IDLE: Duration = Duration::from_secs(5 * 60);
/// What warm-up waits for the worker and its models, at most.
const WARM_DEADLINE: Duration = Duration::from_secs(600);

/// The one dub session of the native player.
pub struct DubSessions {
    active: Mutex<Option<ActiveDub>>,
    warm: Arc<Mutex<Warm>>,
    warm_changed: Arc<tokio::sync::Notify>,
    generation: Arc<AtomicU64>,
}

impl Default for DubSessions {
    fn default() -> Self {
        Self {
            active: Mutex::new(None),
            warm: Arc::new(Mutex::new(Warm::Cold)),
            warm_changed: Arc::new(tokio::sync::Notify::new()),
            generation: Arc::new(AtomicU64::new(0)),
        }
    }
}

impl DubSessions {
    pub fn new() -> Self {
        Self::default()
    }

    /// Start dubbing `request` and add its track to the player. Replaces any
    /// session already running.
    pub async fn start(
        &self,
        app: &AppHandle,
        request: DubRequest,
        pool: Arc<SqlitePool>,
        upstream_url: String,
        content_key: String,
    ) -> Result<String, String> {
        let state = app.state::<crate::state::AppState>();
        let app_data =
            crate::commands::transcription::app_data_dir(app).map_err(|e| format!("{e:?}"))?;
        let runtime = DubRuntime::find(&app_data).ok_or("The dub environment is not installed")?;
        let route = Route::vod(&request.lang).ok_or("Nova can't dub into this language")?;
        let parts = crate::dub_setup::installed_parts(&app_data);
        if !crate::dub_setup::voice_part(&request.lang).is_some_and(|p| parts.contains(&p)) {
            return Err("This language's voice is not installed (Settings → Models)".into());
        }
        // Line fitting only when its part is installed.
        let fit = parts.contains(&"fit");
        let warm = self.take_warm(&runtime.root, &route.model).await;
        let name = DUB_LANGUAGES
            .iter()
            .find(|(code, _)| *code == request.lang)
            .map(|(_, name)| *name)
            .ok_or("Nova can't dub into this language")?;
        if !(request.duration_sec.is_finite() && request.duration_sec > 0.0) {
            return Err("Only films and episodes can be dubbed".into());
        }
        self.stop(&state.hls_sessions).await;

        let track = request.audio_track_index.unwrap_or(0);
        let dir = runtime
            .titles_dir()
            .join(title_folder(&content_key, track))
            .join(format!("{}-{}", request.lang, route_folder(&route)));
        let rendered = Rendered::open(&dir.join("windows"))
            .await
            .map_err(|e| format!("dub cache: {e}"))?;
        let shared = Arc::new(Shared {
            rendered: Mutex::new(rendered),
            playhead_cs: AtomicU64::new(0),
            running: AtomicBool::new(true),
            status: StdMutex::new(DubStatus {
                lang: request.lang.clone(),
                phase: DubPhase::Starting,
                dubbed_ahead_sec: 0.0,
                dubbed_sec: 0.0,
                error: None,
            }),
        });
        let engine = Arc::clone(&state.mpv_engine);
        if let Ok(player) = engine.state(Some(&request.player_token)) {
            store_playhead(&shared, player.position_sec);
        }
        let source = Arc::new(SegmentSource {
            shared: Arc::clone(&shared),
            media: upstream_url.clone(),
            track,
        });
        let proxy_token = state
            .hls_sessions
            .dubs()
            .register(DubAudio {
                duration_sec: request.duration_sec,
                source,
            })
            .await;
        let url = format!(
            "http://127.0.0.1:{}{}",
            state.hls_proxy_port,
            nova_hls_proxy::dub_playlist_path(&proxy_token)
        );

        let ticker = tokio::spawn(tick(
            Arc::clone(&shared),
            engine.clone(),
            Arc::clone(&state.caption_sessions),
            request.player_token.clone(),
        ));
        let run = RunCtx {
            app: app.clone(),
            pool,
            runtime,
            model_runtime: Arc::clone(&state.model_runtime),
            model_root: app_data,
            request,
            route,
            upstream_url,
            content_key,
            work_dir: dir.join("work"),
            proxy_token: proxy_token.clone(),
            fit,
        };
        let player_token = run.request.player_token.clone();
        let lang = run.request.lang.clone();
        let renderer = tokio::spawn(render(run, Arc::clone(&shared), warm));
        *self.active.lock().await = Some(ActiveDub {
            shared,
            proxy_token,
            tasks: vec![ticker, renderer],
        });
        if let Err(e) = engine.add_audio_track(&player_token, &url, name, &lang) {
            self.stop(&state.hls_sessions).await;
            return Err(format!("the player could not add the dub: {e}"));
        }
        Ok(name.to_string())
    }

    /// Stop the session and the dub track's segments.
    pub async fn stop(&self, registry: &SessionRegistry) {
        let Some(active) = self.active.lock().await.take() else {
            return;
        };
        active.shared.running.store(false, Ordering::SeqCst);
        // Dropping the render task drops its worker, which ends the process.
        for task in active.tasks {
            task.abort();
        }
        registry.dubs().release(&active.proxy_token).await;
    }

    pub async fn status(&self) -> Option<DubStatus> {
        self.active.lock().await.as_ref().map(|a| a.shared.status())
    }

    /// Whether a warm worker is loaded and waiting.
    pub async fn is_warm(&self) -> bool {
        matches!(*self.warm.lock().await, Warm::Ready { .. })
    }

    /// Start the dub worker and load the models a dub into `lang` starts with,
    /// so starting it does not wait for them. Does nothing while a dub runs, when
    /// the dub is not set up, or when a worker for this voice is already warm (its
    /// idle stop is pushed back instead).
    pub async fn prewarm(&self, app_data: &Path, lang: Option<&str>) {
        if self
            .active
            .lock()
            .await
            .as_ref()
            .is_some_and(|a| a.shared.running())
        {
            return;
        }
        let Some(runtime) = DubRuntime::find(app_data) else {
            return;
        };
        let parts = crate::dub_setup::installed_parts(app_data);
        // Only a voice that is installed (a language without one isn't offered).
        let Some(route) = lang
            .filter(|l| crate::dub_setup::voice_part(l).is_some_and(|p| parts.contains(&p)))
            .and_then(Route::vod)
        else {
            return;
        };
        let mut warm = self.warm.lock().await;
        match &mut *warm {
            Warm::Warming { root, tts } if *root == runtime.root && *tts == route.model => return,
            Warm::Ready {
                root,
                tts,
                generation,
                ..
            } if *root == runtime.root && *tts == route.model => {
                *generation = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
                self.schedule_idle_stop(*generation);
                return;
            }
            _ => {}
        }
        // Another voice or folder: the old worker goes.
        if let Warm::Ready { worker, .. } = std::mem::replace(&mut *warm, Warm::Cold) {
            tokio::spawn(worker.shutdown(Duration::from_secs(5)));
        }
        *warm = Warm::Warming {
            root: runtime.root.clone(),
            tts: route.model.clone(),
        };
        drop(warm);

        let slot = Arc::clone(&self.warm);
        let changed = Arc::clone(&self.warm_changed);
        let generations = Arc::clone(&self.generation);
        let this_idle = IdleStop {
            slot: Arc::clone(&self.warm),
        };
        tokio::spawn(async move {
            let started = Instant::now();
            let result = tokio::time::timeout(WARM_DEADLINE, warm_worker(&runtime, &route)).await;
            let mut warm = slot.lock().await;
            // Adopted or replaced meanwhile: this worker is not wanted any more.
            let still_wanted = matches!(&*warm, Warm::Warming { root, tts }
                if *root == runtime.root && *tts == route.model);
            match result {
                Ok(Ok((worker, loaded))) if still_wanted => {
                    let generation = generations.fetch_add(1, Ordering::SeqCst) + 1;
                    tracing::info!(
                        seconds = started.elapsed().as_secs_f64(),
                        ?loaded,
                        "dub: worker warm"
                    );
                    *warm = Warm::Ready {
                        root: runtime.root.clone(),
                        tts: route.model.clone(),
                        worker: Box::new(worker),
                        generation,
                    };
                    this_idle.schedule(generation);
                }
                Ok(Ok((worker, _))) => {
                    tokio::spawn(worker.shutdown(Duration::from_secs(5)));
                }
                Ok(Err(error)) => {
                    tracing::warn!(%error, "dub: warm-up failed");
                    if still_wanted {
                        *warm = Warm::Cold;
                    }
                }
                Err(_) => {
                    tracing::warn!("dub: warm-up timed out");
                    if still_wanted {
                        *warm = Warm::Cold;
                    }
                }
            }
            drop(warm);
            changed.notify_waiters();
        });
    }

    fn schedule_idle_stop(&self, generation: u64) {
        IdleStop {
            slot: Arc::clone(&self.warm),
        }
        .schedule(generation);
    }

    /// Stop a warm worker (the dub folder changed, or the app is leaving).
    pub async fn cool(&self) {
        let old = std::mem::replace(&mut *self.warm.lock().await, Warm::Cold);
        if let Warm::Ready { worker, .. } = old {
            worker.shutdown(Duration::from_secs(5)).await;
        }
        self.warm_changed.notify_waiters();
    }

    /// The warm worker for this folder and voice, waiting for one that is still
    /// loading. Any other warm worker is stopped (a dub needs the memory).
    async fn take_warm(&self, root: &Path, tts: &str) -> Option<Worker> {
        loop {
            let changed = self.warm_changed.notified();
            tokio::pin!(changed);
            changed.as_mut().enable();
            let mut warm = self.warm.lock().await;
            match &*warm {
                Warm::Warming { root: r, tts: t } if r == root && t == tts => {
                    drop(warm);
                    if tokio::time::timeout(WARM_DEADLINE, changed).await.is_err() {
                        return None;
                    }
                }
                Warm::Ready {
                    root: r, tts: t, ..
                } if r == root && t == tts => {
                    let Warm::Ready { worker, .. } = std::mem::replace(&mut *warm, Warm::Cold)
                    else {
                        unreachable!()
                    };
                    tracing::info!("dub: adopting the warm worker");
                    return Some(*worker);
                }
                Warm::Ready { .. } => {
                    if let Warm::Ready { worker, .. } = std::mem::replace(&mut *warm, Warm::Cold) {
                        worker.shutdown(Duration::from_secs(5)).await;
                    }
                    return None;
                }
                Warm::Warming { .. } => {
                    // Another voice is loading; its result is dropped when it lands.
                    *warm = Warm::Cold;
                    return None;
                }
                Warm::Cold => return None,
            }
        }
    }
}

struct IdleStop {
    slot: Arc<Mutex<Warm>>,
}

impl IdleStop {
    fn schedule(self, generation: u64) {
        tokio::spawn(async move {
            tokio::time::sleep(WARM_IDLE).await;
            let mut warm = self.slot.lock().await;
            if matches!(&*warm, Warm::Ready { generation: g, .. } if *g == generation) {
                if let Warm::Ready { worker, .. } = std::mem::replace(&mut *warm, Warm::Cold) {
                    drop(warm);
                    tracing::info!("dub: warm worker idle, stopping it");
                    worker.shutdown(Duration::from_secs(10)).await;
                }
            }
        });
    }
}

/// Start a worker and load the separator, the diarizer, the speaker model and
/// the voice of `route`.
async fn warm_worker(runtime: &DubRuntime, route: &Route) -> Result<(Worker, Value), String> {
    let mut worker = start_worker(runtime).await?;
    let answer = worker
        .request(
            "warm",
            serde_json::json!({
                "separator": { "model": SEPARATOR_MODEL, "model_dir": runtime.separator_dir() },
                "scratch_dir": runtime.root.join("tmp"),
                "diarization": true,
                "speaker": true,
                "tts": { "model": route.model },
            }),
            WARM_DEADLINE,
        )
        .await;
    match answer {
        Ok(answer) => Ok((worker, answer.get("loaded").cloned().unwrap_or(Value::Null))),
        Err(error) => {
            worker.shutdown(Duration::from_secs(5)).await;
            Err(format!("dub worker: {error}"))
        }
    }
}

/// The languages a title can be dubbed into: none without the dub
/// environment, and not the audio track's own.
pub fn languages(app_data: &Path, track_lang: Option<&str>) -> Vec<DubLanguage> {
    let parts = crate::dub_setup::installed_parts(app_data);
    if !parts.contains(&crate::dub_setup::CORE) {
        return Vec::new();
    }
    let own = track_lang.and_then(language_base);
    DUB_LANGUAGES
        .iter()
        .filter(|(code, _)| own.as_deref() != Some(*code))
        // Only the languages whose voice is installed.
        .filter(|(code, _)| crate::dub_setup::voice_part(code).is_some_and(|p| parts.contains(&p)))
        .map(|(code, name)| DubLanguage {
            code: (*code).into(),
            name: (*name).into(),
        })
        .collect()
}

fn title_folder(content_key: &str, track: u32) -> String {
    let digest = Sha256::digest(content_key.as_bytes());
    let hex: String = digest[..8].iter().map(|b| format!("{b:02x}")).collect();
    format!("{hex}-a{track}")
}

fn route_folder(route: &Route) -> String {
    route
        .model
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect()
}

fn store_playhead(shared: &Shared, sec: f64) {
    if sec.is_finite() {
        shared
            .playhead_cs
            .store((sec.max(0.0) * 100.0) as u64, Ordering::SeqCst);
    }
}

/// Follow the player's playhead; keep a caption session the dub started moving
/// with it. Ends the session's work when the player moves to another title.
async fn tick(
    shared: Arc<Shared>,
    engine: Arc<MpvEngine>,
    captions: Arc<CaptionSessionManager>,
    player_token: String,
) {
    while shared.running() {
        match engine.state(Some(&player_token)) {
            Ok(player) if player.token.as_deref() == Some(player_token.as_str()) => {
                store_playhead(&shared, player.position_sec);
                captions.set_playhead(player.position_sec).await;
            }
            _ => {
                shared.running.store(false, Ordering::SeqCst);
                break;
            }
        }
        tokio::time::sleep(TICK).await;
    }
}

struct RunCtx {
    app: AppHandle,
    pool: Arc<SqlitePool>,
    runtime: DubRuntime,
    model_runtime: Arc<ModelRuntimeManager>,
    model_root: PathBuf,
    request: DubRequest,
    route: Route,
    upstream_url: String,
    content_key: String,
    work_dir: PathBuf,
    proxy_token: String,
    /// Shorten long translations (the line-fitting part is installed).
    fit: bool,
}

/// The render loop: one window at a time, ahead of the playhead.
async fn render(ctx: RunCtx, shared: Arc<Shared>, warm: Option<Worker>) {
    let result = render_loop(&ctx, &shared, warm).await;
    if let Err(error) = result {
        tracing::warn!(%error, "dub: session failed");
        shared.set_phase(DubPhase::Failed, Some(error));
    }
    shared.running.store(false, Ordering::SeqCst);
    emit(&ctx.app, &shared);
}

async fn render_loop(ctx: &RunCtx, shared: &Shared, warm: Option<Worker>) -> Result<(), String> {
    let request = &ctx.request;
    let duration = request.duration_sec;
    let track = request.audio_track_index.unwrap_or(0);
    let settings = Settings {
        separator_model: SEPARATOR_MODEL.into(),
        separator_dir: ctx.runtime.separator_dir(),
        speakers: SpeakerMethod::Diarize,
        speaker_threshold: DEFAULT_THRESHOLD,
        line_delivery: true,
    };
    let title = Title {
        media: OsStr::new(&ctx.upstream_url),
        track,
        media_end: duration,
        settings: &settings,
    };
    let session_started = Instant::now();
    let adopted = warm.is_some();
    let mut worker = match warm {
        Some(worker) => worker,
        None => start_worker(&ctx.runtime).await?,
    };
    let mut first_window = true;
    let mut bank = SpeakerBank::new(DEFAULT_THRESHOLD, &ctx.work_dir.join("bank"));
    let mut lead = COLD_LEAD_SEC;
    let mut failures = 0;
    let mut transcribe_asked: Option<Instant> = None;
    update_coverage(shared).await;
    emit(&ctx.app, shared);

    while shared.running() {
        let playhead = shared.playhead();
        let chain = {
            let rendered = shared.rendered.lock().await;
            chain_end(&rendered.windows(), playhead, lead)
        };
        if chain.is_some_and(|end| end >= duration - 1e-3) {
            shared.set_phase(DubPhase::Done, None);
            update_coverage(shared).await;
            emit(&ctx.app, shared);
            tokio::time::sleep(IDLE).await;
            continue;
        }
        let wanted_from = chain.unwrap_or((playhead + lead).min(duration));
        if wanted_from > playhead + MAX_AHEAD_SEC {
            tokio::time::sleep(IDLE).await;
            continue;
        }

        // The transcript, as far as it is known past the window's start.
        let Some((lines, known_until, source_lang)) = read_lines(ctx, wanted_from, duration).await
        else {
            ensure_transcribing(ctx, playhead, &mut transcribe_asked).await;
            wait(ctx, shared).await;
            continue;
        };
        if source_lang == request.lang {
            return Err("This audio is already in that language".into());
        }
        let from = match chain {
            Some(end) => end,
            None => window::start_for(&lines, wanted_from, duration),
        };
        let target = if chain.is_some() {
            WINDOW_SEC
        } else {
            FIRST_WINDOW_SEC
        };
        let Some(mut next) = window::next_window(&lines, from, target, duration, known_until)
        else {
            ensure_transcribing(ctx, playhead, &mut transcribe_asked).await;
            wait(ctx, shared).await;
            continue;
        };
        // Never over a window already made (after a seek back).
        if let Some(after) = shared.rendered.lock().await.next_after(next.from) {
            if after.from < next.to {
                next.to = after.from;
            }
        }

        shared.set_phase(DubPhase::Dubbing, None);
        emit(&ctx.app, shared);
        let started = Instant::now();
        match dub_one(
            ctx,
            shared,
            &mut worker,
            &title,
            next,
            &lines,
            &source_lang,
            &mut bank,
        )
        .await
        {
            Ok(()) => {
                failures = 0;
                // The next run starts as far ahead as a window takes, with room.
                let took = started.elapsed().as_secs_f64();
                lead = (took * 1.3).clamp(LEAD_RANGE.0, LEAD_RANGE.1);
                tracing::info!(
                    from = next.from,
                    to = next.to,
                    took_sec = took,
                    playhead = shared.playhead(),
                    "dub: window ready"
                );
                if first_window {
                    first_window = false;
                    // The warm-up gate: time from start to the first dubbed window.
                    tracing::info!(
                        warm = adopted,
                        seconds = session_started.elapsed().as_secs_f64(),
                        "dub: first window"
                    );
                }
            }
            Err(error) => {
                failures += 1;
                tracing::warn!(%error, from = next.from, to = next.to, "dub: window failed");
                if failures >= MAX_FAILURES {
                    return Err(error);
                }
                // A worker that died is started again.
                worker.shutdown(Duration::from_secs(5)).await;
                worker = start_worker(&ctx.runtime).await?;
            }
        }
        update_coverage(shared).await;
        emit(&ctx.app, shared);
    }
    worker.shutdown(Duration::from_secs(10)).await;
    Ok(())
}

async fn start_worker(runtime: &DubRuntime) -> Result<Worker, String> {
    let command = runtime
        .worker_command()
        .await
        .map_err(|e| format!("dub worker: {e}"))?;
    Worker::start(command, WORKER_READY)
        .await
        .map_err(|e| format!("dub worker: {e}"))
}

async fn wait(ctx: &RunCtx, shared: &Shared) {
    if shared.status().phase != DubPhase::Waiting {
        shared.set_phase(DubPhase::Waiting, None);
        emit(&ctx.app, shared);
    }
    tokio::time::sleep(IDLE).await;
}

/// Where the dubbed stretch holding the playhead ends: from the window holding
/// it (or starting within `lead` of it), through every window touching the next.
fn chain_end(windows: &[Window], playhead: f64, lead: f64) -> Option<f64> {
    let first = windows
        .iter()
        .position(|w| w.from <= playhead && playhead < w.to)
        .or_else(|| {
            windows
                .iter()
                .position(|w| w.from > playhead && w.from <= playhead + lead)
        })?;
    let mut end = windows[first].to;
    for w in &windows[first + 1..] {
        if (w.from - end).abs() > 1e-3 {
            break;
        }
        end = w.to;
    }
    Some(end)
}

/// The dub line plan around `from`, the transcript's known end and language;
/// `None` while the transcript has not reached `from`.
async fn read_lines(
    ctx: &RunCtx,
    from: f64,
    duration: f64,
) -> Option<(Vec<plan::Line>, f64, String)> {
    let track = i64::from(ctx.request.audio_track_index.unwrap_or(0));
    let repo = TranscriptRepository::new(&ctx.pool);
    let transcript = repo
        .get_for_media_track(
            &ctx.content_key,
            &ctx.request.media_kind,
            ctx.request.media_id,
            track,
        )
        .await
        .ok()
        .flatten()?;
    let language = repo
        .language(transcript.id)
        .await
        .ok()
        .and_then(|l| language_base(&l))?;
    let known_until = if repo.is_complete(transcript.id).await.unwrap_or(false) {
        duration
    } else {
        let windows = repo.covered_windows(transcript.id).await.ok()?;
        covered_from(&windows, from)?
    };
    let segments = repo
        .segments_overlapping(
            transcript.id,
            (from - LINE_LOOKBACK_SEC).max(0.0),
            known_until,
            LINES_PER_READ,
        )
        .await
        .ok()?;
    let source: Vec<SourceLine> = segments
        .into_iter()
        .map(|s| SourceLine {
            start: s.start_sec,
            end: s.end_sec,
            text: s.text,
        })
        .collect();
    Some((plan::lines(&source, duration), known_until, language))
}

/// The end of the transcribed stretch holding `from`, when one does.
fn covered_from(windows: &[(f64, f64)], from: f64) -> Option<f64> {
    let mut spans = windows.to_vec();
    spans.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut end: Option<f64> = None;
    for (start, stop) in spans {
        match end {
            None if start <= from + COVERAGE_SLACK_SEC && stop > from => end = Some(stop),
            Some(e) if start <= e + COVERAGE_SLACK_SEC => end = Some(e.max(stop)),
            Some(_) => break,
            None => {}
        }
    }
    end
}

/// Start transcribing the title from the playhead when nothing is (captions
/// off), at most every [`TRANSCRIBE_RETRY`].
async fn ensure_transcribing(ctx: &RunCtx, playhead: f64, asked: &mut Option<Instant>) {
    let request = &ctx.request;
    let state = ctx.app.state::<crate::state::AppState>();
    let track = i64::from(request.audio_track_index.unwrap_or(0));
    if state
        .caption_sessions
        .is_transcribing(
            &request.profile_id,
            &request.media_kind,
            request.media_id,
            track,
        )
        .await
        || asked.is_some_and(|at| at.elapsed() < TRANSCRIBE_RETRY)
    {
        return;
    }
    *asked = Some(Instant::now());
    let target = crate::commands::transcription::CaptionTarget {
        session_id: format!("dub-{}", ctx.proxy_token),
        profile_id: request.profile_id.clone(),
        media_kind: request.media_kind.clone(),
        media_id: request.media_id,
        from_sec: playhead,
        duration_sec: Some(request.duration_sec),
        audio_track_index: request.audio_track_index,
        track_lang: request.track_lang.clone(),
    };
    match crate::commands::transcription::start_ctx(target, &state, &ctx.app).await {
        Ok(start) => {
            tracing::info!(from = playhead, "dub: transcribing the title for the dub");
            state.caption_sessions.start(start).await;
        }
        Err(e) => tracing::warn!(error = ?e, "dub: could not start transcribing"),
    }
}

/// Translate, dub, limit and store one window.
#[allow(clippy::too_many_arguments)]
async fn dub_one(
    ctx: &RunCtx,
    shared: &Shared,
    worker: &mut Worker,
    title: &Title<'_>,
    next: Window,
    lines: &[plan::Line],
    source_lang: &str,
    bank: &mut SpeakerBank,
) -> Result<(), String> {
    let inside = window::lines_in(lines, next);
    let translations = if inside.is_empty() {
        Vec::new()
    } else {
        let cancel = RuntimeCancellation::default();
        let translate = TranslateContext {
            runtime: &ctx.model_runtime,
            root: &ctx.model_root,
            pool: &ctx.pool,
            cancel: &cancel,
            due: None,
            class: WorkClass::Realtime,
        };
        let texts = inside.iter().map(|l| l.text.clone()).collect();
        translate_texts(&translate, texts, source_lang, &ctx.request.lang)
            .await
            .map_err(|e| format!("translation: {e:?}"))?
            .into_iter()
            .map(Some)
            .collect()
    };
    let work = ctx
        .work_dir
        .join(format!("{}", (next.from * 1000.0).round() as u64));
    let done = window::dub_window(
        worker,
        title,
        next,
        &inside,
        &translations,
        &ctx.request.lang,
        &ctx.route,
        ctx.fit,
        bank,
        &work,
    )
    .await
    .map_err(|e| e.to_string())?;
    let limited = pcm::limit(&done.track, LIMIT_DEADLINE)
        .await
        .map_err(|e| e.to_string())?;
    shared
        .rendered
        .lock()
        .await
        .store(next, &limited)
        .await
        .map_err(|e| e.to_string())?;
    // The takes and stems are only needed while the window is made.
    let _ = tokio::fs::remove_dir_all(&work).await;
    Ok(())
}

async fn update_coverage(shared: &Shared) {
    let windows = shared.rendered.lock().await.windows();
    let playhead = shared.playhead();
    let dubbed: f64 = windows.iter().map(Window::seconds).sum();
    let ahead = chain_end(&windows, playhead, 0.0).map_or(0.0, |end| (end - playhead).max(0.0));
    if let Ok(mut status) = shared.status.lock() {
        status.dubbed_sec = dubbed;
        status.dubbed_ahead_sec = ahead;
    }
}

fn emit(app: &AppHandle, shared: &Shared) {
    let _ = app.emit("dub:progress", shared.status());
}

/// The proxy's source for the dub track's segments.
struct SegmentSource {
    shared: Arc<Shared>,
    media: String,
    track: u32,
}

impl DubAudioSource for SegmentSource {
    fn segment(&self, from_sec: f64, to_sec: f64) -> DubSegmentFuture {
        let shared = Arc::clone(&self.shared);
        let media = self.media.clone();
        let track = self.track;
        Box::pin(async move {
            let held = Instant::now();
            loop {
                let gaps = shared.rendered.lock().await.gaps(from_sec, to_sec);
                if gaps.is_empty()
                    || !shared.running()
                    || from_sec - shared.playhead() <= NEAR_SEC
                    || held.elapsed() >= MAX_HOLD
                {
                    break;
                }
                tokio::time::sleep(POLL).await;
            }
            let (mut audio, gaps) = {
                let rendered = shared.rendered.lock().await;
                let audio = rendered.read(from_sec, to_sec).await.ok()?;
                (audio, rendered.gaps(from_sec, to_sec))
            };
            for (a, b) in gaps {
                let original = pcm::decode_span(
                    OsStr::new(&media),
                    track,
                    a,
                    b - a,
                    rendered::RATE,
                    rendered::CHANNELS,
                    SEGMENT_DEADLINE,
                )
                .await
                .ok()?;
                splice(&mut audio, &original, from_sec, a);
            }
            pcm::hls_pcm_segment(&audio, from_sec, SEGMENT_DEADLINE)
                .await
                .ok()
        })
    }
}

/// Copy `part` (starting at `part_sec`) into `into` (starting at `into_sec`).
fn splice(into: &mut Pcm, part: &Pcm, into_sec: f64, part_sec: f64) {
    let rate = f64::from(into.rate);
    let channels = into.channels as usize;
    let at = ((part_sec * rate).round() as usize)
        .saturating_sub((into_sec * rate).round() as usize)
        * channels;
    if at >= into.samples.len() {
        return;
    }
    let count = part.samples.len().min(into.samples.len() - at);
    into.samples[at..at + count].copy_from_slice(&part.samples[..count]);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn w(from: f64, to: f64) -> Window {
        Window { from, to }
    }

    #[test]
    fn the_dubbed_stretch_runs_through_touching_windows() {
        let windows = [w(0.0, 20.0), w(20.0, 80.0), w(100.0, 160.0)];
        assert_eq!(chain_end(&windows, 10.0, 30.0), Some(80.0));
        // In a gap, a window starting within the lead counts.
        assert_eq!(chain_end(&windows, 85.0, 30.0), Some(160.0));
        assert_eq!(chain_end(&windows, 85.0, 5.0), None);
        assert_eq!(chain_end(&windows, 170.0, 30.0), None);
    }

    #[test]
    fn coverage_runs_from_the_window_holding_the_start() {
        let windows = [(30.0, 57.0), (0.0, 30.1), (57.1, 84.0), (90.0, 120.0)];
        assert_eq!(covered_from(&windows, 10.0), Some(84.0));
        assert_eq!(covered_from(&windows, 95.0), Some(120.0));
        assert_eq!(covered_from(&windows, 86.0), None);
    }

    #[test]
    fn original_audio_fills_its_gap_in_place() {
        let mut into = Pcm::silent(4, 2, 8);
        let part = Pcm {
            samples: vec![1.0; 4],
            rate: 4,
            channels: 2,
        };
        splice(&mut into, &part, 10.0, 10.5);
        assert_eq!(
            into.samples,
            [0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 1.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]
        );
    }

    #[test]
    fn a_title_keeps_one_folder_per_audio_track() {
        assert_ne!(title_folder("a", 0), title_folder("a", 1));
        assert_eq!(title_folder("a", 0), title_folder("a", 0));
        assert_eq!(
            route_folder(&Route::vod("fr").unwrap()),
            "mlx_community_OmniVoice_bfloat16"
        );
    }

    #[test]
    fn no_languages_without_the_dub_environment() {
        let dir = tempfile::tempdir().unwrap();
        // Unless NOVA_DUB_ROOT names one on this machine.
        if std::env::var_os("NOVA_DUB_ROOT").is_none() {
            assert!(languages(dir.path(), Some("en")).is_empty());
        }
    }
}
