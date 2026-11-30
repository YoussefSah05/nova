//! Where the AI dub lives and how it is installed, part by part (Settings →
//! Models, the Dub group of the catalog).
//!
//! The dub runs in a Python worker with its own environment and model caches,
//! kept in one folder (the *dub folder*):
//!
//! ```text
//! <root>/bin/uv                    the pinned uv that built the environment
//! <root>/envs/dub-worker           the worker's Python environment
//! <root>/cache/hf, cache/separator the models (pinned in resources/dub-worker/manifest.json)
//! <root>/titles                    dubs already made, per title and audio track
//! <root>/nova-dub.json             written by Nova's installer (absent in a linked folder)
//! ```
//!
//! The dub comes in parts ([`PARTS`]): the core (environment, dialogue
//! separation, who speaks when, speaker matching) is required; the voices (one
//! for French and Arabic, one for English) and line fitting are chosen. What is
//! installed is read from the disk: a part is there when every pinned file of
//! its models is, so a folder made by Nova, a linked bench folder and
//! `NOVA_DUB_ROOT` all report the same way.
//!
//! The folder is chosen by the user and remembered in `<app data>/dub-location.json`.
//! `NOVA_DUB_ROOT` overrides it during development. A folder on a drive that is
//! not connected is *unavailable*, not "not installed". Only a folder Nova made
//! can have parts removed; a linked folder is only forgotten.

use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use nova_dub::worker::Worker;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt;

use crate::dub_session::DubRuntime;

const MANIFEST: &str = include_str!("../resources/dub-worker/manifest.json");
const PYPROJECT: &str = include_str!("../resources/dub-worker/pyproject.toml");
const LOCKFILE: &str = include_str!("../resources/dub-worker/uv.lock");
const LOCATION_FILE: &str = "dub-location.json";
const MARKER_FILE: &str = "nova-dub.json";
/// The subfolder created inside the folder the user picks for an install.
pub const INSTALL_FOLDER: &str = "Nova AI Dub";
const WORKER_READY: Duration = Duration::from_secs(300);
const CHECK_DEADLINE: Duration = Duration::from_secs(300);
/// A model download may take long on a slow line; the byte counter shows it moving.
const FETCH_DEADLINE: Duration = Duration::from_secs(6 * 3600);
const PROGRESS_EVERY: Duration = Duration::from_millis(500);

/// The parts of the dub: id, name, required.
pub const PARTS: &[(&str, &str, bool)] = &[
    ("core", "Dub core · separation and speakers", true),
    ("voice-fr-ar", "French and Arabic voice", false),
    ("voice-en", "English voice", false),
    ("fit", "Line fitting", false),
];
pub const CORE: &str = "core";

/// The voice part a dub into `lang` needs.
pub fn voice_part(lang: &str) -> Option<&'static str> {
    match lang {
        "fr" | "ar" => Some("voice-fr-ar"),
        "en" => Some("voice-en"),
        _ => None,
    }
}

// ── Manifest ─────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub version: u32,
    pub python: String,
    pub uv: UvRelease,
    pub env_size_estimate: u64,
    pub models: Vec<ModelEntry>,
    pub separator: SeparatorEntry,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UvRelease {
    pub version: String,
    pub assets: std::collections::BTreeMap<String, UvAsset>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UvAsset {
    pub url: String,
    pub sha256: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ModelEntry {
    pub role: String,
    pub name: String,
    pub repo: String,
    pub revision: String,
    pub licence: String,
    pub gated: bool,
    pub part: String,
    pub files: Vec<ModelFile>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ModelFile {
    pub path: String,
    pub size: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sha256: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SeparatorEntry {
    pub name: String,
    pub licence: String,
    pub files: Vec<ModelFile>,
}

impl ModelEntry {
    fn bytes(&self) -> u64 {
        self.files.iter().map(|f| f.size).sum()
    }

    fn repo_dir(&self, root: &Path) -> PathBuf {
        root.join("cache/hf/hub")
            .join(format!("models--{}", self.repo.replace('/', "--")))
    }

    /// Every pinned file is in the cache at the pinned revision.
    fn on_disk(&self, root: &Path) -> bool {
        let snapshot = self.repo_dir(root).join("snapshots").join(&self.revision);
        self.files.iter().all(|f| {
            std::fs::metadata(snapshot.join(&f.path))
                .is_ok_and(|m| m.is_file() && m.len() == f.size)
        })
    }
}

impl Manifest {
    pub fn bundled() -> Self {
        serde_json::from_str(MANIFEST).expect("bundled dub manifest is valid")
    }

    fn separator_bytes(&self) -> u64 {
        self.separator.files.iter().map(|f| f.size).sum()
    }

    fn models_of<'a>(&'a self, part: &'a str) -> impl Iterator<Item = &'a ModelEntry> + 'a {
        self.models.iter().filter(move |m| m.part == part)
    }

    /// What installing `part` writes, in bytes (the core includes the environment
    /// and the separator).
    pub fn part_bytes(&self, part: &str) -> u64 {
        let models: u64 = self.models_of(part).map(ModelEntry::bytes).sum();
        if part == CORE {
            models + self.env_size_estimate + self.separator_bytes()
        } else {
            models
        }
    }

    fn check_request(&self, root: &Path, part: &str) -> Value {
        let models: Vec<&ModelEntry> = self.models_of(part).collect();
        let separator: &[ModelFile] = if part == CORE {
            &self.separator.files
        } else {
            &[]
        };
        json!({
            "models": models,
            "separator_dir": root.join("cache/separator"),
            "separator_files": separator,
        })
    }

    /// The parts present in `root`, read from the disk (sizes, no hashing).
    pub fn parts_on_disk(&self, root: &Path) -> Vec<&'static str> {
        let env = root.join("envs/dub-worker/bin/python").is_file();
        let sep_dir = root.join("cache/separator");
        PARTS
            .iter()
            .map(|(id, _, _)| *id)
            .filter(|part| {
                let models = self.models_of(part).all(|m| m.on_disk(root));
                if *part == CORE {
                    env && models
                        && self.separator.files.iter().all(|f| {
                            std::fs::metadata(sep_dir.join(&f.path))
                                .is_ok_and(|m| m.len() == f.size)
                        })
                } else {
                    models
                }
            })
            .collect()
    }
}

// ── Location ─────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Location {
    root: PathBuf,
    /// Installed by Nova (parts removable); otherwise a linked folder (only forgotten).
    managed: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub enum DubRootSource {
    /// `NOVA_DUB_ROOT` (development).
    Environment,
    /// Chosen in Settings.
    Chosen,
    /// `<app data>/dub`.
    Default,
}

/// The dub folder in use and how it was found.
#[derive(Debug, Clone)]
pub struct Resolved {
    pub root: PathBuf,
    pub source: DubRootSource,
    pub managed: bool,
}

impl Resolved {
    /// The folder is reachable (its drive is connected).
    pub fn reachable(&self) -> bool {
        self.root.is_dir()
    }

    /// The name of the drive a `/Volumes/<name>/…` folder lives on.
    pub fn volume(&self) -> Option<String> {
        volume_of(&self.root)
    }
}

fn volume_of(path: &Path) -> Option<String> {
    let mut parts = path.components();
    match (parts.next(), parts.next(), parts.next()) {
        (Some(Component::RootDir), Some(Component::Normal(v)), Some(Component::Normal(name)))
            if v == "Volumes" =>
        {
            Some(name.to_string_lossy().into_owned())
        }
        _ => None,
    }
}

fn read_location(app_data: &Path) -> Option<Location> {
    let text = std::fs::read_to_string(app_data.join(LOCATION_FILE)).ok()?;
    serde_json::from_str(&text).ok()
}

fn write_location(app_data: &Path, location: &Location) -> std::io::Result<()> {
    std::fs::create_dir_all(app_data)?;
    let text = serde_json::to_string_pretty(location).map_err(std::io::Error::other)?;
    std::fs::write(app_data.join(LOCATION_FILE), text)
}

fn forget_location(app_data: &Path) -> std::io::Result<()> {
    match std::fs::remove_file(app_data.join(LOCATION_FILE)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

/// The dub folder: `NOVA_DUB_ROOT`, else the chosen one, else `<app data>/dub`.
pub fn resolve(app_data: &Path) -> Resolved {
    if let Some(root) = std::env::var_os("NOVA_DUB_ROOT") {
        return Resolved {
            root: PathBuf::from(root),
            source: DubRootSource::Environment,
            managed: false,
        };
    }
    if let Some(location) = read_location(app_data) {
        return Resolved {
            root: location.root,
            source: DubRootSource::Chosen,
            managed: location.managed,
        };
    }
    let root = app_data.join("dub");
    Resolved {
        managed: root.join(MARKER_FILE).is_file(),
        root,
        source: DubRootSource::Default,
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Marker {
    version: u32,
}

fn write_marker(root: &Path, version: u32) -> std::io::Result<()> {
    let text = serde_json::to_string_pretty(&Marker { version }).map_err(std::io::Error::other)?;
    std::fs::write(root.join(MARKER_FILE), text)
}

// ── Status ───────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub enum DubSetupState {
    /// No dub folder, or nothing in it.
    NotInstalled,
    /// Chosen, but its drive is not connected.
    Unavailable,
    /// The folder holds some parts but not the core.
    Incomplete,
    /// The core is installed: the dub can run (in the voices installed).
    Ready,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct DubModelInfo {
    pub name: String,
    pub licence: String,
    #[cfg_attr(test, ts(type = "number"))]
    pub size_bytes: u64,
    pub gated: bool,
    /// The model page (where a gated model's terms are accepted).
    pub url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct DubPartStatus {
    /// `core`, `voice-fr-ar`, `voice-en` or `fit`.
    pub id: String,
    pub name: String,
    pub required: bool,
    pub installed: bool,
    /// What installing it writes.
    #[cfg_attr(test, ts(type = "number"))]
    pub size_bytes: u64,
    pub models: Vec<DubModelInfo>,
}

/// What Settings and the player show about the AI dub.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct DubSetupStatus {
    pub state: DubSetupState,
    pub root: Option<String>,
    pub source: Option<DubRootSource>,
    /// Made by Nova, so its parts can be removed; otherwise Forget unlinks it.
    pub managed: bool,
    /// The drive to connect when the folder is unavailable.
    pub volume: Option<String>,
    /// Free space where the dub folder is (or would be made), in bytes.
    #[cfg_attr(test, ts(type = "number | null"))]
    pub free_bytes: Option<u64>,
    pub parts: Vec<DubPartStatus>,
    /// The dub worker is loaded and waiting (warm-up).
    pub warm: bool,
}

/// The dub folder's state, from the disk alone (no worker is started).
pub fn status_on_disk(app_data: &Path, manifest: &Manifest) -> DubSetupStatus {
    let resolved = resolve(app_data);
    let reachable = resolved.reachable();
    let installed = if reachable {
        manifest.parts_on_disk(&resolved.root)
    } else {
        Vec::new()
    };
    let state = if !reachable {
        if resolved.source == DubRootSource::Default {
            DubSetupState::NotInstalled
        } else {
            DubSetupState::Unavailable
        }
    } else if installed.contains(&CORE) {
        DubSetupState::Ready
    } else if !installed.is_empty()
        || resolved.root.join(MARKER_FILE).is_file()
        || resolved.root.join("envs").is_dir()
    {
        DubSetupState::Incomplete
    } else {
        DubSetupState::NotInstalled
    };
    let parts = PARTS
        .iter()
        .map(|(id, name, required)| {
            let mut models: Vec<DubModelInfo> = manifest
                .models_of(id)
                .map(|m| DubModelInfo {
                    name: m.name.clone(),
                    licence: m.licence.clone(),
                    size_bytes: m.bytes(),
                    gated: m.gated,
                    url: Some(format!("https://huggingface.co/{}", m.repo)),
                })
                .collect();
            if *id == CORE {
                models.push(DubModelInfo {
                    name: manifest.separator.name.clone(),
                    licence: manifest.separator.licence.clone(),
                    size_bytes: manifest.separator_bytes(),
                    gated: false,
                    url: None,
                });
                models.push(DubModelInfo {
                    name: format!("Python {} environment", manifest.python),
                    licence: "Open source libraries".into(),
                    size_bytes: manifest.env_size_estimate,
                    gated: false,
                    url: None,
                });
            }
            DubPartStatus {
                id: (*id).into(),
                name: (*name).into(),
                required: *required,
                installed: installed.contains(id),
                size_bytes: manifest.part_bytes(id),
                models,
            }
        })
        .collect();
    let shown = state != DubSetupState::NotInstalled || resolved.source != DubRootSource::Default;
    DubSetupStatus {
        state,
        root: shown.then(|| resolved.root.to_string_lossy().into_owned()),
        source: shown.then_some(resolved.source),
        managed: resolved.managed,
        volume: resolved.volume(),
        free_bytes: if reachable {
            available_space(&resolved.root)
        } else {
            None
        },
        parts,
        warm: false,
    }
}

/// The installed parts of the dub folder in use (empty when it can't be reached).
pub fn installed_parts(app_data: &Path) -> Vec<&'static str> {
    let resolved = resolve(app_data);
    if !resolved.reachable() {
        return Vec::new();
    }
    Manifest::bundled().parts_on_disk(&resolved.root)
}

/// The dub runtime, when the dub can run now (the core is installed).
pub fn runtime(app_data: &Path) -> Option<DubRuntime> {
    let resolved = resolve(app_data);
    if !resolved.reachable()
        || !Manifest::bundled()
            .parts_on_disk(&resolved.root)
            .contains(&CORE)
    {
        return None;
    }
    Some(DubRuntime::at(resolved.root))
}

// ── Install a part ───────────────────────────────────────────────────────

#[derive(Debug, thiserror::Error)]
pub enum SetupError {
    #[error("{0}")]
    Message(String),
    #[error("cancelled")]
    Cancelled,
    /// A gated model the Hugging Face login has no access to; its page.
    #[error("A model needs a Hugging Face login that accepted its terms")]
    Gated(String),
}

impl From<std::io::Error> for SetupError {
    fn from(e: std::io::Error) -> Self {
        Self::Message(e.to_string())
    }
}

pub type SetupResult<T> = Result<T, SetupError>;

/// How an install reports progress: bytes done of the part's total, and what
/// it is working on.
pub type Report = Arc<dyn Fn(u64, u64, &str) + Send + Sync>;

/// Where a part is installed: the folder in use when it can take it, else
/// `<parent>/Nova AI Dub` (a pick of a folder named so is used as is).
pub fn install_root(app_data: &Path, parent: Option<&Path>) -> Option<PathBuf> {
    if let Some(parent) = parent {
        return Some(if parent.file_name().is_some_and(|n| n == INSTALL_FOLDER) {
            parent.to_path_buf()
        } else {
            parent.join(INSTALL_FOLDER)
        });
    }
    let resolved = resolve(app_data);
    (resolved.reachable() && (resolved.managed || resolved.source != DubRootSource::Default))
        .then_some(resolved.root)
}

/// Install `part` into `root` (the core first: other parts need its environment
/// to download with). Resumable: what is already there is kept.
pub async fn install_part(
    app_data: &Path,
    root: &Path,
    part: &str,
    cancel: Arc<AtomicBool>,
    report: Report,
) -> SetupResult<()> {
    let manifest = Manifest::bundled();
    if !PARTS.iter().any(|(id, _, _)| *id == part) {
        return Err(SetupError::Message(format!("unknown dub part {part}")));
    }
    tokio::fs::create_dir_all(root)
        .await
        .map_err(|e| SetupError::Message(format!("Nova could not create the folder: {e}")))?;
    check_folder(root).await?;
    let total = manifest.part_bytes(part);
    let ctx = PartCtx {
        root: root.to_path_buf(),
        manifest,
        part: part.to_string(),
        cancel,
        report,
        total,
    };
    let resolved = resolve(app_data);
    let same_folder = resolved.root == root;
    let managed = !same_folder || resolved.managed || root.join(MARKER_FILE).is_file();
    if part != CORE && !ctx.manifest.parts_on_disk(root).contains(&CORE) {
        return Err(SetupError::Message(
            "Install the dub core first: the other parts download with it".into(),
        ));
    }
    let need = total.saturating_sub(ctx.part_on_disk_bytes().await);
    if available_space(root).is_some_and(|free| free < need) {
        return Err(SetupError::Message(format!(
            "Not enough space on this drive: this part needs about {:.1} GB",
            need as f64 / 1e9
        )));
    }
    if managed {
        write_marker(root, ctx.manifest.version)?;
    }
    if resolved.source != DubRootSource::Environment {
        write_location(
            app_data,
            &Location {
                root: root.to_path_buf(),
                managed,
            },
        )?;
    }
    ctx.run().await
}

struct PartCtx {
    root: PathBuf,
    manifest: Manifest,
    part: String,
    cancel: Arc<AtomicBool>,
    report: Report,
    total: u64,
}

impl PartCtx {
    fn cancelled(&self) -> SetupResult<()> {
        if self.cancel.load(Ordering::SeqCst) {
            Err(SetupError::Cancelled)
        } else {
            Ok(())
        }
    }

    fn report(&self, done: u64, detail: &str) {
        (self.report)(done.min(self.total), self.total, detail);
    }

    /// Bytes of this part already on disk (for resuming and the space check).
    async fn part_on_disk_bytes(&self) -> u64 {
        let mut done = 0;
        for model in self.manifest.models_of(&self.part) {
            done += dir_size_async(model.repo_dir(&self.root))
                .await
                .min(model.bytes());
        }
        if self.part == CORE {
            done += dir_size_async(self.root.join("envs/dub-worker"))
                .await
                .min(self.manifest.env_size_estimate);
            done += dir_size_async(self.root.join("cache/separator"))
                .await
                .min(self.manifest.separator_bytes());
        }
        done
    }

    async fn run(&self) -> SetupResult<()> {
        let mut done = 0u64;
        if self.part == CORE {
            self.report(0, "Preparing the folder");
            let uv = self.install_uv().await?;
            self.cancelled()?;
            self.build_environment(&uv).await?;
            self.cancelled()?;
            done += self.manifest.env_size_estimate;
        }
        let command = DubRuntime::at(self.root.clone())
            .worker_command()
            .await
            .map_err(|e| SetupError::Message(format!("dub worker: {e}")))?;
        let mut worker = Worker::start(command, WORKER_READY)
            .await
            .map_err(|e| SetupError::Message(format!("The dub environment does not start: {e}")))?;
        let result = self.fetch(&mut worker, done).await;
        if result.is_err() {
            // Dropping the worker kills it (and any download in progress).
            drop(worker);
            return result;
        }
        self.report(self.total, "Checking the install");
        let missing = check(&mut worker, &self.manifest, &self.root, &self.part).await;
        worker.shutdown(Duration::from_secs(10)).await;
        let missing = missing?;
        if !missing.is_empty() {
            return Err(SetupError::Message(format!(
                "{} model files are still missing after the download",
                missing.len()
            )));
        }
        if self.part == CORE {
            // uv's download cache is only needed to build the environment.
            let _ = tokio::fs::remove_dir_all(self.root.join("cache/uv")).await;
        }
        Ok(())
    }

    async fn install_uv(&self) -> SetupResult<PathBuf> {
        let uv = self.root.join("bin/uv");
        if uv.is_file() {
            return Ok(uv);
        }
        self.report(0, &format!("Downloading uv {}", self.manifest.uv.version));
        let arch = std::env::consts::ARCH;
        let asset =
            self.manifest.uv.assets.get(arch).ok_or_else(|| {
                SetupError::Message(format!("No dub environment for {arch} Macs"))
            })?;
        let bin = self.root.join("bin");
        tokio::fs::create_dir_all(&bin).await?;
        let archive = bin.join("uv.tar.gz");
        download(&asset.url, &archive, &asset.sha256, &self.cancel).await?;
        let status = tokio::process::Command::new("/usr/bin/tar")
            .arg("-xzf")
            .arg(&archive)
            .arg("-C")
            .arg(&bin)
            .arg("--strip-components")
            .arg("1")
            .status()
            .await?;
        let _ = tokio::fs::remove_file(&archive).await;
        if !status.success() || !uv.is_file() {
            return Err(SetupError::Message("uv could not be unpacked".into()));
        }
        Ok(uv)
    }

    async fn build_environment(&self, uv: &Path) -> SetupResult<()> {
        let env_dir = self.root.join("envs/dub-worker");
        let detail = format!("Building the Python {} environment", self.manifest.python);
        let project = self.root.join("worker-project");
        tokio::fs::create_dir_all(&project).await?;
        tokio::fs::write(project.join("pyproject.toml"), PYPROJECT).await?;
        tokio::fs::write(project.join("uv.lock"), LOCKFILE).await?;
        let cache = self.root.join("cache");
        let mut command = tokio::process::Command::new(uv);
        command
            .arg("sync")
            .arg("--frozen")
            .arg("--no-progress")
            .arg("--python")
            .arg(&self.manifest.python)
            .arg("--project")
            .arg(&project)
            .env("UV_PROJECT_ENVIRONMENT", &env_dir)
            .env("UV_CACHE_DIR", cache.join("uv"))
            .env("UV_PYTHON_INSTALL_DIR", cache.join("python"))
            // A Python Nova controls, not whichever is on this Mac.
            .env("UV_PYTHON_PREFERENCE", "only-managed")
            .env("UV_NO_CONFIG", "1")
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true);
        let mut child = command.spawn()?;
        // uv's messages, kept for the error.
        let tail = Arc::new(StdMutex::new(String::new()));
        let reader = child.stderr.take().map(|stderr| {
            let tail = Arc::clone(&tail);
            tokio::spawn(async move {
                use tokio::io::AsyncBufReadExt;
                let mut lines = tokio::io::BufReader::new(stderr).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    let mut t = tail.lock().unwrap_or_else(|e| e.into_inner());
                    t.push_str(&line);
                    t.push('\n');
                    if t.len() > 4000 {
                        let cut = t.len() - 4000;
                        *t = t[cut..].to_string();
                    }
                }
            })
        });
        let status = loop {
            tokio::select! {
                status = child.wait() => break status.ok(),
                _ = tokio::time::sleep(PROGRESS_EVERY) => {
                    if self.cancel.load(Ordering::SeqCst) {
                        let _ = child.kill().await;
                        return Err(SetupError::Cancelled);
                    }
                    let built = dir_size_async(env_dir.clone()).await;
                    self.report(built.min(self.manifest.env_size_estimate * 99 / 100), &detail);
                }
            }
        };
        if let Some(reader) = reader {
            let _ = reader.await;
        }
        match status {
            Some(s) if s.success() => Ok(()),
            _ => {
                let tail = tail.lock().unwrap_or_else(|e| e.into_inner()).clone();
                let last = tail
                    .lines()
                    .rev()
                    .find(|l| !l.trim().is_empty())
                    .unwrap_or("uv stopped")
                    .trim()
                    .to_string();
                Err(SetupError::Message(format!(
                    "The dub environment could not be built: {last}"
                )))
            }
        }
    }

    async fn fetch(&self, worker: &mut Worker, mut done: u64) -> SetupResult<()> {
        for model in self.manifest.models_of(&self.part) {
            self.cancelled()?;
            let repo_dir = model.repo_dir(&self.root);
            let now = dir_size_async(repo_dir.clone()).await.min(model.bytes());
            self.report(done + now, &model.name);
            let request = worker.request(
                "fetch",
                json!({
                    "repo": model.repo,
                    "revision": model.revision,
                    "files": model.files,
                    "gated": model.gated,
                }),
                FETCH_DEADLINE,
            );
            tokio::pin!(request);
            let result = loop {
                tokio::select! {
                    result = &mut request => break result,
                    _ = tokio::time::sleep(PROGRESS_EVERY) => {
                        if self.cancel.load(Ordering::SeqCst) {
                            return Err(SetupError::Cancelled);
                        }
                        let now = dir_size_async(repo_dir.clone()).await.min(model.bytes());
                        self.report(done + now, &model.name);
                    }
                }
            };
            match result {
                Ok(_) => done += model.bytes(),
                Err(nova_dub::worker::WorkerError::Failed(error)) => {
                    if let Some(at) = error.find("gated: ") {
                        return Err(SetupError::Gated(error[at + 7..].trim().to_string()));
                    }
                    return Err(SetupError::Message(format!(
                        "{} could not be downloaded: {error}",
                        model.name
                    )));
                }
                Err(e) => {
                    return Err(SetupError::Message(format!(
                        "{} could not be downloaded: {e}",
                        model.name
                    )))
                }
            }
        }
        if self.part != CORE {
            return Ok(());
        }
        self.cancelled()?;
        let sep_dir = self.root.join("cache/separator");
        tokio::fs::create_dir_all(&sep_dir).await?;
        self.report(done, &self.manifest.separator.name);
        let need = self
            .manifest
            .separator
            .files
            .iter()
            .any(|f| !file_matches(&sep_dir, f));
        if need {
            let model = &self.manifest.separator.files[0].path;
            let request = worker.request(
                "fetch_separator",
                json!({ "model": model, "model_dir": sep_dir }),
                FETCH_DEADLINE,
            );
            tokio::pin!(request);
            let result = loop {
                tokio::select! {
                    result = &mut request => break result,
                    _ = tokio::time::sleep(PROGRESS_EVERY) => {
                        if self.cancel.load(Ordering::SeqCst) {
                            return Err(SetupError::Cancelled);
                        }
                        let now = dir_size_async(sep_dir.clone()).await;
                        self.report(done + now, &self.manifest.separator.name);
                    }
                }
            };
            result.map_err(|e| {
                SetupError::Message(format!("The separator could not be downloaded: {e}"))
            })?;
        }
        for file in &self.manifest.separator.files {
            if !file_matches(&sep_dir, file) {
                return Err(SetupError::Message(format!(
                    "{} did not match its published checksum",
                    file.path
                )));
            }
        }
        Ok(())
    }
}

/// A folder the dub can live in: not on exFAT or FAT. macOS keeps extended
/// attributes there in `._` files beside each file, and Python reads such a file
/// next to a `.pth` as another `.pth` (the same files broke Tauri builds on the
/// Lexar drive). APFS and Mac OS Extended are fine.
async fn check_folder(root: &Path) -> SetupResult<()> {
    match filesystem_type(root).as_deref() {
        Some("exfat" | "msdos") => Err(SetupError::Message(
            "This drive's format can't hold the AI dub. It needs APFS or Mac OS Extended, not exFAT or FAT; a disk image on the drive works"
                .into(),
        )),
        _ => Ok(()),
    }
}

/// The filesystem a path lives on ("apfs", "hfs", "exfat", "msdos", …).
fn filesystem_type(path: &Path) -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        use std::ffi::{CStr, CString};
        use std::os::unix::ffi::OsStrExt;
        let c = CString::new(path.as_os_str().as_bytes()).ok()?;
        let mut stat: libc::statfs = unsafe { std::mem::zeroed() };
        // SAFETY: `c` is a valid NUL-terminated path and `stat` a valid out-pointer.
        if unsafe { libc::statfs(c.as_ptr(), &mut stat) } != 0 {
            return None;
        }
        // SAFETY: the kernel fills `f_fstypename` with a NUL-terminated name.
        let name = unsafe { CStr::from_ptr(stat.f_fstypename.as_ptr()) };
        Some(name.to_string_lossy().into_owned())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = path;
        None
    }
}

fn file_matches(dir: &Path, file: &ModelFile) -> bool {
    let path = dir.join(&file.path);
    let Ok(meta) = std::fs::metadata(&path) else {
        return false;
    };
    if meta.len() != file.size {
        return false;
    }
    match &file.sha256 {
        Some(expected) => sha256_file(&path).is_some_and(|got| &got == expected),
        None => true,
    }
}

fn sha256_file(path: &Path) -> Option<String> {
    use std::io::Read;
    let mut file = std::fs::File::open(path).ok()?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let n = file.read(&mut buf).ok()?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Some(hex(&hasher.finalize()))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

async fn download(url: &str, to: &Path, sha256: &str, cancel: &AtomicBool) -> SetupResult<()> {
    let response = reqwest::get(url)
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| SetupError::Message(format!("Download failed: {e}")))?;
    let mut file = tokio::fs::File::create(to).await?;
    let mut hasher = Sha256::new();
    let mut stream = response;
    while let Some(chunk) = stream
        .chunk()
        .await
        .map_err(|e| SetupError::Message(format!("Download failed: {e}")))?
    {
        if cancel.load(Ordering::SeqCst) {
            return Err(SetupError::Cancelled);
        }
        hasher.update(&chunk);
        file.write_all(&chunk).await?;
    }
    file.flush().await?;
    if hex(&hasher.finalize()) != sha256 {
        let _ = tokio::fs::remove_file(to).await;
        return Err(SetupError::Message(
            "A download did not match its published checksum".into(),
        ));
    }
    Ok(())
}

/// Bytes under `dir`, not following symbolic links (the model cache links its
/// snapshots to blobs; each byte is counted once).
pub fn dir_size(dir: &Path) -> u64 {
    let mut total = 0;
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&d) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(meta) = entry.metadata() else { continue };
            if meta.is_dir() {
                stack.push(entry.path());
            } else if meta.is_file() {
                total += meta.len();
            }
        }
    }
    total
}

async fn dir_size_async(dir: PathBuf) -> u64 {
    tokio::task::spawn_blocking(move || dir_size(&dir))
        .await
        .unwrap_or(0)
}

fn available_space(path: &Path) -> Option<u64> {
    #[cfg(unix)]
    {
        use std::ffi::CString;
        use std::os::unix::ffi::OsStrExt;
        let c = CString::new(path.as_os_str().as_bytes()).ok()?;
        let mut stat: libc::statvfs = unsafe { std::mem::zeroed() };
        // SAFETY: `c` is a valid NUL-terminated path and `stat` a valid out-pointer.
        if unsafe { libc::statvfs(c.as_ptr(), &mut stat) } != 0 {
            return None;
        }
        Some(stat.f_bavail as u64 * stat.f_frsize as u64)
    }
    #[cfg(not(unix))]
    {
        let _ = path;
        None
    }
}

/// Ask a started worker what `part` is missing in the folder.
async fn check(
    worker: &mut Worker,
    manifest: &Manifest,
    root: &Path,
    part: &str,
) -> SetupResult<Vec<String>> {
    let answer = worker
        .request("check", manifest.check_request(root, part), CHECK_DEADLINE)
        .await
        .map_err(|e| SetupError::Message(format!("The dub environment is not working: {e}")))?;
    Ok(answer
        .get("missing")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default())
}

// ── Link, remove ─────────────────────────────────────────────────────────

/// Use a dub folder that already holds the environment and at least the core
/// (made by another install or by `tools/dub-bench/env.sh`). The worker checks
/// the core without the network; other parts are taken as found on disk.
pub async fn link(app_data: &Path, root: PathBuf) -> Result<(), String> {
    let manifest = Manifest::bundled();
    // A pick of the folder that holds "Nova AI Dub" means the install inside it.
    let root = if !root.join("envs/dub-worker/bin/python").is_file()
        && root.join(INSTALL_FOLDER).is_dir()
    {
        root.join(INSTALL_FOLDER)
    } else {
        root
    };
    if !root.join("envs/dub-worker/bin/python").is_file() {
        return Err(
            "This folder has no dub environment (envs/dub-worker). Choose the folder that holds it, or install the dub there instead"
                .into(),
        );
    }
    let command = DubRuntime::at(root.clone())
        .worker_command()
        .await
        .map_err(|e| format!("dub worker: {e}"))?;
    let mut worker = Worker::start(command, WORKER_READY)
        .await
        .map_err(|e| format!("The dub environment in this folder does not start: {e}"))?;
    let missing = check(&mut worker, &manifest, &root, CORE).await;
    worker.shutdown(Duration::from_secs(10)).await;
    let missing = missing.map_err(|e| e.to_string())?;
    if !missing.is_empty() {
        let first: Vec<_> = missing.iter().take(3).cloned().collect();
        return Err(format!(
            "This folder is missing {} files of the dub core (for example {}). Install the core there to complete it",
            missing.len(),
            first.join(", ")
        ));
    }
    write_location(
        app_data,
        &Location {
            managed: root.join(MARKER_FILE).is_file(),
            root,
        },
    )
    .map_err(|e| e.to_string())
}

/// Remove one optional part from a folder Nova made: its models leave the cache.
pub async fn remove_part(app_data: &Path, part: &str) -> Result<(), String> {
    if part == CORE {
        return remove(app_data).await;
    }
    let resolved = resolve(app_data);
    if !(resolved.managed && resolved.root.join(MARKER_FILE).is_file()) {
        return Err(
            "This dub folder was linked, not made by Nova; Nova doesn't delete from it".into(),
        );
    }
    let manifest = Manifest::bundled();
    let dirs: Vec<PathBuf> = manifest
        .models_of(part)
        .map(|m| m.repo_dir(&resolved.root))
        .collect();
    if dirs.is_empty() {
        return Err(format!("unknown dub part {part}"));
    }
    tokio::task::spawn_blocking(move || {
        for dir in dirs {
            if dir.exists() {
                std::fs::remove_dir_all(&dir)?;
            }
        }
        Ok::<_, std::io::Error>(())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| format!("Nova could not remove this part: {e}"))
}

/// Remove the dub: a folder Nova made loses what the installer put there; a
/// linked one is only forgotten.
pub async fn remove(app_data: &Path) -> Result<(), String> {
    let resolved = resolve(app_data);
    if resolved.source == DubRootSource::Environment {
        return Err("NOVA_DUB_ROOT names the dub folder; unset it to change it".into());
    }
    if resolved.managed && resolved.root.join(MARKER_FILE).is_file() {
        let root = resolved.root.clone();
        tokio::task::spawn_blocking(move || {
            for part in [
                "envs",
                "bin",
                "cache",
                "worker",
                "worker-project",
                "titles",
                "tmp",
            ] {
                let path = root.join(part);
                if path.exists() {
                    std::fs::remove_dir_all(&path)?;
                }
            }
            std::fs::remove_file(root.join(MARKER_FILE))?;
            // The folder itself only when nothing else is in it.
            let _ = std::fs::remove_dir(&root);
            Ok::<_, std::io::Error>(())
        })
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("Nova could not remove the dub: {e}"))?;
    }
    forget_location(app_data).map_err(|e| e.to_string())
}

/// Store a Hugging Face read token where `hf auth login` keeps it, which is
/// where the dub worker looks (gated models need it).
pub fn save_hf_token(token: &str) -> Result<(), String> {
    let token = token.trim();
    if !(token.starts_with("hf_") && token.len() >= 20 && !token.contains(char::is_whitespace)) {
        return Err("That doesn't look like a Hugging Face token (they start with hf_)".into());
    }
    let home = dirs::home_dir().ok_or("No home folder")?;
    let dir = home.join(".cache/huggingface");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join("token");
    std::fs::write(&path, token).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A dub folder with `parts` on disk (files of the pinned sizes, sparse).
    fn fake_folder(root: &Path, parts: &[&str]) {
        let manifest = Manifest::bundled();
        for part in parts {
            if *part == CORE {
                std::fs::create_dir_all(root.join("envs/dub-worker/bin")).unwrap();
                std::fs::write(root.join("envs/dub-worker/bin/python"), "").unwrap();
                let sep = root.join("cache/separator");
                std::fs::create_dir_all(&sep).unwrap();
                for f in &manifest.separator.files {
                    std::fs::File::create(sep.join(&f.path))
                        .unwrap()
                        .set_len(f.size)
                        .unwrap();
                }
            }
            for model in manifest.models_of(part) {
                let snap = model.repo_dir(root).join("snapshots").join(&model.revision);
                for f in &model.files {
                    let path = snap.join(&f.path);
                    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
                    std::fs::File::create(&path)
                        .unwrap()
                        .set_len(f.size)
                        .unwrap();
                }
            }
        }
    }

    fn link_to(app_data: &Path, root: &Path, managed: bool) {
        write_location(
            app_data,
            &Location {
                root: root.to_path_buf(),
                managed,
            },
        )
        .unwrap();
    }

    fn no_env_override() -> bool {
        std::env::var_os("NOVA_DUB_ROOT").is_none()
    }

    #[test]
    fn the_bundled_manifest_pins_every_model_in_a_part() {
        let manifest = Manifest::bundled();
        assert!(manifest.uv.assets.contains_key("aarch64"));
        for model in &manifest.models {
            assert_eq!(
                model.revision.len(),
                40,
                "{} is pinned to a commit",
                model.repo
            );
            assert!(!model.files.is_empty());
            assert!(
                PARTS.iter().any(|(id, _, _)| *id == model.part),
                "{} has a known part",
                model.repo
            );
        }
        assert!(manifest.separator.files.iter().all(|f| f.sha256.is_some()));
        // Every voice a dub route uses is in its language's part.
        for lang in ["fr", "ar", "en"] {
            let route = nova_dub::pipeline::Route::vod(lang).unwrap();
            let part = voice_part(lang).unwrap();
            assert!(
                manifest.models_of(part).any(|m| m.repo == route.model),
                "{lang} voice {} is in {part}",
                route.model
            );
        }
        assert!(manifest
            .models_of("fit")
            .any(|m| m.repo == nova_dub::pipeline::FIT_MODEL));
        // The core carries the environment, so it is the largest fixed cost.
        assert!(manifest.part_bytes(CORE) > manifest.env_size_estimate);
    }

    #[test]
    fn a_folder_on_a_drive_names_the_drive() {
        assert_eq!(
            volume_of(Path::new("/Volumes/Lexar/nova-ai/Nova AI Dub")).as_deref(),
            Some("Lexar")
        );
        assert_eq!(volume_of(Path::new("/Users/me/dub")), None);
    }

    #[test]
    fn a_chosen_folder_that_is_gone_is_unavailable_not_missing() {
        if !no_env_override() {
            return;
        }
        let data = tempfile::tempdir().unwrap();
        link_to(
            data.path(),
            Path::new("/Volumes/NoSuchDrive-nova-test/Nova AI Dub"),
            true,
        );
        let status = status_on_disk(data.path(), &Manifest::bundled());
        assert_eq!(status.state, DubSetupState::Unavailable);
        assert_eq!(status.volume.as_deref(), Some("NoSuchDrive-nova-test"));
        assert!(installed_parts(data.path()).is_empty());
    }

    #[test]
    fn nothing_chosen_is_not_installed() {
        if !no_env_override() {
            return;
        }
        let data = tempfile::tempdir().unwrap();
        let status = status_on_disk(data.path(), &Manifest::bundled());
        assert_eq!(status.state, DubSetupState::NotInstalled);
        assert!(status.root.is_none());
        assert_eq!(status.parts.len(), PARTS.len());
        assert!(status.parts.iter().all(|p| !p.installed));
        assert!(status.parts[0].required);
    }

    #[test]
    fn parts_are_read_from_the_disk() {
        if !no_env_override() {
            return;
        }
        let data = tempfile::tempdir().unwrap();
        let dub = tempfile::tempdir().unwrap();
        fake_folder(dub.path(), &[CORE, "voice-fr-ar"]);
        link_to(data.path(), dub.path(), false);
        assert_eq!(installed_parts(data.path()), vec![CORE, "voice-fr-ar"]);
        let status = status_on_disk(data.path(), &Manifest::bundled());
        assert_eq!(status.state, DubSetupState::Ready);
        assert!(status.free_bytes.is_some());
        assert!(runtime(data.path()).is_some());
    }

    #[test]
    fn a_voice_without_the_core_is_incomplete_and_cannot_run() {
        if !no_env_override() {
            return;
        }
        let data = tempfile::tempdir().unwrap();
        let dub = tempfile::tempdir().unwrap();
        fake_folder(dub.path(), &["voice-en"]);
        link_to(data.path(), dub.path(), true);
        assert_eq!(
            status_on_disk(data.path(), &Manifest::bundled()).state,
            DubSetupState::Incomplete
        );
        assert!(runtime(data.path()).is_none());
    }

    #[test]
    fn a_truncated_model_file_is_not_installed() {
        let dub = tempfile::tempdir().unwrap();
        fake_folder(dub.path(), &[CORE, "fit"]);
        let manifest = Manifest::bundled();
        let model = manifest.models_of("fit").next().unwrap();
        let file = &model.files[0];
        let path = model
            .repo_dir(dub.path())
            .join("snapshots")
            .join(&model.revision)
            .join(&file.path);
        std::fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_len(file.size - 1)
            .unwrap();
        assert_eq!(manifest.parts_on_disk(dub.path()), vec![CORE]);
    }

    #[test]
    fn the_install_folder_is_made_inside_the_pick() {
        let data = tempfile::tempdir().unwrap();
        assert_eq!(
            install_root(data.path(), Some(Path::new("/Volumes/X"))).unwrap(),
            Path::new("/Volumes/X/Nova AI Dub")
        );
        assert_eq!(
            install_root(data.path(), Some(Path::new("/Volumes/X/Nova AI Dub"))).unwrap(),
            Path::new("/Volumes/X/Nova AI Dub")
        );
    }

    #[tokio::test]
    async fn a_linked_folder_is_forgotten_never_deleted() {
        if !no_env_override() {
            return;
        }
        let data = tempfile::tempdir().unwrap();
        let dub = tempfile::tempdir().unwrap();
        fake_folder(dub.path(), &[CORE, "voice-en"]);
        link_to(data.path(), dub.path(), false);
        assert!(remove_part(data.path(), "voice-en").await.is_err());
        remove(data.path()).await.unwrap();
        assert!(dub.path().join("envs/dub-worker/bin/python").is_file());
        assert_eq!(
            status_on_disk(data.path(), &Manifest::bundled()).state,
            DubSetupState::NotInstalled
        );
    }

    #[tokio::test]
    async fn removing_a_part_of_an_install_leaves_the_rest() {
        if !no_env_override() {
            return;
        }
        let data = tempfile::tempdir().unwrap();
        let parent = tempfile::tempdir().unwrap();
        let root = parent.path().join(INSTALL_FOLDER);
        fake_folder(&root, &[CORE, "voice-fr-ar", "voice-en"]);
        write_marker(&root, 2).unwrap();
        link_to(data.path(), &root, true);
        remove_part(data.path(), "voice-en").await.unwrap();
        assert_eq!(installed_parts(data.path()), vec![CORE, "voice-fr-ar"]);
    }

    #[tokio::test]
    async fn removing_an_install_deletes_only_what_the_installer_wrote() {
        if !no_env_override() {
            return;
        }
        let data = tempfile::tempdir().unwrap();
        let parent = tempfile::tempdir().unwrap();
        let root = parent.path().join(INSTALL_FOLDER);
        fake_folder(&root, &[CORE]);
        std::fs::write(root.join("mine.txt"), "the owner's file").unwrap();
        write_marker(&root, 2).unwrap();
        link_to(data.path(), &root, true);
        remove(data.path()).await.unwrap();
        assert!(!root.join("envs").exists());
        assert!(!root.join("cache").exists());
        assert!(root.join("mine.txt").is_file());
    }

    #[test]
    fn the_filesystem_type_is_read() {
        let dir = tempfile::tempdir().unwrap();
        assert!(!filesystem_type(dir.path()).unwrap().is_empty());
        // The Lexar drive is exFAT on the owner's Mac; refused when present.
        let lexar = Path::new("/Volumes/Lexar");
        if filesystem_type(lexar).as_deref() == Some("exfat") {
            let rt = tokio::runtime::Runtime::new().unwrap();
            assert!(rt.block_on(check_folder(lexar)).is_err());
        }
    }

    #[test]
    fn a_token_is_checked_before_it_is_stored() {
        assert!(save_hf_token("not a token").is_err());
        assert!(save_hf_token("hf_ short").is_err());
    }
}
