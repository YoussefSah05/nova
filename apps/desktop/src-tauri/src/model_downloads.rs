//! One download queue for every model Nova installs (Settings → Models).
//!
//! The user picks models; they download one at a time, each with its own
//! progress, speed and time left, published as a whole-queue snapshot on
//! `models:queue` (and readable with `model_download_queue`, so a page opened
//! later sees the same). Any item can be cancelled; a cancelled or failed item
//! resumes from what is already on disk when it is queued again.
//!
//! The queue drives the installers that already exist: pinned-file models
//! (translation, caption timing) through `model_install`, Whisper through
//! `nova_transcribe::ensure_model`, the catalog embedding model through its
//! own loader, and the AI dub's parts through `dub_setup::install_part`.
//! Model installs run under the model runtime's lock, as before.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::dub_setup;
use crate::model_install::{install_pinned_cancellable, pending_bytes, InstallError};
use crate::model_registry::{bundled_manifest, internal_library};
use crate::state::AppState;

pub const EVENT: &str = "models:queue";
/// Events are throttled to this, except state changes (always sent).
const EMIT_EVERY: Duration = Duration::from_millis(250);
/// The catalog embedding model (installed by its own loader).
pub const EMBEDDING_ID: &str = "multilingual-e5-small";
pub const DUB_PREFIX: &str = "dub:";
/// A progress detail meaning "these bytes were already on disk": the speed
/// restarts from them instead of counting them as downloaded just now.
const RESUMED: &str = "\u{1}resumed";
const RESUMED_THRESHOLD: u64 = 16 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub enum DownloadState {
    Queued,
    Downloading,
    Done,
    Failed,
    Cancelled,
}

/// One model in the queue, as the catalog and the indicators show it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct DownloadItem {
    /// The catalog id (a manifest model id, or `dub:<part>`).
    pub id: String,
    pub name: String,
    pub state: DownloadState,
    #[cfg_attr(test, ts(type = "number"))]
    pub downloaded_bytes: u64,
    /// Unknown for installers that don't say (the embedding model's loader).
    #[cfg_attr(test, ts(type = "number | null"))]
    pub total_bytes: Option<u64>,
    pub bytes_per_sec: Option<f64>,
    pub eta_sec: Option<f64>,
    /// What it is working on ("Building the Python environment", a file name).
    pub detail: Option<String>,
    pub error: Option<String>,
    /// A gated model's page, when the Hugging Face login lacks access.
    pub gated_url: Option<String>,
    /// False when the installer can't stop midway (it then finishes).
    pub cancellable: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct DownloadQueueSnapshot {
    pub items: Vec<DownloadItem>,
}

#[derive(Debug, Clone, PartialEq)]
enum Kind {
    Pinned,
    Whisper,
    Embedding,
    DubPart { part: String, root: PathBuf },
}

struct Entry {
    item: DownloadItem,
    kind: Kind,
    cancel: Arc<AtomicBool>,
    rate: Rate,
}

/// Download speed, smoothed over samples at least half a second apart.
#[derive(Default)]
struct Rate {
    last: Option<(Instant, u64)>,
    smoothed: Option<f64>,
}

impl Rate {
    /// Restart the measurement from `bytes` (they were not downloaded just now).
    fn rebase(&mut self, at: Instant, bytes: u64) -> Option<f64> {
        self.last = Some((at, bytes));
        self.smoothed
    }

    fn sample(&mut self, at: Instant, bytes: u64) -> Option<f64> {
        match self.last {
            None => self.last = Some((at, bytes)),
            Some((then, before)) => {
                let dt = at.duration_since(then).as_secs_f64();
                if dt >= 0.5 {
                    let now = bytes.saturating_sub(before) as f64 / dt;
                    self.smoothed = Some(match self.smoothed {
                        Some(s) => 0.3 * now + 0.7 * s,
                        None => now,
                    });
                    self.last = Some((at, bytes));
                }
            }
        }
        self.smoothed
    }
}

/// The queue: entries in order, and whether its worker is running.
#[derive(Default)]
pub struct DownloadQueue {
    entries: StdMutex<Vec<Entry>>,
    running: AtomicBool,
    last_emit: StdMutex<Option<Instant>>,
}

fn lock<T>(m: &StdMutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl DownloadQueue {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn snapshot(&self) -> DownloadQueueSnapshot {
        DownloadQueueSnapshot {
            items: lock(&self.entries).iter().map(|e| e.item.clone()).collect(),
        }
    }

    /// A dub part is queued or downloading (the dub folder is busy).
    pub fn dub_busy(&self) -> bool {
        lock(&self.entries).iter().any(|e| {
            matches!(e.kind, Kind::DubPart { .. })
                && matches!(
                    e.item.state,
                    DownloadState::Queued | DownloadState::Downloading
                )
        })
    }

    fn emit(&self, app: &AppHandle, force: bool) {
        {
            let mut last = lock(&self.last_emit);
            let now = Instant::now();
            if !force && last.is_some_and(|t| now.duration_since(t) < EMIT_EVERY) {
                return;
            }
            *last = Some(now);
        }
        let _ = app.emit(EVENT, self.snapshot());
    }

    /// Queue `ids` (catalog ids). A dub part needs a dub folder: the one in use,
    /// or `dub_parent` (where to make one). A dub voice or line fitting brings
    /// the dub core with it when the core is not installed. Ids already queued
    /// or downloading are left as they are; finished ones are queued again.
    pub fn enqueue(
        self: &Arc<Self>,
        app: &AppHandle,
        ids: &[String],
        dub_parent: Option<PathBuf>,
    ) -> Result<(), String> {
        let app_data = crate::commands::transcription::app_data_dir(app)
            .map_err(|e| e.message().to_string())?;
        let mut wanted: Vec<(String, String, Kind, bool)> = Vec::new();
        for id in ids {
            let (name, kind, cancellable) = resolve_kind(&app_data, id, dub_parent.as_deref())?;
            if let Kind::DubPart { part, root } = &kind {
                let core_id = format!("{DUB_PREFIX}{}", dub_setup::CORE);
                let core_there = dub_setup::Manifest::bundled()
                    .parts_on_disk(root)
                    .contains(&dub_setup::CORE);
                if part != dub_setup::CORE
                    && !core_there
                    && !ids.contains(&core_id)
                    && !wanted.iter().any(|(w, ..)| *w == core_id)
                {
                    let (core_name, core_kind, _) = resolve_kind(&app_data, &core_id, Some(root))?;
                    wanted.push((core_id, core_name, core_kind, true));
                }
            }
            wanted.push((id.clone(), name, kind, cancellable));
        }
        // The core goes before the parts that need it.
        wanted.sort_by_key(|(id, ..)| *id != format!("{DUB_PREFIX}{}", dub_setup::CORE));
        {
            let mut entries = lock(&self.entries);
            for (id, name, kind, cancellable) in wanted {
                if let Some(at) = entries.iter().position(|e| e.item.id == id) {
                    if matches!(
                        entries[at].item.state,
                        DownloadState::Queued | DownloadState::Downloading
                    ) {
                        continue;
                    }
                    entries.remove(at);
                }
                entries.push(Entry {
                    item: DownloadItem {
                        id,
                        name,
                        state: DownloadState::Queued,
                        downloaded_bytes: 0,
                        total_bytes: None,
                        bytes_per_sec: None,
                        eta_sec: None,
                        detail: None,
                        error: None,
                        gated_url: None,
                        cancellable,
                    },
                    kind,
                    cancel: Arc::new(AtomicBool::new(false)),
                    rate: Rate::default(),
                });
            }
        }
        self.emit(app, true);
        if !self.running.swap(true, Ordering::SeqCst) {
            let this = Arc::clone(self);
            let app = app.clone();
            tauri::async_runtime::spawn(async move { this.work(app).await });
        }
        Ok(())
    }

    /// Stop `id`: a queued item leaves the queue; a downloading one stops and
    /// keeps what it has (queue it again to resume).
    pub fn cancel(&self, app: &AppHandle, id: &str) {
        {
            let mut entries = lock(&self.entries);
            if let Some(at) = entries.iter().position(|e| e.item.id == id) {
                match entries[at].item.state {
                    DownloadState::Queued => {
                        entries[at].item.state = DownloadState::Cancelled;
                    }
                    DownloadState::Downloading => entries[at].cancel.store(true, Ordering::SeqCst),
                    _ => {}
                }
            }
        }
        self.emit(app, true);
    }

    /// Forget finished, failed and cancelled items.
    pub fn clear_finished(&self, app: &AppHandle) {
        lock(&self.entries).retain(|e| {
            matches!(
                e.item.state,
                DownloadState::Queued | DownloadState::Downloading
            )
        });
        self.emit(app, true);
    }

    async fn work(self: Arc<Self>, app: AppHandle) {
        loop {
            let next = {
                let mut entries = lock(&self.entries);
                let found = entries
                    .iter_mut()
                    .find(|e| e.item.state == DownloadState::Queued);
                match found {
                    Some(entry) => {
                        entry.item.state = DownloadState::Downloading;
                        entry.item.error = None;
                        entry.item.gated_url = None;
                        Some((
                            entry.item.id.clone(),
                            entry.kind.clone(),
                            Arc::clone(&entry.cancel),
                        ))
                    }
                    None => {
                        self.running.store(false, Ordering::SeqCst);
                        None
                    }
                }
            };
            let Some((id, kind, cancel)) = next else {
                return;
            };
            self.emit(&app, true);
            let report: dub_setup::Report = {
                let this = Arc::clone(&self);
                let app = app.clone();
                let id = id.clone();
                Arc::new(move |done: u64, total: u64, detail: &str| {
                    this.progress(&app, &id, done, (total > 0).then_some(total), detail);
                })
            };
            let result = run(&app, &id, &kind, Arc::clone(&cancel), report).await;
            {
                let mut entries = lock(&self.entries);
                if let Some(entry) = entries.iter_mut().find(|e| e.item.id == id) {
                    entry.item.bytes_per_sec = None;
                    entry.item.eta_sec = None;
                    match result {
                        Ok(()) => {
                            entry.item.state = DownloadState::Done;
                            entry.item.detail = None;
                            if let Some(total) = entry.item.total_bytes {
                                entry.item.downloaded_bytes = total;
                            }
                        }
                        Err(Failure::Cancelled) => entry.item.state = DownloadState::Cancelled,
                        Err(Failure::Gated(url)) => {
                            entry.item.state = DownloadState::Failed;
                            entry.item.error = Some(
                                "This model needs a Hugging Face login that accepted its terms"
                                    .into(),
                            );
                            entry.item.gated_url = Some(url);
                        }
                        Err(Failure::Message(error)) => {
                            tracing::warn!(%id, %error, "model download failed");
                            entry.item.state = DownloadState::Failed;
                            entry.item.error = Some(error);
                        }
                    }
                }
            }
            self.emit(&app, true);
        }
    }

    fn progress(&self, app: &AppHandle, id: &str, done: u64, total: Option<u64>, detail: &str) {
        {
            let mut entries = lock(&self.entries);
            let Some(entry) = entries.iter_mut().find(|e| e.item.id == id) else {
                return;
            };
            let now = Instant::now();
            let rate = if detail == RESUMED {
                entry.rate.rebase(now, done)
            } else {
                entry.rate.sample(now, done)
            };
            entry.item.downloaded_bytes = done;
            entry.item.total_bytes = total;
            if detail != RESUMED {
                entry.item.detail = (!detail.is_empty()).then(|| detail.to_string());
            }
            entry.item.bytes_per_sec = rate;
            entry.item.eta_sec = match (rate, total) {
                (Some(r), Some(t)) if r > 1.0 => Some(t.saturating_sub(done) as f64 / r),
                _ => None,
            };
        }
        self.emit(app, false);
    }
}

enum Failure {
    Cancelled,
    Gated(String),
    Message(String),
}

/// What a catalog id installs, its display name, and whether it can stop midway.
fn resolve_kind(
    app_data: &std::path::Path,
    id: &str,
    dub_parent: Option<&std::path::Path>,
) -> Result<(String, Kind, bool), String> {
    if let Some(part) = id.strip_prefix(DUB_PREFIX) {
        let (_, name, _) = dub_setup::PARTS
            .iter()
            .find(|(p, _, _)| *p == part)
            .ok_or_else(|| format!("unknown dub part {part}"))?;
        let root = dub_setup::install_root(app_data, dub_parent)
            .ok_or("Choose where to install the AI dub")?;
        return Ok((
            format!("AI dub · {name}"),
            Kind::DubPart {
                part: part.to_string(),
                root,
            },
            true,
        ));
    }
    if id == nova_transcribe::default_model().id {
        return Ok(("Whisper · source captions".into(), Kind::Whisper, true));
    }
    if id == EMBEDDING_ID {
        return Ok((
            "Catalog search and enrichment".into(),
            Kind::Embedding,
            false,
        ));
    }
    let manifest = bundled_manifest().map_err(|_| "Model configuration unavailable")?;
    let entry = manifest
        .models
        .iter()
        .find(|e| e.id == id && e.source.is_some())
        .ok_or_else(|| format!("{id} can't be downloaded"))?;
    Ok((
        crate::model_catalog::display_name(&entry.id),
        Kind::Pinned,
        true,
    ))
}

async fn wait_cancelled(cancel: &AtomicBool) {
    while !cancel.load(Ordering::SeqCst) {
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}

async fn run(
    app: &AppHandle,
    id: &str,
    kind: &Kind,
    cancel: Arc<AtomicBool>,
    report: dub_setup::Report,
) -> Result<(), Failure> {
    let state = app.state::<AppState>();
    let app_data = crate::commands::transcription::app_data_dir(app)
        .map_err(|e| Failure::Message(e.message().to_string()))?;
    match kind {
        Kind::DubPart { part, root } => {
            dub_setup::install_part(&app_data, root, part, cancel, report)
                .await
                .map_err(|e| match e {
                    dub_setup::SetupError::Cancelled => Failure::Cancelled,
                    dub_setup::SetupError::Gated(url) => Failure::Gated(url),
                    dub_setup::SetupError::Message(m) => Failure::Message(m),
                })
        }
        Kind::Pinned => {
            let manifest = bundled_manifest()
                .map_err(|_| Failure::Message("Model configuration unavailable".into()))?;
            let entry = manifest
                .models
                .iter()
                .find(|e| e.id == id)
                .cloned()
                .ok_or_else(|| Failure::Message(format!("{id} is not in the manifest")))?;
            let root = internal_library()
                .map_err(|_| Failure::Message("Model library unavailable".into()))?
                .relative_root
                .resolve(&app_data);
            let dir = root.join(&entry.relative_path);
            // The whole model: complete files count as done, and a resumed file's
            // existing part arrives through the progress callback.
            let total: u64 = entry.files.iter().map(|f| f.bytes).sum();
            let already = total.saturating_sub(pending_bytes(&dir, &entry));
            let client = reqwest::Client::builder()
                .connect_timeout(Duration::from_secs(20))
                .read_timeout(Duration::from_secs(60))
                .build()
                .map_err(|_| Failure::Message("Could not start the download".into()))?;
            let detail = entry
                .files
                .first()
                .map(|f| f.path.clone())
                .unwrap_or_default();
            report(already, total, &detail);
            let result = state
                .model_runtime
                .mutate(id, async move {
                    let mut done = already;
                    install_pinned_cancellable(&client, &dir, &entry, &cancel, |bytes| {
                        done += bytes;
                        // Network chunks are small; one large count is a resumed part.
                        let detail = if bytes > RESUMED_THRESHOLD {
                            RESUMED
                        } else {
                            ""
                        };
                        report(done, total.max(done), detail);
                    })
                    .await
                })
                .await
                .map_err(|e| {
                    Failure::Message(
                        crate::commands::models::runtime_api_error(e)
                            .message()
                            .to_string(),
                    )
                })?;
            match result {
                Ok(()) => Ok(()),
                Err(InstallError::Cancelled) => Err(Failure::Cancelled),
                Err(e) => Err(Failure::Message(e.to_string())),
            }
        }
        Kind::Whisper => {
            let models_dir = crate::commands::transcription::whisper_models_dir(app)
                .map_err(|e| Failure::Message(e.message().to_string()))?;
            let model = nova_transcribe::default_model();
            let install = state.model_runtime.mutate(model.id, async move {
                // Two artifacts (weights, then the Core ML encoder): progress adds up.
                let mut base = 0u64;
                let mut current: (&'static str, u64) = ("", 0);
                nova_transcribe::ensure_model(&models_dir, &model, |p| {
                    if p.artifact != current.0 {
                        base += current.1;
                        current = (p.artifact, 0);
                    }
                    current.1 = p.total_bytes.unwrap_or(p.downloaded_bytes);
                    let label = if p.artifact == "coreml" {
                        "Core ML encoder"
                    } else {
                        "Speech weights"
                    };
                    report(base + p.downloaded_bytes, base + current.1, label);
                })
                .await
                .map(|_| ())
                .map_err(|e| e.to_string())
            });
            tokio::select! {
                result = install => match result {
                    Ok(Ok(())) => Ok(()),
                    Ok(Err(e)) => Err(Failure::Message(nova_core::redact_urls(&e))),
                    Err(e) => Err(Failure::Message(crate::commands::models::runtime_api_error(e).message().to_string())),
                },
                // Dropping the download stops it; its `.part` file is replaced next time.
                _ = wait_cancelled(&cancel) => Err(Failure::Cancelled),
            }
        }
        Kind::Embedding => {
            report(0, 0, "Downloading the embedding model");
            crate::commands::enrich::download_enrich_models(app.clone(), app.state())
                .await
                .map_err(|e| Failure::Message(e.message().to_string()))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn speed_is_smoothed_over_half_second_samples() {
        let mut rate = Rate::default();
        let t = Instant::now();
        assert_eq!(rate.sample(t, 0), None);
        assert_eq!(rate.sample(t + Duration::from_millis(100), 1000), None);
        let first = rate.sample(t + Duration::from_secs(1), 1_000_000).unwrap();
        assert!((first - 1_000_000.0).abs() < 1.0);
        let second = rate.sample(t + Duration::from_secs(2), 1_000_000).unwrap();
        // A stalled second pulls the speed down, not to zero at once.
        assert!(second > 0.0 && second < first);
        // Bytes found on disk don't count as speed.
        rate.rebase(t + Duration::from_secs(2), 900_000_000);
        let third = rate
            .sample(t + Duration::from_secs(3), 901_000_000)
            .unwrap();
        assert!(third < first);
    }

    #[test]
    fn ids_resolve_to_their_installer() {
        let data = tempfile::tempdir().unwrap();
        let (_, kind, _) = resolve_kind(data.path(), "opus-mt-en-fr", None).unwrap();
        assert_eq!(kind, Kind::Pinned);
        let (_, kind, _) = resolve_kind(data.path(), "large-v3-turbo-q5_0", None).unwrap();
        assert_eq!(kind, Kind::Whisper);
        let (_, kind, cancellable) = resolve_kind(data.path(), EMBEDDING_ID, None).unwrap();
        assert_eq!(kind, Kind::Embedding);
        assert!(!cancellable);
        assert!(resolve_kind(data.path(), "nope", None).is_err());
        // A dub part needs somewhere to go.
        if std::env::var_os("NOVA_DUB_ROOT").is_none() {
            assert!(resolve_kind(data.path(), "dub:voice-en", None).is_err());
        }
        let (_, kind, _) = resolve_kind(
            data.path(),
            "dub:voice-en",
            Some(std::path::Path::new("/tmp/x")),
        )
        .unwrap();
        assert_eq!(
            kind,
            Kind::DubPart {
                part: "voice-en".into(),
                root: PathBuf::from("/tmp/x/Nova AI Dub")
            }
        );
    }
}
