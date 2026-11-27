//! Settings-section commands (cleanup phase): profile editing, source
//! management, whisper-model + transcription-cache maintenance, and app info.

use std::path::Path;
use std::sync::Arc;
use tokio::sync::Semaphore;

use nova_artwork::ArtworkCache;
use nova_core::Profile;
use nova_storage::{ProfileRepository, SourceRepository, TranscriptRepository};
use nova_transcribe::{default_model, model_paths};
use serde::Serialize;
use tauri::{AppHandle, State};

use super::require_profile_pool;
use super::transcription::{app_data_dir, transcripts_dir, whisper_models_dir};
use crate::ipc::ApiError;
use crate::state::AppState;

// ── Profile ─────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn update_profile(
    id: String,
    name: String,
    avatar_color: String,
    state: State<'_, AppState>,
) -> Result<Profile, ApiError> {
    if name.trim().is_empty() {
        return Err(ApiError::Conflict("name cannot be empty".into()));
    }
    ProfileRepository::new(&state.pool)
        .update(&id, name.trim(), &avatar_color)
        .await
        .map_err(Into::into)
}

// ── Sources ───────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn delete_source(
    profile_id: String,
    source_id: i64,
    state: State<'_, AppState>,
) -> Result<(), ApiError> {
    let pool = require_profile_pool(&profile_id, &state).await?;
    // Stop queued/running work for the source before its rows disappear.
    if let Some(jobs) = state.existing_jobs(&profile_id).await {
        jobs.cancel_source(source_id).await;
    }
    SourceRepository::new(&pool)
        .delete(source_id)
        .await
        .map_err(Into::into)
}

/// Manual (0, the default) or one of the intervals Settings offers, in hours.
fn valid_auto_refresh(hours: i64) -> bool {
    [0, 6, 12, 24, 168].contains(&hours)
}

#[tauri::command]
pub async fn set_source_auto_refresh(
    profile_id: String,
    source_id: i64,
    hours: i64,
    state: State<'_, AppState>,
) -> Result<(), ApiError> {
    if !valid_auto_refresh(hours) {
        return Err(ApiError::InvalidInput(
            "Unsupported refresh interval.".into(),
        ));
    }
    let pool = require_profile_pool(&profile_id, &state).await?;
    SourceRepository::new(&pool)
        .set_auto_refresh(source_id, hours)
        .await
        .map_err(Into::into)
}

// ── Transcription model + cache ────────────────────────────────────────────────

#[tauri::command]
pub async fn remove_whisper_model(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), ApiError> {
    let dir = whisper_models_dir(&app)?;
    let paths = model_paths(&dir, &default_model());
    state
        .model_runtime
        .mutate(default_model().id, async move {
            for result in [
                tokio::fs::remove_file(&paths.ggml).await,
                tokio::fs::remove_dir_all(&paths.coreml_dir).await,
            ] {
                if let Err(error) = result {
                    if error.kind() != std::io::ErrorKind::NotFound {
                        return Err(ApiError::Internal(
                            "could not remove model artifacts".into(),
                        ));
                    }
                }
            }
            Ok(())
        })
        .await
        .map_err(super::models::runtime_api_error)?
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct CacheStats {
    #[cfg_attr(test, ts(type = "number"))]
    pub transcripts: i64,
    #[cfg_attr(test, ts(type = "number"))]
    pub bytes: u64,
}

#[tauri::command]
pub async fn get_transcription_cache_stats(
    profile_id: String,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<CacheStats, ApiError> {
    let pool = require_profile_pool(&profile_id, &state).await?;
    let transcripts = TranscriptRepository::new(&pool).count().await?;
    let dir = transcripts_dir(&app)?;
    let bytes = cache_io(move || dir_size(&dir)).await?;
    Ok(CacheStats { transcripts, bytes })
}

#[tauri::command]
pub async fn clear_transcription_cache(
    profile_id: String,
    state: State<'_, AppState>,
) -> Result<(), ApiError> {
    let pool = require_profile_pool(&profile_id, &state).await?;
    let paths = TranscriptRepository::new(&pool).clear_all().await?;
    cache_io(move || {
        for path in paths {
            let _ = std::fs::remove_file(path);
        }
    })
    .await
}

// ── Artwork cache ─────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct ArtworkCacheStats {
    #[cfg_attr(test, ts(type = "number"))]
    pub files: u64,
    #[cfg_attr(test, ts(type = "number"))]
    pub bytes: u64,
}

fn artwork_error(e: nova_artwork::ArtworkError) -> ApiError {
    ApiError::Internal(e.to_string())
}

/// Size of the on-disk artwork cache (shared by every profile).
#[tauri::command]
pub async fn get_artwork_cache_stats(
    cache: State<'_, Arc<ArtworkCache>>,
) -> Result<ArtworkCacheStats, ApiError> {
    let stats = cache.stats().await.map_err(artwork_error)?;
    Ok(ArtworkCacheStats {
        files: stats.files,
        bytes: stats.bytes,
    })
}

/// Empty the artwork cache; images are downloaded again as they are shown.
#[tauri::command]
pub async fn clear_artwork_cache(cache: State<'_, Arc<ArtworkCache>>) -> Result<(), ApiError> {
    cache.clear().await.map_err(artwork_error)
}

// ── App info ──────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub version: String,
    pub data_dir: String,
    pub transcripts_bytes: u64,
    pub models_bytes: u64,
}

#[tauri::command]
pub async fn get_app_info(app: AppHandle) -> Result<AppInfo, ApiError> {
    let data = app_data_dir(&app)?;
    let transcripts = transcripts_dir(&app)?;
    let models = whisper_models_dir(&app)?;
    let (transcripts_bytes, models_bytes) =
        cache_io(move || (dir_size(&transcripts), dir_size(&models))).await?;
    Ok(AppInfo {
        version: app.package_info().version.to_string(),
        data_dir: data.to_string_lossy().into_owned(),
        transcripts_bytes,
        models_bytes,
    })
}

// A cache can contain thousands of small files. Keep filesystem walks/deletes
// off Tokio's runtime and bound concurrent maintenance, including cancelled IPCs.
static CACHE_IO: Semaphore = Semaphore::const_new(1);

async fn cache_io<T: Send + 'static>(
    operation: impl FnOnce() -> T + Send + 'static,
) -> Result<T, ApiError> {
    let permit = CACHE_IO
        .acquire()
        .await
        .map_err(|_| ApiError::Internal("Cache maintenance is unavailable.".into()))?;
    tokio::task::spawn_blocking(move || {
        // spawn_blocking cannot be aborted after starting. The worker owns the
        // permit so dropping its waiter never admits a second concurrent walk.
        let _permit = permit;
        operation()
    })
    .await
    .map_err(|_| ApiError::Internal("Cache maintenance couldn’t complete.".into()))
}

/// Recursive on-disk size of `dir` in bytes (0 if it doesn't exist).
fn dir_size(dir: &Path) -> u64 {
    let mut pending = vec![dir.to_path_buf()];
    let mut total = 0_u64;
    while let Some(directory) = pending.pop() {
        let Ok(entries) = std::fs::read_dir(directory) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_symlink() {
                continue;
            }
            if kind.is_dir() {
                pending.push(entry.path());
            } else if kind.is_file() {
                if let Ok(meta) = entry.metadata() {
                    total = total.saturating_add(meta.len());
                }
            }
        }
    }
    total
}

#[cfg(test)]
mod auto_refresh_tests {
    #[test]
    fn only_manual_and_the_offered_intervals_are_accepted() {
        for hours in [0, 6, 12, 24, 168] {
            assert!(super::valid_auto_refresh(hours));
        }
        for hours in [-1, 1, 48, 10_000] {
            assert!(!super::valid_auto_refresh(hours));
        }
    }
}

#[cfg(test)]
mod cache_maintenance_tests {
    use super::*;
    use std::time::Duration;

    #[tokio::test]
    async fn accounts_nested_files_and_missing_directories() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("cache");
        std::fs::create_dir_all(root.join("nested/deeper")).unwrap();
        std::fs::write(root.join("top"), b"abc").unwrap();
        std::fs::write(root.join("nested/deeper/item"), b"12345").unwrap();
        let absent = temp.path().join("missing");
        let sizes = cache_io(move || (dir_size(&root), dir_size(&absent)))
            .await
            .unwrap();
        assert_eq!(sizes, (8, 0));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn skips_directory_and_file_symlinks_including_cycles() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("cache");
        std::fs::create_dir(&root).unwrap();
        let outside = temp.path().join("outside");
        std::fs::create_dir(&outside).unwrap();
        std::fs::write(root.join("real"), b"abc").unwrap();
        std::fs::write(outside.join("private"), b"not in the cache").unwrap();
        std::os::unix::fs::symlink(&outside, root.join("external-directory")).unwrap();
        std::os::unix::fs::symlink(outside.join("private"), root.join("external-file")).unwrap();
        std::os::unix::fs::symlink(&root, root.join("cycle")).unwrap();
        assert_eq!(cache_io(move || dir_size(&root)).await.unwrap(), 3);
    }

    #[tokio::test(flavor = "current_thread")]
    async fn cancelled_waiter_does_not_free_the_running_workers_slot() {
        let (started_tx, started_rx) = tokio::sync::oneshot::channel();
        let (finish_tx, finish_rx) = std::sync::mpsc::channel();
        let first = tokio::spawn(cache_io(move || {
            let _ = started_tx.send(());
            finish_rx.recv_timeout(Duration::from_secs(5)).unwrap();
        }));
        tokio::time::timeout(Duration::from_secs(5), started_rx)
            .await
            .unwrap()
            .unwrap();
        // This single-threaded runtime continues driving futures while the
        // worker is blocked, and cancellation cannot create an extra worker.
        first.abort();
        let _ = first.await;
        let (second_tx, mut second_rx) = tokio::sync::oneshot::channel();
        let second = tokio::spawn(cache_io(move || second_tx.send(7).unwrap()));
        assert!(
            tokio::time::timeout(Duration::from_millis(20), &mut second_rx)
                .await
                .is_err()
        );
        finish_tx.send(()).unwrap();
        assert_eq!(second_rx.await.unwrap(), 7);
        second.await.unwrap().unwrap();
    }
}
