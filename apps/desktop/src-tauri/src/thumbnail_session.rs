//! Seek-bar thumbnails for the film or episode that is playing.
//!
//! New tiles require the profile's explicit extra-connection opt-in. Cached
//! tiles are always served without network. Each tile
//! is one keyframe fetched by its own short ffmpeg run, one at a time, so the
//! provider sees at most one extra connection next to playback. A provider
//! that refuses it fails a few tiles and the session stops; there is no retry
//! loop. Tiles are cached on disk by stream identity, so a second viewing
//! sends them without touching the network.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime};

use base64::Engine as _;
use nova_media::{coarse_to_fine, extract_thumbnail, tile_count, tile_time};
use nova_storage::{PlaybackRepository, ProfileSettingsRepository};
use serde::Serialize;
use tauri::async_runtime::JoinHandle;
use tauri::{AppHandle, Emitter};
use tokio::sync::Mutex;

use crate::caption_session::content_key;

pub const THUMBNAIL_EVENT: &str = "player:thumbnail";
/// Shorter runtimes are not worth previewing.
pub const MIN_DURATION_SEC: f64 = 60.0;
/// Let playback have the connection to itself first.
const STARTUP_DELAY: Duration = Duration::from_secs(3);
const TILE_DEADLINE: Duration = Duration::from_secs(15);
/// Consecutive failures after which the provider is taken to refuse.
const MAX_CONSECUTIVE_FAILURES: u32 = 3;
pub const CACHE_MAX_BYTES: u64 = 200 * 1024 * 1024;
/// Touched on every use; pruning removes the least recently used first.
const USED_MARKER: &str = ".used";

/// One tile, sent as soon as it exists.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct SeekThumbnailEvent {
    pub session_id: String,
    /// Tiles in the full set; tile `index` covers the `index`-th share.
    pub count: u32,
    pub index: u32,
    pub time_sec: f64,
    /// `data:image/jpeg;base64,...`
    pub data_url: String,
}

pub struct ThumbnailTarget {
    pub session_id: String,
    pub pool: Arc<sqlx::SqlitePool>,
    pub media_kind: String,
    pub media_id: i64,
    pub duration_sec: f64,
    pub cache_root: PathBuf,
}

/// Whether a target gets thumbnails at all.
pub fn wants_thumbnails(media_kind: &str, duration_sec: f64) -> bool {
    matches!(media_kind, "vod" | "episode")
        && duration_sec.is_finite()
        && duration_sec >= MIN_DURATION_SEC
}

struct ActiveThumbnails {
    pool: Arc<sqlx::SqlitePool>,
    task: JoinHandle<()>,
}

/// At most one session; starting another stops the previous one.
#[derive(Default)]
pub struct SeekThumbnailManager {
    active: Mutex<Option<ActiveThumbnails>>,
}

impl SeekThumbnailManager {
    pub fn new() -> Self {
        Self::default()
    }

    /// `still_current` is checked under the lock: a page that reloaded while
    /// the start was resolving its profile gets no session, since its stop
    /// may already have run.
    pub async fn start(
        &self,
        app: AppHandle,
        target: ThumbnailTarget,
        still_current: impl FnOnce() -> bool,
    ) {
        let mut active = self.active.lock().await;
        if let Some(previous) = active.take() {
            // Aborting drops the running ffmpeg child, which kills it.
            previous.task.abort();
        }
        if !still_current() || !wants_thumbnails(&target.media_kind, target.duration_sec) {
            return;
        }
        let pool = target.pool.clone();
        let task = tauri::async_runtime::spawn(async move {
            if let Err(error) = run(&app, target).await {
                tracing::info!(%error, "seek thumbnails stopped");
            }
        });
        *active = Some(ActiveThumbnails { pool, task });
    }

    pub async fn stop(&self) {
        if let Some(previous) = self.active.lock().await.take() {
            previous.task.abort();
        }
    }

    /// A delayed settings save for another profile must not cancel this player.
    pub async fn stop_for_pool(&self, pool: &Arc<sqlx::SqlitePool>) {
        let mut active = self.active.lock().await;
        if active
            .as_ref()
            .is_some_and(|session| Arc::ptr_eq(&session.pool, pool))
        {
            if let Some(previous) = active.take() {
                previous.task.abort();
                let _ = previous.task.await;
            }
        }
    }
}

async fn run(app: &AppHandle, target: ThumbnailTarget) -> Result<(), String> {
    run_with_events(target, |event| {
        let _ = app.emit(THUMBNAIL_EVENT, event);
    })
    .await
}

async fn run_with_events(
    target: ThumbnailTarget,
    send: impl Fn(SeekThumbnailEvent),
) -> Result<(), String> {
    let resolved = PlaybackRepository::new(&target.pool)
        .resolve_stream_url(&target.media_kind, target.media_id)
        .await
        .map_err(|e| format!("resolve stream: {e}"))?;
    let count = tile_count(target.duration_sec);
    let dir = target.cache_root.join(content_key(&resolved.upstream_url));
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| e.to_string())?;
    let _ = tokio::fs::write(dir.join(USED_MARKER), b"").await;
    let root = target.cache_root.clone();
    let keep = dir.clone();
    tokio::task::spawn_blocking(move || prune_cache(&root, CACHE_MAX_BYTES, &keep));

    let order = coarse_to_fine(count);
    let emit = |index: usize, bytes: &[u8]| {
        send(SeekThumbnailEvent {
            session_id: target.session_id.clone(),
            count: count as u32,
            index: index as u32,
            time_sec: tile_time(target.duration_sec, count, index),
            data_url: format!(
                "data:image/jpeg;base64,{}",
                base64::engine::general_purpose::STANDARD.encode(bytes)
            ),
        });
    };

    // Cached tiles first: no network.
    let mut missing = Vec::new();
    for &index in &order {
        match tokio::fs::read(tile_path(&dir, count, index)).await {
            Ok(bytes) if !bytes.is_empty() => emit(index, &bytes),
            _ => missing.push(index),
        }
    }
    if missing.is_empty() {
        return Ok(());
    }

    if !generation_allowed(&target.pool).await {
        return Ok(());
    }
    tokio::time::sleep(STARTUP_DELAY).await;
    let mut failures = 0;
    for index in missing {
        if !generation_allowed(&target.pool).await {
            break;
        }
        let path = tile_path(&dir, count, index);
        let partial = path.with_extension("part.jpg");
        let at = tile_time(target.duration_sec, count, index);
        // A prune from an earlier session may have removed the directory.
        let _ = tokio::fs::create_dir_all(&dir).await;
        let made =
            match extract_thumbnail(&resolved.upstream_url, at, &partial, TILE_DEADLINE).await {
                Ok(()) => tokio::fs::rename(&partial, &path)
                    .await
                    .map_err(|e| e.to_string()),
                Err(error) => Err(error.to_string()),
            };
        match made {
            Ok(()) => {
                failures = 0;
                if let Ok(bytes) = tokio::fs::read(&path).await {
                    emit(index, &bytes);
                }
            }
            Err(error) => {
                let _ = tokio::fs::remove_file(&partial).await;
                failures += 1;
                if failures >= MAX_CONSECUTIVE_FAILURES {
                    return Err(format!("{failures} tiles in a row failed: {error}"));
                }
            }
        }
    }
    Ok(())
}

/// Missing or unreadable settings fail closed; a cache hit never needs this.
async fn generation_allowed(pool: &sqlx::SqlitePool) -> bool {
    ProfileSettingsRepository::new(pool)
        .get()
        .await
        .map(|settings| settings.generate_seek_previews)
        .unwrap_or(false)
}

/// The tile count is part of the name, so a different runtime estimate for
/// the same stream never mixes tiles from two layouts.
fn tile_path(dir: &Path, count: usize, index: usize) -> PathBuf {
    dir.join(format!("{count}-{index}.jpg"))
}

/// Remove whole stream directories, least recently used first, until the
/// cache fits in `max_bytes`. `keep` (the one in use) is never removed.
pub(crate) fn prune_cache(root: &Path, max_bytes: u64, keep: &Path) {
    let Ok(entries) = std::fs::read_dir(root) else {
        return;
    };
    let mut dirs: Vec<(SystemTime, u64, PathBuf)> = entries
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| p.is_dir())
        .map(|p| {
            let used = std::fs::metadata(p.join(USED_MARKER))
                .and_then(|m| m.modified())
                .unwrap_or(SystemTime::UNIX_EPOCH);
            (used, dir_size(&p), p)
        })
        .collect();
    let mut total: u64 = dirs.iter().map(|(_, size, _)| size).sum();
    dirs.sort_by_key(|(used, _, _)| *used);
    for (_, size, path) in dirs {
        if total <= max_bytes {
            break;
        }
        if path == keep {
            continue;
        }
        if std::fs::remove_dir_all(&path).is_ok() {
            total = total.saturating_sub(size);
        }
    }
}

fn dir_size(dir: &Path) -> u64 {
    std::fs::read_dir(dir)
        .map(|entries| {
            entries
                .filter_map(Result::ok)
                .filter_map(|e| e.metadata().ok())
                .filter(|m| m.is_file())
                .map(|m| m.len())
                .sum()
        })
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_films_and_episodes_long_enough_get_thumbnails() {
        assert!(wants_thumbnails("vod", 5_400.0));
        assert!(wants_thumbnails("episode", MIN_DURATION_SEC));
        assert!(!wants_thumbnails("live", 5_400.0));
        assert!(!wants_thumbnails("vod", 30.0));
        assert!(!wants_thumbnails("vod", f64::NAN));
    }

    fn stream_dir(root: &Path, name: &str, bytes: usize, used: SystemTime) -> PathBuf {
        let dir = root.join(name);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("10-0.jpg"), vec![0u8; bytes]).unwrap();
        let marker = std::fs::File::create(dir.join(USED_MARKER)).unwrap();
        marker.set_modified(used).unwrap();
        dir
    }

    #[test]
    fn pruning_removes_least_recently_used_streams_but_never_the_current_one() {
        let root = tempfile::tempdir().unwrap();
        let t = |s| SystemTime::UNIX_EPOCH + Duration::from_secs(s);
        let oldest = stream_dir(root.path(), "a", 100, t(1));
        let current = stream_dir(root.path(), "b", 100, t(2));
        let middle = stream_dir(root.path(), "c", 100, t(3));
        let newest = stream_dir(root.path(), "d", 100, t(4));

        prune_cache(root.path(), 250, &current);
        assert!(!oldest.exists());
        assert!(current.exists(), "the stream in use stays");
        assert!(!middle.exists());
        assert!(newest.exists());
    }

    #[test]
    fn pruning_leaves_a_cache_within_budget_alone() {
        let root = tempfile::tempdir().unwrap();
        let a = stream_dir(root.path(), "a", 100, SystemTime::now());
        prune_cache(root.path(), 1_000, Path::new("/nonexistent"));
        assert!(a.exists());
    }

    #[test]
    fn tile_names_carry_the_layout() {
        assert_eq!(
            tile_path(Path::new("/c/k"), 45, 7),
            PathBuf::from("/c/k/45-7.jpg")
        );
    }

    async fn fixture(url: &str) -> (tempfile::TempDir, ThumbnailTarget) {
        let dir = tempfile::tempdir().unwrap();
        let pool = Arc::new(
            nova_storage::init_profile_db(dir.path().join("profile.db").to_str().unwrap())
                .await
                .unwrap(),
        );
        sqlx::query(
            "INSERT INTO sources(id,name,url) VALUES (1,'Fixture','http://example.invalid/list')",
        )
        .execute(&*pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO vod_items(id,source_id,name,stream_url) VALUES (1,1,'Fixture',?)")
            .bind(url)
            .execute(&*pool)
            .await
            .unwrap();
        let target = ThumbnailTarget {
            session_id: "fixture".into(),
            pool,
            media_kind: "vod".into(),
            media_id: 1,
            duration_sec: 60.0,
            cache_root: dir.path().join("cache"),
        };
        (dir, target)
    }

    async fn refusing_provider() -> (
        String,
        Arc<std::sync::atomic::AtomicUsize>,
        tokio::task::JoinHandle<()>,
    ) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/fixture.mp4", listener.local_addr().unwrap());
        let count = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let requests = count.clone();
        let server = tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                requests.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                let mut bytes = [0; 4096];
                let _ = socket.read(&mut bytes).await;
                let _ = socket
                    .write_all(
                        b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                    )
                    .await;
            }
        });
        (url, count, server)
    }

    #[tokio::test]
    async fn defaults_serve_cached_tiles_without_any_provider_connection() {
        let (url, count, server) = refusing_provider().await;
        let (_dir, target) = fixture(&url).await;
        let cache = target.cache_root.join(content_key(&url));
        tokio::fs::create_dir_all(&cache).await.unwrap();
        tokio::fs::write(tile_path(&cache, tile_count(60.0), 0), b"cached-frame")
            .await
            .unwrap();
        let events = std::sync::Mutex::new(Vec::new());
        run_with_events(target, |event| events.lock().unwrap().push(event))
            .await
            .unwrap();
        assert_eq!(events.lock().unwrap().len(), 1);
        assert_eq!(count.load(std::sync::atomic::Ordering::SeqCst), 0);
        server.abort();
    }

    #[tokio::test]
    async fn opted_in_extraction_is_bounded_when_provider_refuses() {
        let (url, count, server) = refusing_provider().await;
        let (_dir, target) = fixture(&url).await;
        let settings = nova_core::ProfileSettings {
            generate_seek_previews: true,
            ..Default::default()
        };
        ProfileSettingsRepository::new(&target.pool)
            .set(&settings)
            .await
            .unwrap();
        let result = tokio::time::timeout(Duration::from_secs(20), run_with_events(target, |_| {}))
            .await
            .unwrap();
        assert!(result.is_err());
        assert_eq!(
            count.load(std::sync::atomic::Ordering::SeqCst),
            MAX_CONSECUTIVE_FAILURES as usize
        );
        server.abort();
    }

    #[tokio::test]
    async fn stopping_a_different_profile_does_not_cancel_the_current_session() {
        let (_dir, target) = fixture("http://example.invalid/fixture.mp4").await;
        let other = Arc::new(
            sqlx::sqlite::SqlitePoolOptions::new()
                .connect_lazy("sqlite::memory:")
                .unwrap(),
        );
        let manager = SeekThumbnailManager::new();
        struct Cancelled(Arc<std::sync::atomic::AtomicBool>);
        impl Drop for Cancelled {
            fn drop(&mut self) {
                self.0.store(true, std::sync::atomic::Ordering::SeqCst);
            }
        }
        let cancelled = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let signal = cancelled.clone();
        let (ready, started) = tokio::sync::oneshot::channel();
        let task = tauri::async_runtime::spawn(async move {
            let _guard = Cancelled(signal);
            let _ = ready.send(());
            std::future::pending::<()>().await;
        });
        started.await.unwrap();
        *manager.active.lock().await = Some(ActiveThumbnails {
            pool: target.pool.clone(),
            task,
        });
        manager.stop_for_pool(&other).await;
        assert!(manager.active.lock().await.is_some());
        assert!(!cancelled.load(std::sync::atomic::Ordering::SeqCst));
        manager.stop_for_pool(&target.pool).await;
        assert!(manager.active.lock().await.is_none());
        assert!(cancelled.load(std::sync::atomic::Ordering::SeqCst));
    }

    #[tokio::test]
    async fn unreadable_settings_do_not_allow_generation() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .connect_lazy("sqlite::memory:")
            .unwrap();
        assert!(!generation_allowed(&pool).await);
    }

    #[tokio::test]
    async fn opt_in_generates_frames_then_cache_survives_without_the_source() {
        let ffmpeg = nova_media::ffmpeg_bin();
        if tokio::process::Command::new(&ffmpeg)
            .arg("-version")
            .output()
            .await
            .is_err()
        {
            eprintln!("ffmpeg not found; skipping local generation probe");
            return;
        }
        let media = tempfile::tempdir().unwrap();
        let clip = media.path().join("clip.mp4");
        let made = tokio::process::Command::new(&ffmpeg)
            .args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=c=blue:s=160x90:r=1:d=60",
                "-c:v",
                "mpeg4",
                "-g",
                "1",
            ])
            .arg(&clip)
            .kill_on_drop(true)
            .status()
            .await
            .unwrap();
        assert!(made.success());
        let (_dir, target) = fixture(clip.to_str().unwrap()).await;
        let pool = target.pool.clone();
        let cache_root = target.cache_root.clone();
        let mut settings = nova_core::ProfileSettings {
            generate_seek_previews: true,
            ..Default::default()
        };
        ProfileSettingsRepository::new(&pool)
            .set(&settings)
            .await
            .unwrap();
        let events = std::sync::Mutex::new(Vec::new());
        run_with_events(target, |event| events.lock().unwrap().push(event))
            .await
            .unwrap();
        assert_eq!(events.lock().unwrap().len(), tile_count(60.0));
        assert!(events
            .lock()
            .unwrap()
            .iter()
            .all(|event| event.data_url.starts_with("data:image/jpeg;base64,/9j/")));
        settings.generate_seek_previews = false;
        ProfileSettingsRepository::new(&pool)
            .set(&settings)
            .await
            .unwrap();
        tokio::fs::remove_file(clip).await.unwrap();
        let cached = ThumbnailTarget {
            session_id: "cached".into(),
            pool,
            media_kind: "vod".into(),
            media_id: 1,
            duration_sec: 60.0,
            cache_root,
        };
        events.lock().unwrap().clear();
        run_with_events(cached, |event| events.lock().unwrap().push(event))
            .await
            .unwrap();
        assert_eq!(events.lock().unwrap().len(), tile_count(60.0));
    }
}
