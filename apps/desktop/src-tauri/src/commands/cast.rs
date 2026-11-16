//! Google Cast commands: find devices, play the current title on one, and
//! drive it. State relay and progress live in `cast_session`.

use nova_cast::CastClient;
use nova_hls_proxy::PlaybackRoute;
use nova_storage::{PlaybackRepository, WatchHistoryRepository};
use serde::Serialize;
use tauri::{AppHandle, State};

use crate::cast_session::{
    describe_error, load_request, needs_transcode, ActiveCast, CastDeviceInfo, CastStatus,
    ProgressTarget,
};
use crate::ipc::ApiError;
use crate::state::AppState;

use super::require_profile_pool;

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct CastEngageResult {
    pub proxy_token: String,
    pub device_name: String,
}

/// Start (`true`) or stop looking for Cast devices.
#[tauri::command]
pub async fn cast_discovery(
    active: bool,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), ApiError> {
    state.casting.set_discovery(&app, active).await;
    Ok(())
}

#[tauri::command]
pub async fn cast_devices(state: State<'_, AppState>) -> Result<Vec<CastDeviceInfo>, ApiError> {
    Ok(state.casting.device_list().await)
}

/// Play a title on a Cast device. `position_sec` is where a buffered title
/// starts; negative means the saved resume position. `source_video_codec`
/// is what local playback decoded, since the proxy's quick probe often
/// can't tell (asking the provider again would cost a connection).
#[tauri::command]
#[allow(clippy::too_many_arguments)] // Tauri commands take flat args by design.
pub async fn cast_engage(
    profile_id: String,
    media_kind: String,
    media_id: i64,
    device_id: String,
    position_sec: f64,
    title: String,
    subtitle: Option<String>,
    source_video_codec: Option<String>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<CastEngageResult, ApiError> {
    let proxy = state
        .proxy
        .clone()
        .ok_or_else(|| ApiError::Internal("casting isn't available".into()))?;
    let device = state
        .casting
        .device(&device_id)
        .await
        .ok_or_else(|| ApiError::NotFound("That device is no longer on the network".into()))?;

    // One cast at a time: a new one replaces what is playing.
    if let Some(old) = state.casting.take().await {
        end_cast(&state, old).await;
    }

    let epoch = state.page_epoch();
    let pool = require_profile_pool(&profile_id, &state).await?;
    let resolved = PlaybackRepository::new(&pool)
        .resolve_stream_url(&media_kind, media_id)
        .await?;
    let live = media_kind == "live";
    let register = |route: Option<PlaybackRoute>| {
        let sessions = state.hls_sessions.clone();
        let url = resolved.upstream_url.clone();
        async move {
            sessions.register(url, live, route).await.map_err(|e| {
                ApiError::Internal(nova_core::redact_urls(&format!("cast session failed: {e}")))
            })
        }
    };
    let mut info = register(None).await?;
    let codec = info.video_codec.clone().or(source_video_codec);
    if needs_transcode(codec.as_deref(), device.model.as_deref(), info.route) {
        state.hls_sessions.release(&info.token).await;
        info = register(Some(PlaybackRoute::TranscodeHls)).await?;
    }
    let token = info.token.clone();

    let start_at = if live {
        None
    } else if position_sec >= 0.0 {
        Some(position_sec)
    } else {
        WatchHistoryRepository::new(&pool)
            .resume_position(&media_kind, media_id)
            .await
            .ok()
            .flatten()
            .filter(|resume| !resume.completed)
            .map(|resume| resume.position_sec)
    };

    let started = async {
        let link = proxy
            .open_cast(&token, device.ip)
            .await
            .map_err(|e| format!("Couldn't share the stream with {}: {e}", device.name))?;
        let client = CastClient::connect(device.ip, device.port)
            .await
            .map_err(|e| describe_error(&e, &device.name))?;
        client
            .launch()
            .await
            .map_err(|e| describe_error(&e, &device.name))?;
        let request = load_request(
            info.kind,
            info.route,
            link.url,
            info.container.as_deref(),
            live,
            title,
            subtitle,
            start_at,
        );
        let first = client
            .load(&request)
            .await
            .map_err(|e| describe_error(&e, &device.name))?;
        Ok::<_, String>((client, first))
    }
    .await;

    let undo = |state: &AppState| {
        let token = token.clone();
        let proxy = proxy.clone();
        let sessions = state.hls_sessions.clone();
        async move {
            proxy.close_casts_of(&token).await;
            sessions.release(&token).await;
        }
    };
    let (client, first) = match started {
        Ok(started) => started,
        Err(message) => {
            tracing::warn!(device = %device.name, "cast failed: {message}");
            undo(&state).await;
            return Err(ApiError::Internal(message));
        }
    };
    if state.page_epoch() != epoch {
        // Asked for by a page that reloaded meanwhile.
        let _ = client.stop_app().await;
        client.disconnect().await;
        undo(&state).await;
        return Err(ApiError::Internal("the page reloaded".into()));
    }

    *state.cast_activity.lock().await = Some(state.own_playback(token.clone(), epoch));
    let progress = ProgressTarget {
        pool,
        media_kind,
        media_id,
    };
    let replaced = state
        .casting
        .start(
            &app,
            client,
            token.clone(),
            device.name.clone(),
            live,
            Some(first),
            Some(progress),
        )
        .await;
    if let Some(replaced) = replaced {
        // Another engage finished in between; this one wins.
        end_cast(&state, replaced).await;
    }
    // The TV has playback: it writes the progress, the local session holds.
    state.playback.set_remote(true);
    Ok(CastEngageResult {
        proxy_token: token,
        device_name: device.name,
    })
}

/// Stop casting: the TV quits its player, and the stream is released.
#[tauri::command]
pub async fn cast_disengage(
    proxy_token: Option<String>,
    state: State<'_, AppState>,
) -> Result<(), ApiError> {
    // A token ends only its own cast: a late stop for a replaced cast must
    // not end the one that replaced it.
    let active = match &proxy_token {
        Some(token) => state.casting.take_if(token).await,
        None => state.casting.take().await,
    };
    if let Some(active) = active {
        end_cast(&state, active).await;
        state.playback.set_remote(false);
    }
    {
        let mut activity = state.cast_activity.lock().await;
        let ours = match &proxy_token {
            Some(token) => activity.as_ref().is_some_and(|owned| &owned.token == token),
            None => true,
        };
        if ours {
            activity.take();
        }
    }
    if let Some(token) = proxy_token {
        release_cast_stream(&state, &token).await;
    }
    Ok(())
}

/// Stop a cast and release what it played.
pub(crate) async fn end_cast(state: &AppState, active: ActiveCast) {
    let token = active.proxy_token.clone();
    active.end().await;
    release_cast_stream(state, &token).await;
}

async fn release_cast_stream(state: &AppState, token: &str) {
    if let Some(proxy) = &state.proxy {
        proxy.close_casts_of(token).await;
    }
    state.hls_sessions.release(token).await;
    state.release_stream_activity(token).await;
}

async fn active_client(state: &AppState) -> Result<std::sync::Arc<CastClient>, ApiError> {
    state
        .casting
        .with_active(|active| active.client.clone())
        .await
        .ok_or_else(|| ApiError::NotFound("nothing is casting".into()))
}

fn control_error(e: nova_cast::CastError) -> ApiError {
    ApiError::Internal(format!("the TV didn't take the command: {e}"))
}

/// Play (`paused: false`) or pause on the TV. Explicit rather than a toggle:
/// the last status can be a moment behind the TV.
#[tauri::command]
pub async fn cast_set_paused(paused: bool, state: State<'_, AppState>) -> Result<(), ApiError> {
    let client = active_client(&state).await?;
    if paused {
        client.pause().await.map_err(control_error)?;
    } else {
        client.play().await.map_err(control_error)?;
    }
    Ok(())
}

#[tauri::command]
pub async fn cast_seek_absolute(
    position_sec: f64,
    state: State<'_, AppState>,
) -> Result<(), ApiError> {
    let client = active_client(&state).await?;
    client.seek(position_sec).await.map_err(control_error)?;
    Ok(())
}

#[tauri::command]
pub async fn cast_set_volume(volume: f64, state: State<'_, AppState>) -> Result<(), ApiError> {
    let client = active_client(&state).await?;
    client.set_volume(volume).await.map_err(control_error)
}

#[tauri::command]
pub async fn cast_set_mute(muted: bool, state: State<'_, AppState>) -> Result<(), ApiError> {
    let client = active_client(&state).await?;
    client.set_muted(muted).await.map_err(control_error)
}

#[tauri::command]
pub async fn cast_status(state: State<'_, AppState>) -> Result<Option<CastStatus>, ApiError> {
    Ok(state.casting.with_active(|active| active.status()).await)
}
