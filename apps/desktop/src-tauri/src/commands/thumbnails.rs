//! Seek-bar thumbnails for the player (see `thumbnail_session`).

use tauri::{AppHandle, Manager, State};

use crate::ipc::ApiError;
use crate::state::AppState;
use crate::thumbnail_session::ThumbnailTarget;

use super::require_profile_pool;

/// Start making thumbnails for the item that is playing; tiles arrive as
/// `player:thumbnail` events. Replaces any running session. Live channels
/// and short items are accepted and ignored.
#[tauri::command]
pub async fn start_seek_thumbnails(
    session_id: String,
    profile_id: String,
    media_kind: String,
    media_id: i64,
    duration_sec: f64,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<(), ApiError> {
    let epoch = state.page_epoch();
    let pool = require_profile_pool(&profile_id, &state).await?;
    let cache_root = app
        .path()
        .app_cache_dir()
        .map_err(|e| ApiError::Internal(e.to_string()))?
        .join("seek-thumbs");
    state
        .seek_thumbnails
        .start(
            app.clone(),
            ThumbnailTarget {
                session_id,
                pool,
                media_kind,
                media_id,
                duration_sec,
                cache_root,
            },
            || state.page_epoch() == epoch,
        )
        .await;
    Ok(())
}

#[tauri::command]
pub async fn stop_seek_thumbnails(state: State<'_, AppState>) -> Result<(), ApiError> {
    state.seek_thumbnails.stop().await;
    Ok(())
}
