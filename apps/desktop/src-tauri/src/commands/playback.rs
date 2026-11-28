//! Phase 5 - Playback commands.
//!
//! - `resolve_stream` is the entry point: given `(media_kind, media_id)` it
//!   looks up the upstream URL in the per-profile DB, asks the HLS proxy to
//!   classify and (if needed) start a remuxer, and returns the URL + kind
//!   the player should consume.
//! - `stop_playback` releases the proxy session when the player closes -
//!   killing any ffmpeg child and removing its temp dir.
//! - `record_watch_progress` is called periodically while the player is open
//!   so the Continue Watching shelf and the player's resume hint stay current.
//!   `caption_mode` is the user's caption selection (always 'off' in Phase 5).
//! - `get_resume_position` returns the last position for a media item, used
//!   when opening the player to seek to where the user left off.
//! - `get_proxy_port` is kept for compatibility while the frontend transitions
//!   to `resolve_stream`; will be removed once nothing references it.

use nova_hls_proxy::{PlaybackKind, PlaybackRoute, SessionInfo};
use nova_mpv_player::{MpvOpenOptions, MpvOpenResult, MpvPlayerState};
use nova_storage::{PlaybackRepository, ResumePosition, WatchHistoryRepository};
use serde::Serialize;
use tauri::{AppHandle, State};

use crate::airplay_progress::AirPlayProgress;
use crate::ipc::ApiError;
use crate::state::AppState;

use std::sync::Arc;

use super::require_profile_pool;

#[tauri::command]
pub fn get_proxy_port(state: State<'_, AppState>) -> u16 {
    state.hls_proxy_port
}

#[tauri::command]
pub async fn mpv_open_stream(
    profile_id: String,
    media_kind: String,
    media_id: i64,
    title: String,
    start_sec: Option<f64>,
    state: State<'_, AppState>,
) -> Result<MpvOpenResult, ApiError> {
    if start_sec.is_some_and(|start| !start.is_finite() || start < 0.0) {
        return Err(ApiError::InvalidInput(
            "startSec must be finite and non-negative".into(),
        ));
    }
    let epoch = state.page_epoch();
    let pool = require_profile_pool(&profile_id, &state).await?;
    let resolved = PlaybackRepository::new(&pool)
        .resolve_stream_url(&media_kind, media_id)
        .await?;

    let opened = state
        .mpv_engine
        .open(MpvOpenOptions {
            url: resolved.upstream_url,
            title,
            user_agent: Some("Mozilla/5.0 (compatible; nova-iptv/1.0)".to_string()),
        })
        .map_err(|e| {
            ApiError::Internal(nova_core::redact_urls(&format!(
                "native player failed: {e}"
            )))
        })?;
    *state.mpv_activity.lock().await = Some(state.own_playback(opened.token.clone(), epoch));
    // Only now that the new file opened: the coordinator writes where the
    // previous item stopped (its last observed position), then tracks this
    // one. A failed open leaves the previous session tracked.
    state
        .playback
        .begin(opened.token.clone(), pool, media_kind, media_id, start_sec)
        .await;
    if state.page_epoch() != epoch {
        // The page that asked for this reloaded meanwhile: nobody will show
        // or close it.
        state.playback.finish(Some(&opened.token)).await;
        let _ = state.mpv_engine.close(&opened.token);
        let mut activity = state.mpv_activity.lock().await;
        if activity.as_ref().is_some_and(|a| a.token == opened.token) {
            activity.take();
        }
        return Err(ApiError::Internal("the page reloaded".into()));
    }
    Ok(opened)
}

#[tauri::command]
pub async fn mpv_close(token: String, state: State<'_, AppState>) -> Result<(), ApiError> {
    // Final progress write while the position is still known.
    state.playback.finish(Some(&token)).await;
    state.dub_sessions.stop(&state.hls_sessions).await;
    let closed = state.mpv_engine.close(&token);
    // A stale token belongs to a replaced session: the live session keeps its
    // playback guard. Any other outcome ends native playback for resource
    // purposes, so an engine error cannot suspend background work forever.
    if !matches!(closed, Err(nova_mpv_player::MpvError::TokenMismatch)) {
        state.mpv_activity.lock().await.take();
    }
    closed.map_err(|e| ApiError::Internal(format!("native player close failed: {e}")))
}

/// The user's caption selection for the native session, persisted with its
/// progress by the playback coordinator.
#[tauri::command]
pub async fn playback_caption_mode(
    token: String,
    caption_mode: Option<String>,
    state: State<'_, AppState>,
) -> Result<(), ApiError> {
    state.playback.set_caption_mode(&token, caption_mode);
    Ok(())
}

/// Startup clock for captions; null while the coordinator is applying resume.
#[tauri::command]
pub async fn playback_caption_position(
    token: String,
    state: State<'_, AppState>,
) -> Result<Option<f64>, ApiError> {
    let snapshot = state
        .mpv_engine
        .state(Some(&token))
        .map_err(|e| ApiError::Internal(format!("native player state failed: {e}")))?;
    state.playback.observe(snapshot).await;
    Ok(state.playback.caption_position(&token).await)
}

#[tauri::command]
pub async fn mpv_player_state(
    token: Option<String>,
    state: State<'_, AppState>,
) -> Result<MpvPlayerState, ApiError> {
    state
        .mpv_engine
        .state(token.as_deref())
        .map_err(|e| ApiError::Internal(format!("native player state failed: {e}")))
}

#[tauri::command]
pub async fn mpv_toggle_pause(token: String, state: State<'_, AppState>) -> Result<(), ApiError> {
    state
        .mpv_engine
        .toggle_pause(&token)
        .map_err(|e| ApiError::Internal(format!("native player pause failed: {e}")))
}

#[tauri::command]
pub async fn mpv_seek_relative(
    token: String,
    delta_sec: f64,
    state: State<'_, AppState>,
) -> Result<(), ApiError> {
    state
        .mpv_engine
        .seek_relative(&token, delta_sec)
        .map_err(|e| ApiError::Internal(format!("native player seek failed: {e}")))
}

#[tauri::command]
pub async fn mpv_seek_absolute(
    token: String,
    position_sec: f64,
    state: State<'_, AppState>,
) -> Result<(), ApiError> {
    state
        .mpv_engine
        .seek_absolute(&token, position_sec)
        .map_err(|e| ApiError::Internal(format!("native player seek failed: {e}")))
}

#[tauri::command]
pub async fn mpv_seek_live_edge(token: String, state: State<'_, AppState>) -> Result<(), ApiError> {
    state
        .mpv_engine
        .seek_live_edge(&token)
        .map_err(|e| ApiError::Internal(format!("native player live seek failed: {e}")))
}

#[tauri::command]
pub async fn mpv_set_volume(
    token: String,
    volume: f64,
    state: State<'_, AppState>,
) -> Result<(), ApiError> {
    state
        .mpv_engine
        .set_volume(&token, volume)
        .map_err(|e| ApiError::Internal(format!("native player volume failed: {e}")))
}

#[tauri::command]
pub async fn mpv_set_mute(
    token: String,
    muted: bool,
    state: State<'_, AppState>,
) -> Result<(), ApiError> {
    state
        .mpv_engine
        .set_mute(&token, muted)
        .map_err(|e| ApiError::Internal(format!("native player mute failed: {e}")))
}

#[tauri::command]
pub async fn mpv_set_audio_track(
    token: String,
    id: String,
    state: State<'_, AppState>,
) -> Result<(), ApiError> {
    state
        .mpv_engine
        .set_audio_track(&token, &id)
        .map_err(|e| ApiError::Internal(format!("native player audio track failed: {e}")))
}

#[tauri::command]
pub async fn mpv_set_subtitle_track(
    token: String,
    id: String,
    state: State<'_, AppState>,
) -> Result<(), ApiError> {
    state
        .mpv_engine
        .set_subtitle_track(&token, &id)
        .map_err(|e| ApiError::Internal(format!("native player subtitle track failed: {e}")))
}

/// Audio offset in seconds (positive plays the sound later), ±10 s.
#[tauri::command]
pub async fn mpv_set_audio_delay(
    token: String,
    seconds: f64,
    state: State<'_, AppState>,
) -> Result<(), ApiError> {
    state
        .mpv_engine
        .set_audio_delay(&token, seconds)
        .map_err(|e| ApiError::Internal(format!("native player audio delay failed: {e}")))
}

/// Subtitle offset in seconds (positive shows them later), ±10 s.
#[tauri::command]
pub async fn mpv_set_sub_delay(
    token: String,
    seconds: f64,
    state: State<'_, AppState>,
) -> Result<(), ApiError> {
    state
        .mpv_engine
        .set_sub_delay(&token, seconds)
        .map_err(|e| ApiError::Internal(format!("native player subtitle delay failed: {e}")))
}

#[tauri::command]
pub async fn mpv_set_video_track(
    token: String,
    id: String,
    state: State<'_, AppState>,
) -> Result<(), ApiError> {
    state
        .mpv_engine
        .set_video_track(&token, &id)
        .map_err(|e| ApiError::Internal(format!("native player video track failed: {e}")))
}

#[tauri::command]
pub async fn mpv_set_speed(
    token: String,
    speed: f64,
    state: State<'_, AppState>,
) -> Result<(), ApiError> {
    state
        .mpv_engine
        .set_speed(&token, speed)
        .map_err(|e| ApiError::Internal(format!("native player speed failed: {e}")))
}

#[tauri::command]
pub async fn mpv_frame_step(
    token: String,
    forward: bool,
    state: State<'_, AppState>,
) -> Result<(), ApiError> {
    state
        .mpv_engine
        .frame_step(&token, forward)
        .map_err(|e| ApiError::Internal(format!("native player frame step failed: {e}")))
}

#[tauri::command]
pub async fn mpv_request_redraw(state: State<'_, AppState>) -> Result<(), ApiError> {
    state
        .mpv_engine
        .request_redraw()
        .map_err(|e| ApiError::Internal(format!("native player redraw failed: {e}")))
}

#[tauri::command]
pub async fn mpv_set_video_rect(
    rect: Option<nova_mpv_player::VideoRect>,
    state: State<'_, AppState>,
) -> Result<(), ApiError> {
    state
        .mpv_engine
        .set_video_rect(rect)
        .map_err(|e| ApiError::Internal(format!("native player video rect failed: {e}")))
}

/// Response from [`resolve_stream`]. `kind` tells the player whether to
/// attach hls.js (`"hls"`) or use the native `<video>` element (`"file"`).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedStream {
    pub url: String,
    pub kind: PlaybackKind,
    pub route: PlaybackRoute,
    pub token: String,
    pub supports_seek: bool,
    pub duration_sec: Option<f64>,
    pub source_lang: Option<String>,
    pub container: Option<String>,
    pub video_codec: Option<String>,
    pub audio_codec: Option<String>,
    pub width: Option<i64>,
    pub height: Option<i64>,
    pub fallback_reason: Option<String>,
    pub caption_state: CaptionState,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptionState {
    pub source: CaptionAssetState,
    pub translation: CaptionAssetState,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CaptionAssetState {
    Unavailable,
    Pending,
    Ready,
}

impl CaptionState {
    fn unavailable() -> Self {
        Self {
            source: CaptionAssetState::Unavailable,
            translation: CaptionAssetState::Unavailable,
        }
    }
}

#[tauri::command]
pub async fn resolve_stream(
    profile_id: String,
    media_kind: String, // 'live' | 'vod' | 'episode'
    media_id: i64,
    route_override: Option<PlaybackRoute>,
    state: State<'_, AppState>,
) -> Result<ResolvedStream, ApiError> {
    let epoch = state.page_epoch();
    let pool = require_profile_pool(&profile_id, &state).await?;
    let resolved = PlaybackRepository::new(&pool)
        .resolve_stream_url(&media_kind, media_id)
        .await?;

    let is_live = media_kind == "live";
    let SessionInfo {
        token,
        kind,
        route,
        supports_seek,
        duration_sec,
        container,
        video_codec,
        audio_codec,
        width,
        height,
        fallback_reason,
    } = state
        .hls_sessions
        .register(resolved.upstream_url.clone(), is_live, route_override)
        .await
        .map_err(|e| {
            ApiError::Internal(nova_core::redact_urls(&format!(
                "playback session failed: {e}"
            )))
        })?;

    let url = match kind {
        PlaybackKind::Hls => format!(
            "http://127.0.0.1:{}/stream/{}/master.m3u8",
            state.hls_proxy_port, token,
        ),
        PlaybackKind::File => format!(
            "http://127.0.0.1:{}/stream/{}/file",
            state.hls_proxy_port, token,
        ),
    };

    state.track_stream_activity(token.clone(), epoch).await;
    if state.page_epoch() != epoch {
        // Opened for a page that reloaded meanwhile.
        state.hls_sessions.release(&token).await;
        state.release_stream_activity(&token).await;
        return Err(ApiError::Internal("the page reloaded".into()));
    }

    Ok(ResolvedStream {
        url,
        kind,
        route,
        token,
        supports_seek,
        duration_sec,
        source_lang: resolved.source_lang,
        container,
        video_codec,
        audio_codec,
        width,
        height,
        fallback_reason,
        caption_state: CaptionState::unavailable(),
    })
}

#[tauri::command]
pub async fn stop_playback(token: String, state: State<'_, AppState>) -> Result<(), ApiError> {
    state.hls_sessions.release(&token).await;
    state.release_stream_activity(&token).await;
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResumeInfo {
    pub position_sec: f64,
    pub duration_sec: Option<f64>,
    pub completed: bool,
}

impl From<ResumePosition> for ResumeInfo {
    fn from(r: ResumePosition) -> Self {
        Self {
            position_sec: r.position_sec,
            duration_sec: r.duration_sec,
            completed: r.completed,
        }
    }
}

#[tauri::command]
#[allow(clippy::too_many_arguments)] // Tauri commands take flat args by design.
pub async fn record_watch_progress(
    profile_id: String,
    media_kind: String, // 'vod' | 'episode' | 'live'
    media_id: i64,
    position_sec: f64,
    duration_sec: Option<f64>,
    completed: bool,
    caption_mode: Option<String>,
    state: State<'_, AppState>,
) -> Result<(), ApiError> {
    let pool = require_profile_pool(&profile_id, &state).await?;
    // Movie progress lands on the canonical entity (repository write-through);
    // the player still addresses the transient row.
    WatchHistoryRepository::new(&pool)
        .record_progress(
            &media_kind,
            media_id,
            position_sec,
            duration_sec,
            completed,
            caption_mode.as_deref(),
        )
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn get_resume_position(
    profile_id: String,
    media_kind: String,
    media_id: i64,
    state: State<'_, AppState>,
) -> Result<Option<ResumeInfo>, ApiError> {
    let pool = require_profile_pool(&profile_id, &state).await?;
    let info = WatchHistoryRepository::new(&pool)
        .resume_position(&media_kind, media_id)
        .await
        .map_err(ApiError::from)?
        .map(ResumeInfo::from);
    Ok(info)
}

// -- AirPlay (parallel AVPlayer route) ---------------------------------------

/// How far behind its newest segment a live channel plays on the TV once
/// captions are on: an audio chunk (5 s), its recognition, and the subtitle
/// segment's margin.
const LIVE_HOLD_SEC: f64 = 10.0;

/// Stop transcribing a live channel for the TV.
pub(crate) async fn end_live_captions(state: &AppState) {
    if let Some((_, live)) = state.airplay_live_captions.lock().await.take() {
        live.stop();
    }
}

/// Returned by [`airplay_engage`]. `proxy_token` lets the frontend release the
/// proxy session (via [`airplay_disengage`]) when AirPlay ends.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AirPlayEngageResult {
    pub proxy_token: String,
    /// The caption tracks of the TV's stream, in its order (none for a
    /// stream without captions).
    pub caption_tracks: Vec<AirPlayCaptionTrack>,
}

/// One caption track on the TV: `source` (the original) or a language code.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AirPlayCaptionTrack {
    pub id: String,
    pub name: String,
}

/// Open the system AirPlay list from the player's AirPlay button at `rect`
/// (CSS px, window-relative).
#[tauri::command]
pub async fn airplay_open_picker(
    rect: nova_mpv_player::VideoRect,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), ApiError> {
    state.airplay.open_picker(&app, rect);
    Ok(())
}

/// Hide the AirPlay picker (only shown on its own when it couldn't be
/// opened from code).
#[tauri::command]
pub async fn airplay_close_picker(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), ApiError> {
    state.airplay.close_picker(&app);
    Ok(())
}

/// Begin AirPlay for the given media at `position_sec` (negative: the saved
/// resume position). Replaces what AirPlay was playing. Resolves the upstream
/// URL, registers a proxy session (so hostile IPTV becomes Apple-TV-friendly
/// HLS), and hands the AVFoundation engine a cast link on the LAN listener:
/// the Apple TV fetches the stream itself. The player starts muted; the
/// frontend unmutes (and pauses mpv) once `airplay:status.engaged` confirms
/// the external route activated.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // Tauri commands take flat args by design.
pub async fn airplay_engage(
    profile_id: String,
    media_kind: String,
    media_id: i64,
    position_sec: f64,
    title: Option<String>,
    autoplay: Option<bool>,
    duration_sec: Option<f64>,
    audio_track_index: Option<u32>,
    caption_track: Option<String>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<AirPlayEngageResult, ApiError> {
    let proxy = state
        .proxy
        .clone()
        .ok_or_else(|| ApiError::Internal("AirPlay isn't available".into()))?;
    let epoch = state.page_epoch();
    let pool = require_profile_pool(&profile_id, &state).await?;
    let resolved = PlaybackRepository::new(&pool)
        .resolve_stream_url(&media_kind, media_id)
        .await?;

    let is_live = media_kind == "live";
    let position_sec = if is_live {
        0.0
    } else if position_sec >= 0.0 {
        position_sec
    } else {
        WatchHistoryRepository::new(&pool)
            .resume_position(&media_kind, media_id)
            .await
            .ok()
            .flatten()
            .filter(|resume| !resume.completed)
            .map_or(0.0, |resume| resume.position_sec)
    };

    // One title on AirPlay at a time: a new one releases the old stream
    // (the Apple TV stays selected and switches to the new item).
    end_airplay_progress(&state).await;
    end_live_captions(&state).await;
    let previous = state.airplay_activity.lock().await.take();
    if let Some(previous) = previous {
        proxy.close_casts_of(&previous.token).await;
        state.hls_sessions.release(&previous.token).await;
        state.release_stream_activity(&previous.token).await;
    }

    // A film goes to the TV as VOD HLS made on demand: an Apple TV can't
    // seek a single file ahead over AirPlay (it only reads it from the
    // start), but seeks HLS by fetching the segment at the new position.
    let vod = if is_live {
        None
    } else {
        state
            .hls_sessions
            .register_vod_hls(
                resolved.upstream_url.clone(),
                duration_sec,
                audio_track_index.unwrap_or(0),
            )
            .await
    };
    // A film's captions go to the TV as subtitle renditions of its stream,
    // from the stored transcript of the audio track it plays.
    let mut caption_tracks = Vec::new();
    if let Some(info) = &vod {
        let track = i64::from(audio_track_index.unwrap_or(0));
        let transcribing: crate::airplay_captions::Liveness = {
            let (sessions, profile, kind) = (
                Arc::clone(&state.caption_sessions),
                profile_id.clone(),
                media_kind.clone(),
            );
            Arc::new(move || {
                let (sessions, profile, kind) =
                    (Arc::clone(&sessions), profile.clone(), kind.clone());
                Box::pin(async move {
                    sessions
                        .is_transcribing(&profile, &kind, media_id, track)
                        .await
                })
            })
        };
        let source = crate::airplay_captions::TranscriptCaptions::new(
            Arc::clone(&pool),
            crate::caption_session::content_key(&resolved.upstream_url),
            media_kind.clone(),
            media_id,
            track,
            transcribing,
        );
        let language = source.language().await;
        // The original, then each language Nova translates into (but the
        // original's own, once known).
        let runtime = Arc::clone(&state.model_runtime);
        let root = Arc::new(
            tauri::Manager::path(&app)
                .app_data_dir()
                .map_err(|e| ApiError::Internal(format!("app data folder: {e}")))?,
        );
        let mut tracks = Vec::new();
        for (code, name) in crate::airplay_captions::TRANSLATED_LANGUAGES {
            if language
                .as_deref()
                .and_then(crate::commands::translation::language_base)
                .as_deref()
                == Some(code)
            {
                continue;
            }
            let translate = crate::airplay_captions::translate_into(
                code,
                Arc::clone(&runtime),
                Arc::clone(&root),
                Arc::clone(&pool),
            );
            tracks.push(nova_hls_proxy::CaptionTrack {
                id: code.into(),
                name: name.into(),
                language: Some(code.into()),
                source: Arc::new(source.translated(translate)),
            });
        }
        tracks.insert(
            0,
            nova_hls_proxy::CaptionTrack {
                id: "source".into(),
                name: "Original".into(),
                language,
                source: Arc::new(source),
            },
        );
        caption_tracks = tracks
            .iter()
            .map(|t| AirPlayCaptionTrack {
                id: t.id.clone(),
                name: t.name.clone(),
            })
            .collect();
        state.hls_sessions.set_captions(&info.token, tracks).await;
    }
    let info = match vod {
        Some(info) => {
            tracing::info!(duration_sec = ?info.duration_sec, "airplay: film sent as VOD HLS");
            info
        }
        None => state
            .hls_sessions
            .register_for_airplay(resolved.upstream_url.clone(), is_live)
            .await
            .map_err(|e| {
                ApiError::Internal(nova_core::redact_urls(&format!(
                    "airplay session failed: {e}"
                )))
            })?,
    };

    // A live channel's captions come from the remux's audio tap (one
    // upstream connection), transcribed while they are on.
    if is_live {
        if let Some(asr_dir) = state.hls_sessions.asr_dir(&info.token).await {
            let root = tauri::Manager::path(&app)
                .app_data_dir()
                .map_err(|e| ApiError::Internal(format!("app data folder: {e}")))?;
            let live = crate::live_captions::LiveCaptions::start(
                asr_dir,
                Arc::clone(&state.model_runtime),
                root,
                Arc::clone(&pool),
            );
            let track = nova_hls_proxy::CaptionTrack {
                id: "source".into(),
                name: "Original".into(),
                language: None,
                source: Arc::new(live.clone()),
            };
            if state
                .hls_sessions
                .set_captions(&info.token, vec![track])
                .await
            {
                caption_tracks = vec![AirPlayCaptionTrack {
                    id: "source".into(),
                    name: "Original".into(),
                }];
                if caption_track.is_some() && state.hls_sessions.start_audio_tap(&info.token).await
                {
                    live.set_on(true);
                    state
                        .hls_sessions
                        .set_hold(&info.token, LIVE_HOLD_SEC)
                        .await;
                }
                *state.airplay_live_captions.lock().await = Some((info.token.clone(), live));
            } else {
                live.stop();
            }
        }
    }

    let link = match proxy.open_cast_first_peer(&info.token).await {
        Ok(link) => link,
        Err(e) => {
            end_live_captions(&state).await;
            state.hls_sessions.release(&info.token).await;
            return Err(ApiError::Internal(format!(
                "Couldn't share the stream on the home network: {e}"
            )));
        }
    };

    if state.page_epoch() != epoch {
        // Asked for by a page that reloaded meanwhile.
        proxy.close_casts_of(&info.token).await;
        end_live_captions(&state).await;
        state.hls_sessions.release(&info.token).await;
        return Err(ApiError::Internal("the page reloaded".into()));
    }
    *state.airplay_activity.lock().await = Some(state.own_playback(info.token.clone(), epoch));

    // The TV has playback: it writes the progress, the local session holds.
    state.playback.set_remote(true);
    state.airplay.engage(
        &app,
        link.url,
        position_sec,
        title.unwrap_or_default(),
        autoplay.unwrap_or(true),
    );
    let wanted = caption_track.and_then(|id| caption_tracks.iter().position(|t| t.id == id));
    state.airplay.set_captions(&app, wanted);
    if !is_live {
        *state.airplay_progress.lock().await = Some(AirPlayProgress::start(
            state.airplay.clone(),
            pool,
            media_kind,
            media_id,
        ));
    }
    Ok(AirPlayEngageResult {
        proxy_token: info.token,
        caption_tracks,
    })
}

/// Stop writing AirPlay's progress, after its last write.
pub(crate) async fn end_airplay_progress(state: &AppState) {
    let progress = state.airplay_progress.lock().await.take();
    if let Some(progress) = progress {
        progress.end(&state.airplay).await;
    }
}

/// End AirPlay (or release a replaced title): clear the AVFoundation item and release the proxy session.
#[tauri::command]
pub async fn airplay_disengage(
    proxy_token: Option<String>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), ApiError> {
    // A token ends only its own title: a late stop for a replaced one must
    // not clear what replaced it.
    let current = {
        let mut activity = state.airplay_activity.lock().await;
        let current = match &proxy_token {
            Some(token) => activity.as_ref().is_none_or(|owned| &owned.token == token),
            None => true,
        };
        if current {
            activity.take();
        }
        current
    };
    if current {
        // The last write, while the engine still reports this title.
        end_airplay_progress(&state).await;
        end_live_captions(&state).await;
        state.playback.set_remote(false);
        state.airplay.disengage(&app);
    }
    if let Some(token) = proxy_token {
        if let Some(proxy) = &state.proxy {
            proxy.close_casts_of(&token).await;
        }
        state.hls_sessions.release(&token).await;
        state.release_stream_activity(&token).await;
    }
    Ok(())
}

/// Play (`paused: false`) or pause AirPlay. Explicit rather than a toggle:
/// the player's reported state can lag behind the TV.
/// Show the title's captions on the TV, or hide them.
#[tauri::command]
pub async fn airplay_set_captions(
    track: Option<u32>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), ApiError> {
    tracing::info!(?track, "airplay: set captions (player)");
    state.airplay.set_captions(&app, track.map(|t| t as usize));
    // A live channel transcribes only while its captions show, and from
    // then on the TV plays far enough behind for them.
    if let Some((token, live)) = state.airplay_live_captions.lock().await.as_ref() {
        let on = track.is_some() && state.hls_sessions.start_audio_tap(token).await;
        live.set_on(on);
        if on {
            state.hls_sessions.set_hold(token, LIVE_HOLD_SEC).await;
        }
    }
    Ok(())
}

/// Make the TV fetch its captions again: their style changed.
#[tauri::command]
pub async fn airplay_reload_captions(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), ApiError> {
    state.airplay.reload_captions(&app);
    Ok(())
}

#[tauri::command]
pub async fn airplay_set_paused(
    paused: bool,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), ApiError> {
    tracing::info!(paused, "airplay: set paused (player)");
    state.airplay.set_paused(&app, paused);
    Ok(())
}

#[tauri::command]
pub async fn airplay_seek_absolute(
    position_sec: f64,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), ApiError> {
    tracing::info!(position_sec, "airplay: seek (player)");
    state.airplay.seek_absolute(&app, position_sec);
    Ok(())
}

#[tauri::command]
pub async fn airplay_set_mute(
    muted: bool,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), ApiError> {
    state.airplay.set_muted(&app, muted);
    Ok(())
}

/// Toggle the window's video-surface transparency. Opaque while browsing (so
/// fast scroll can't reveal the GL layer); transparent while a player is on
/// screen so the libmpv `CAOpenGLLayer` shows. No-op off macOS.
#[tauri::command]
pub fn set_player_surface_active(app: AppHandle, active: bool) -> Result<(), ApiError> {
    #[cfg(target_os = "macos")]
    {
        use tauri::Manager;
        if let Some(window) = app.get_webview_window("main") {
            crate::native_player_view::set_window_transparent(&window, active)
                .map_err(|e| ApiError::Internal(e.to_string()))?;
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (&app, active);
    Ok(())
}
