//! Service-level AI jobs (`ai_engine`). In this version a job adds translated
//! captions to the player's running caption session; the session itself is
//! still started by `start_caption_session`.

use std::sync::Arc;

use nova_engine::horizon::Horizon;
use nova_engine::job::{stages, Service, Stage};
use tauri::ipc::Channel;
use tauri::{AppHandle, State};

use crate::ai_engine::title_job::{AiTitleJob, TitleRequest};
use crate::ai_engine::translation_stage::{self, Pace};
use crate::ai_engine::{AiJobAccepted, AiJobEvent};
use crate::commands::translation::{language_base, translate_lines, TranslateContext};
use crate::ipc::ApiError;
use crate::model_runtime::RuntimeCancellation;
use crate::resource_policy::WorkClass;
use crate::state::AppState;

/// Start a job for the caption session `session_id`, replacing the previous
/// job. Events arrive on `output` until the job is cancelled, its caption
/// session ends, or it fails.
#[tauri::command]
pub async fn ai_job_submit(
    profile_id: String,
    session_id: String,
    services: Vec<Service>,
    target_lang: Option<String>,
    output: Channel<AiJobEvent>,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<AiJobAccepted, ApiError> {
    if !stages(&services).contains(&Stage::Translate) {
        return Err(ApiError::InvalidInput(
            "Captions start with the caption session; request translate for translated captions"
                .into(),
        ));
    }
    let target = target_lang
        .as_deref()
        .and_then(language_base)
        .ok_or_else(|| ApiError::InvalidInput("Choose English, French or Arabic".into()))?;
    // Register before any await, so jobs replace each other in the order
    // their submits arrived, not the order their setup finished.
    let (job_id, job_cancel) = state.ai_jobs.replace();
    let setup = async {
        let source = state
            .caption_sessions
            .translation_source(&session_id, &profile_id)
            .await
            .ok_or_else(|| ApiError::Conflict("Caption session changed".into()))?;
        let pool = super::require_profile_pool(&profile_id, &state).await?;
        let root = Arc::new(super::transcription::app_data_dir(&app)?);
        Ok::<_, ApiError>((source, pool, root))
    };
    let (source, pool, root) = match setup.await {
        Ok(parts) => parts,
        Err(e) => {
            state.ai_jobs.cancel(&job_id);
            return Err(e);
        }
    };
    let runtime = Arc::clone(&state.model_runtime);

    // Model work stops when either the job or its caption session does, so a
    // cancelled or replaced job releases the session's translation slot.
    let model_cancel = RuntimeCancellation::default();
    tokio::spawn({
        let (job, session, model) = (
            job_cancel.clone(),
            source.cancel.clone(),
            model_cancel.clone(),
        );
        async move {
            tokio::select! {
                _ = job.cancelled() => {}
                _ = session.cancelled() => {}
            }
            model.cancel();
        }
    });
    let translate_pool = Arc::clone(&pool);
    let translate_target = target.clone();
    let translate = move |lines, source_lang: String, due| {
        let (runtime, root, pool) = (
            Arc::clone(&runtime),
            Arc::clone(&root),
            Arc::clone(&translate_pool),
        );
        let (target, cancel) = (translate_target.clone(), model_cancel.clone());
        async move {
            let ctx = TranslateContext {
                runtime: &runtime,
                root: &root,
                pool: &pool,
                cancel: &cancel,
                due: Some(due),
                class: WorkClass::Realtime,
            };
            translate_lines(&ctx, lines, &source_lang, &target).await
        }
    };
    let pace = Pace {
        horizon: Horizon::TRANSLATION,
        pressure: state
            .model_runtime
            .resource_admission()
            .subscribe_memory_pressure(),
    };
    tokio::spawn(translation_stage::run(
        source,
        job_cancel,
        pool,
        target,
        pace,
        translate,
        move |event| {
            let _ = output.send(event);
        },
    ));
    Ok(AiJobAccepted { job_id })
}

/// Cancel job `job_id` (translation turned off). A job that was already
/// replaced is left alone.
#[tauri::command]
pub async fn ai_job_cancel(job_id: String, state: State<'_, AppState>) -> Result<(), ApiError> {
    state.ai_jobs.cancel(&job_id);
    Ok(())
}

/// The answer to `ai_title_job_submit`.
#[derive(Debug, Clone, serde::Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct AiTitleJobAccepted {
    #[cfg_attr(test, ts(type = "number"))]
    pub job_id: i64,
    /// The same request was already queued or running: this is that job.
    pub existing: bool,
}

/// Transcribe a whole movie or episode in the background, and translate it
/// when `services` asks. It survives quitting the app; progress arrives as
/// `ai:title:progress`. An identical active request returns that job.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn ai_title_job_submit(
    profile_id: String,
    media_kind: String,
    media_id: i64,
    audio_track_index: Option<u32>,
    track_lang: Option<String>,
    services: Vec<Service>,
    target_lang: Option<String>,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<AiTitleJobAccepted, ApiError> {
    let request = TitleRequest {
        media_kind,
        media_id,
        audio_track: audio_track_index,
        track_lang,
        services,
        target_lang,
    }
    .normalized()
    .map_err(ApiError::InvalidInput)?;
    let pool = super::require_profile_pool(&profile_id, &state).await?;
    let (job_id, existing) = state
        .jobs_for_profile(&profile_id, pool, app)
        .await
        .submit_title(request)
        .await
        .map_err(ApiError::Internal)?;
    Ok(AiTitleJobAccepted { job_id, existing })
}

/// Cancel a title job: removed if queued, stopped at its next window or
/// batch if running. What it produced so far stays cached.
#[tauri::command]
pub async fn ai_title_job_cancel(
    profile_id: String,
    job_id: i64,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<bool, ApiError> {
    let pool = super::require_profile_pool(&profile_id, &state).await?;
    state
        .jobs_for_profile(&profile_id, pool, app)
        .await
        .cancel_title(job_id)
        .await
        .map_err(ApiError::Internal)
}

/// The profile's recent title jobs, newest first.
#[tauri::command]
pub async fn ai_title_jobs_list(
    profile_id: String,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<Vec<AiTitleJob>, ApiError> {
    let pool = super::require_profile_pool(&profile_id, &state).await?;
    state
        .jobs_for_profile(&profile_id, pool, app)
        .await
        .list_titles()
        .await
        .map_err(ApiError::Internal)
}
