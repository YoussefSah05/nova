//! Service-level AI jobs (`ai_engine`). In this version a job adds translated
//! captions to the player's running caption session; the session itself is
//! still started by `start_caption_session`.

use std::sync::Arc;

use nova_engine::horizon::Horizon;
use nova_engine::job::{stages, Service, Stage};
use tauri::ipc::Channel;
use tauri::{AppHandle, State};

use crate::ai_engine::{translation_stage, AiJobAccepted, AiJobEvent};
use crate::commands::translation::{language_base, translate_lines};
use crate::ipc::ApiError;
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
    let source = state
        .caption_sessions
        .translation_source(&session_id, &profile_id)
        .await
        .ok_or_else(|| ApiError::Conflict("Caption session changed".into()))?;
    let pool = super::require_profile_pool(&profile_id, &state).await?;
    let root = Arc::new(super::transcription::app_data_dir(&app)?);
    let runtime = Arc::clone(&state.model_runtime);
    let (job_id, job_cancel) = state.ai_jobs.replace();

    let session_cancel = source.cancel.clone();
    let translate_pool = Arc::clone(&pool);
    let translate_target = target.clone();
    let translate = move |lines, source_lang: String| {
        let (runtime, root, pool) = (
            Arc::clone(&runtime),
            Arc::clone(&root),
            Arc::clone(&translate_pool),
        );
        let (target, cancel) = (translate_target.clone(), session_cancel.clone());
        async move {
            translate_lines(
                &runtime,
                &root,
                &pool,
                lines,
                &source_lang,
                &target,
                &cancel,
            )
            .await
        }
    };
    tokio::spawn(translation_stage::run(
        source,
        job_cancel,
        pool,
        target,
        Horizon::TRANSLATION,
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
