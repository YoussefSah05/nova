//! The models catalog of Settings → Models: every model Nova can install, in
//! groups by feature, with its size, licence, where it is, whether it is loaded,
//! and what can be done with it (download through `model_downloads`, remove,
//! free its memory, enable or disable it).

use std::path::Path;

use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::commands::models::LocalModelStatus;
use crate::dub_setup::{self, DubSetupState};
use crate::ipc::ApiError;
use crate::model_downloads::{DownloadQueueSnapshot, DUB_PREFIX, EMBEDDING_ID};
use crate::model_registry::{bundled_manifest, internal_library};
use crate::state::AppState;

/// The name shown for a manifest model.
pub fn display_name(id: &str) -> String {
    match id {
        "large-v3-turbo-q5_0" => "Whisper large-v3 turbo",
        "multilingual-e5-small" => "Multilingual E5 small",
        "opus-mt-en-fr" => "English → French",
        "opus-mt-fr-en" => "French → English",
        "opus-mt-en-ar" => "English → Arabic",
        "opus-mt-ar-en" => "Arabic → English",
        "mms-300m-forced-aligner" => "MMS forced aligner",
        "silero-vad-v5" => "Silero voice detection",
        other => other,
    }
    .to_string()
}

/// What a manifest model does, in a few words.
fn role(id: &str, capability: &str) -> &'static str {
    match (id, capability) {
        (_, "transcription") => "Hears the original dialogue and writes it down",
        (_, "alignment") => "Times each caption word to the audio",
        (_, "voice-activity") => "Drops captions over music and silence",
        (_, "translation") => "Translates captions (Opus-MT)",
        (_, "embedding") => "Semantic search and catalog enrichment",
        _ => "",
    }
}

fn group_of(capability: &str) -> &'static str {
    match capability {
        "transcription" | "alignment" | "voice-activity" => "captions",
        "translation" => "translation",
        "embedding" => "catalog",
        _ => "other",
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct CatalogModel {
    /// The id downloads and actions use (a manifest id, or `dub:<part>`).
    pub id: String,
    /// `captions`, `translation`, `dub` or `catalog`.
    pub group: String,
    pub name: String,
    pub role: String,
    /// What a download writes; unknown until the source says (Whisper, E5).
    #[cfg_attr(test, ts(type = "number | null"))]
    pub size_bytes: Option<u64>,
    #[cfg_attr(test, ts(type = "number"))]
    pub on_disk_bytes: u64,
    pub licence: Option<String>,
    pub non_commercial: bool,
    /// Needs a Hugging Face login that accepted its terms.
    pub gated: bool,
    /// `mac`, `external` (a model library) or `dubFolder`.
    pub location: String,
    /// `available`, `missing`, `unverified`, `corrupt` or `unavailable`.
    pub availability: String,
    pub downloadable: bool,
    pub removable: bool,
    pub required: bool,
    /// Memory when loaded (an estimate from the manifest).
    #[cfg_attr(test, ts(type = "number | null"))]
    pub resident_bytes: Option<u64>,
    /// `idle`, `loading`, `prepared`, `loaded` or `inUse` (runtime-managed models).
    pub activity: Option<String>,
    pub enabled: Option<bool>,
    /// Catalog ids it needs installed first.
    pub needs: Vec<String>,
    /// What it holds (a dub part's models).
    pub includes: Vec<String>,
    /// Measured facts shown under "About".
    pub notes: Vec<String>,
}

fn notes_for(id: &str) -> Vec<String> {
    let notes: &[&str] = match id {
        "large-v3-turbo-q5_0" => &[
            "Runs in its own speech process, on the GPU while the Neural Engine version compiles, so the first caption doesn't wait for the compile.",
            "The first audio window is 8 to 11 seconds, later ones 30 seconds.",
        ],
        "mms-300m-forced-aligner" => &[
            "On a 779-word English benchmark, word starts landed within 100 ms of the reference 92% of the time (Whisper alone: 26%).",
        ],
        "opus-mt-en-fr" | "opus-mt-en-ar" => &[
            "Measured warm: about 0.3 s per sentence at the 95th percentile, once the source text is ready.",
            "French ↔ Arabic goes through English and needs both directions.",
        ],
        "opus-mt-fr-en" | "opus-mt-ar-en" => {
            &["French ↔ Arabic goes through English and needs both directions."]
        }
        _ => &[],
    };
    notes.iter().map(|n| n.to_string()).collect()
}

/// A part's licence: the one its models share, or "Several licences" (each model's
/// is listed under "What's included").
fn part_licence(models: &[dub_setup::DubModelInfo]) -> String {
    let set: std::collections::BTreeSet<&str> = models.iter().map(|m| m.licence.as_str()).collect();
    match set.len() {
        1 => set.into_iter().next().unwrap_or_default().to_string(),
        _ => "Several licences".to_string(),
    }
}

fn dir_bytes(path: &Path) -> u64 {
    if path.is_file() {
        return path.metadata().map(|m| m.len()).unwrap_or(0);
    }
    dub_setup::dir_size(path)
}

/// Every model, as Settings → Models lists it.
pub async fn catalog(app: &AppHandle, state: &AppState) -> Result<Vec<CatalogModel>, ApiError> {
    let app_data = crate::commands::transcription::app_data_dir(app)?;
    let controls: Vec<LocalModelStatus> =
        crate::commands::models::list_model_controls(app.clone(), app.state()).await?;
    let manifest = bundled_manifest()
        .map_err(|_| ApiError::Internal("Model configuration unavailable".into()))?;
    let library = internal_library()
        .map_err(|_| ApiError::Internal("Model library unavailable".into()))?
        .relative_root
        .resolve(&app_data);
    let whisper_dir = crate::commands::transcription::whisper_models_dir(app)?;
    let embeddings_dir = crate::commands::enrich::embeddings_dir(app)?;

    let mut out = Vec::new();
    for entry in &manifest.models {
        let control = controls.iter().find(|c| c.model_id == entry.id);
        let availability = control
            .map(|c| c.availability.clone())
            .unwrap_or_else(|| "missing".into());
        let external = control.is_some_and(|c| c.library == "external");
        let (size_bytes, on_disk) = match entry.id.as_str() {
            id if id == nova_transcribe::default_model().id => {
                let paths =
                    nova_transcribe::model_paths(&whisper_dir, &nova_transcribe::default_model());
                let bytes = dir_bytes(&paths.ggml) + dir_bytes(&paths.coreml_dir);
                (None, bytes)
            }
            EMBEDDING_ID => (None, dir_bytes(&embeddings_dir)),
            _ => (
                Some(entry.files.iter().map(|f| f.bytes).sum()),
                dir_bytes(&library.join(&entry.relative_path)),
            ),
        };
        let installed = matches!(availability.as_str(), "available");
        let downloadable = !external
            && !installed
            && (entry.source.is_some()
                || entry.id == nova_transcribe::default_model().id
                || entry.id == EMBEDDING_ID);
        let in_use = control.is_some_and(|c| matches!(c.activity.as_str(), "inUse" | "loading"));
        out.push(CatalogModel {
            id: entry.id.clone(),
            group: group_of(entry.capability.as_str()).into(),
            name: display_name(&entry.id),
            role: role(&entry.id, entry.capability.as_str()).into(),
            size_bytes,
            on_disk_bytes: if external { 0 } else { on_disk },
            licence: Some(entry.licence.clone()),
            non_commercial: entry.non_commercial,
            gated: false,
            location: if external { "external" } else { "mac" }.into(),
            availability,
            downloadable,
            removable: !external && on_disk > 0 && !in_use,
            required: false,
            resident_bytes: entry.est_resident_bytes,
            activity: control.map(|c| c.activity.clone()),
            enabled: control.map(|c| c.enabled),
            needs: Vec::new(),
            includes: Vec::new(),
            notes: notes_for(&entry.id),
        });
    }

    let dub = dub_setup::status_on_disk(&app_data, &dub_setup::Manifest::bundled());
    let busy = state.model_downloads.dub_busy();
    for part in &dub.parts {
        let id = format!("{DUB_PREFIX}{}", part.id);
        let availability = match dub.state {
            DubSetupState::Unavailable => "unavailable",
            _ if part.installed => "available",
            _ => "missing",
        };
        out.push(CatalogModel {
            id: id.clone(),
            group: "dub".into(),
            name: part.name.clone(),
            role: match part.id.as_str() {
                "core" => "Separates dialogue from music and effects, tells speakers apart",
                "voice-fr-ar" => "Speaks French and Arabic in the actors' voices",
                "voice-en" => "Speaks English in the actors' voices",
                "fit" => "Shortens translations that run longer than the actor (optional)",
                _ => "",
            }
            .into(),
            size_bytes: Some(part.size_bytes),
            on_disk_bytes: 0,
            licence: Some(part_licence(&part.models)),
            non_commercial: part.models.iter().any(|m| m.licence.contains("NC")),
            gated: part.models.iter().any(|m| m.gated),
            location: "dubFolder".into(),
            availability: availability.into(),
            downloadable: !part.installed && dub.state != DubSetupState::Unavailable,
            removable: part.installed && dub.managed && !busy,
            required: part.required,
            resident_bytes: None,
            activity: None,
            enabled: None,
            needs: if part.required {
                Vec::new()
            } else {
                vec![format!("{DUB_PREFIX}{}", dub_setup::CORE)]
            },
            includes: part
                .models
                .iter()
                .map(|m| format!("{} · {}", m.name, m.licence))
                .collect(),
            notes: Vec::new(),
        });
    }
    Ok(out)
}

#[tauri::command]
pub async fn list_model_catalog(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<CatalogModel>, ApiError> {
    catalog(&app, &state).await
}

#[tauri::command]
pub async fn enqueue_model_downloads(
    ids: Vec<String>,
    dub_parent: Option<String>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), ApiError> {
    if ids.is_empty() {
        return Ok(());
    }
    state
        .model_downloads
        .enqueue(&app, &ids, dub_parent.map(std::path::PathBuf::from))
        .map_err(ApiError::InvalidInput)
}

#[tauri::command]
pub async fn cancel_model_download(
    id: String,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), ApiError> {
    state.model_downloads.cancel(&app, &id);
    Ok(())
}

#[tauri::command]
pub async fn clear_model_downloads(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), ApiError> {
    state.model_downloads.clear_finished(&app);
    Ok(())
}

#[tauri::command]
pub async fn model_download_queue(
    state: State<'_, AppState>,
) -> Result<DownloadQueueSnapshot, ApiError> {
    Ok(state.model_downloads.snapshot())
}

/// Remove an installed model from this Mac (or a dub part from a dub folder
/// Nova made). External libraries are never touched.
#[tauri::command]
pub async fn remove_model(
    id: String,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), ApiError> {
    if let Some(part) = id.strip_prefix(DUB_PREFIX) {
        if state.model_downloads.dub_busy() {
            return Err(ApiError::Conflict("The AI dub is downloading".into()));
        }
        state.dub_sessions.stop(&state.hls_sessions).await;
        state.dub_sessions.cool().await;
        let app_data = crate::commands::transcription::app_data_dir(&app)?;
        return dub_setup::remove_part(&app_data, part)
            .await
            .map_err(ApiError::InvalidInput);
    }
    if id == nova_transcribe::default_model().id {
        return crate::commands::settings::remove_whisper_model(app, state).await;
    }
    let app_data = crate::commands::transcription::app_data_dir(&app)?;
    let dir = if id == EMBEDDING_ID {
        crate::commands::enrich::embeddings_dir(&app)?
    } else {
        let manifest = bundled_manifest()
            .map_err(|_| ApiError::Internal("Model configuration unavailable".into()))?;
        let entry = manifest
            .models
            .iter()
            .find(|e| e.id == id)
            .ok_or_else(|| ApiError::NotFound("model not registered".into()))?;
        internal_library()
            .map_err(|_| ApiError::Internal("Model library unavailable".into()))?
            .relative_root
            .resolve(&app_data)
            .join(&entry.relative_path)
    };
    state
        .model_runtime
        .mutate(&id, async move {
            match tokio::fs::remove_dir_all(&dir).await {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(ApiError::Internal(
                    "could not remove the model files".into(),
                )),
                _ => Ok(()),
            }
        })
        .await
        .map_err(crate::commands::models::runtime_api_error)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_bundled_model_has_a_name_and_a_group() {
        let manifest = bundled_manifest().unwrap();
        for entry in &manifest.models {
            assert_ne!(
                display_name(&entry.id),
                entry.id,
                "{} has a display name",
                entry.id
            );
            assert_ne!(group_of(entry.capability.as_str()), "other", "{}", entry.id);
            assert!(!role(&entry.id, entry.capability.as_str()).is_empty());
        }
    }
}
