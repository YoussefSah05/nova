//! The AI dub's folder and warm-up (its parts download through the models
//! queue, `crate::model_downloads`; see `crate::dub_setup`).

use std::path::PathBuf;

use tauri::{AppHandle, State};

use crate::dub_setup::{self, DubSetupStatus};
use crate::ipc::ApiError;
use crate::state::AppState;

use super::transcription::app_data_dir;

#[tauri::command]
pub async fn dub_setup_status(
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<DubSetupStatus, ApiError> {
    let mut status =
        dub_setup::status_on_disk(&app_data_dir(&app)?, &dub_setup::Manifest::bundled());
    status.warm = state.dub_sessions.is_warm().await;
    Ok(status)
}

/// Pick a folder: where to install (`install`) or an existing dub folder (`link`).
#[tauri::command]
pub async fn choose_dub_folder(
    purpose: String,
    app: AppHandle,
) -> Result<Option<String>, ApiError> {
    let message = match purpose.as_str() {
        "install" => format!(
            "Choose where to install the AI dub. Nova creates a folder named \u{201c}{}\u{201d} there. An external drive works if it is APFS or Mac OS Extended.",
            dub_setup::INSTALL_FOLDER
        ),
        "link" => "Choose a folder that already holds the AI dub.".to_string(),
        other => return Err(ApiError::InvalidInput(format!("unknown purpose {other}"))),
    };
    Ok(crate::mac_model_library::choose_folder_path(&app, message)
        .await?
        .map(|p| p.to_string_lossy().into_owned()))
}

#[tauri::command]
pub async fn link_dub_folder(
    path: String,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<(), ApiError> {
    if state.model_downloads.dub_busy() {
        return Err(ApiError::Conflict("The AI dub is downloading".into()));
    }
    state.dub_sessions.stop(&state.hls_sessions).await;
    state.dub_sessions.cool().await;
    dub_setup::link(&app_data_dir(&app)?, PathBuf::from(path))
        .await
        .map_err(ApiError::InvalidInput)
}

/// Remove a dub folder Nova made, or forget a linked one.
#[tauri::command]
pub async fn remove_dub(state: State<'_, AppState>, app: AppHandle) -> Result<(), ApiError> {
    if state.model_downloads.dub_busy() {
        return Err(ApiError::Conflict("The AI dub is downloading".into()));
    }
    state.dub_sessions.stop(&state.hls_sessions).await;
    state.dub_sessions.cool().await;
    dub_setup::remove(&app_data_dir(&app)?)
        .await
        .map_err(ApiError::Internal)
}

/// Store a Hugging Face read token for the gated diarization model.
#[tauri::command]
pub async fn save_hf_token(token: String) -> Result<(), ApiError> {
    dub_setup::save_hf_token(&token).map_err(ApiError::InvalidInput)
}

#[tauri::command]
pub async fn reveal_dub_folder(app: AppHandle) -> Result<(), ApiError> {
    let resolved = dub_setup::resolve(&app_data_dir(&app)?);
    if !resolved.reachable() {
        return Err(ApiError::NotFound("The dub folder is not reachable".into()));
    }
    std::process::Command::new("/usr/bin/open")
        .arg(&resolved.root)
        .spawn()
        .map_err(|e| ApiError::Internal(e.to_string()))?;
    Ok(())
}

/// Open the page of a gated model (to accept its terms), only on Hugging Face.
#[tauri::command]
pub async fn open_dub_model_page(url: String) -> Result<(), ApiError> {
    let ok = url.starts_with("https://huggingface.co/")
        && !url.contains(char::is_whitespace)
        && url.len() < 200;
    if !ok {
        return Err(ApiError::InvalidInput("not a model page".into()));
    }
    std::process::Command::new("/usr/bin/open")
        .arg(&url)
        .spawn()
        .map_err(|e| ApiError::Internal(e.to_string()))?;
    Ok(())
}

/// The player shows intent to change audio: load the dub worker ahead of a dub.
#[tauri::command]
pub async fn prewarm_dub(
    lang: Option<String>,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<(), ApiError> {
    if state.model_downloads.dub_busy() {
        return Ok(());
    }
    state
        .dub_sessions
        .prewarm(&app_data_dir(&app)?, lang.as_deref())
        .await;
    Ok(())
}
