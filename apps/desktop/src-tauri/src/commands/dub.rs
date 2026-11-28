//! The dub in the player: the languages offered, start, stop and status (see
//! `crate::dub_session`).

use nova_storage::PlaybackRepository;
use tauri::{AppHandle, State};

use crate::dub_session::{DubLanguage, DubRequest, DubStatus};
use crate::ipc::ApiError;
use crate::state::AppState;

use super::require_profile_pool;
use super::transcription::app_data_dir;

/// The languages the playing title can be dubbed into (none when the dub
/// environment is not installed).
#[tauri::command]
pub async fn dub_languages(
    track_lang: Option<String>,
    app: AppHandle,
) -> Result<Vec<DubLanguage>, ApiError> {
    Ok(crate::dub_session::languages(
        &app_data_dir(&app)?,
        track_lang.as_deref(),
    ))
}

/// Dub the native player's title into `lang` as it plays: adds the dub as an
/// audio track and switches to it. Returns the track's name.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn start_dub(
    token: String,
    profile_id: String,
    media_kind: String,
    media_id: i64,
    audio_track_index: Option<u32>,
    track_lang: Option<String>,
    lang: String,
    duration_sec: f64,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<String, ApiError> {
    let pool = require_profile_pool(&profile_id, &state).await?;
    let resolved = PlaybackRepository::new(&pool)
        .resolve_stream_url(&media_kind, media_id)
        .await
        .map_err(|e| ApiError::Internal(nova_core::redact_urls(&e.to_string())))?;
    let content_key = crate::caption_session::content_key(&resolved.upstream_url);
    state
        .dub_sessions
        .start(
            &app,
            DubRequest {
                profile_id,
                media_kind,
                media_id,
                audio_track_index,
                track_lang,
                lang,
                player_token: token,
                duration_sec,
            },
            pool,
            resolved.upstream_url,
            content_key,
        )
        .await
        .map_err(ApiError::Internal)
}

#[tauri::command]
pub async fn stop_dub(state: State<'_, AppState>) -> Result<(), ApiError> {
    state.dub_sessions.stop(&state.hls_sessions).await;
    Ok(())
}

#[tauri::command]
pub async fn dub_status(state: State<'_, AppState>) -> Result<Option<DubStatus>, ApiError> {
    Ok(state.dub_sessions.status().await)
}
