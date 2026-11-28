//! Translate committed dialogue in bounded batches, for the translation
//! stage (`ai_engine::translation_stage`), with a provenance-keyed cache.

use std::time::Instant;

use nova_core::intelligence::TranslateBatch;
use nova_core::model_manifest::{Capability, ManifestEntry, TranslationRoute};
use nova_engine::artifact::{ArtifactKey, ModelRef};
use nova_storage::{SourceSegment, TranslationRepository, TranslationRow};
use tauri::{AppHandle, Emitter, State};

use crate::caption_session::CaptionCue;
use crate::ipc::ApiError;
use crate::model_install::{install_pinned, pending_bytes};
use crate::model_registry::{bundled_manifest, internal_library};
use crate::model_runtime::{ModelRuntimeManager, RuntimeCancellation};
use crate::resource_policy::WorkClass;
use crate::state::AppState;
use nova_core::model_manifest::is_attested;

pub(crate) fn language_base(tag: &str) -> Option<String> {
    let tag = tag.trim().split(['-', '_']).next()?.to_ascii_lowercase();
    match tag.as_str() {
        "en" | "eng" => Some("en".into()),
        "fr" | "fra" | "fre" => Some("fr".into()),
        "ar" | "ara" => Some("ar".into()),
        _ => None,
    }
}

/// Whether a caption line can be sent to the translator (non-blank, bounded).
pub(crate) fn translatable(text: &str) -> bool {
    text.len() <= 4096 && !text.trim().is_empty()
}

/// The existing backend cache column is an opaque identity. A JSON value also
/// retains inspectable provenance without reinterpreting legacy cache rows.
fn cache_key(source: &str, target: &str, text: &str, route: &[&ManifestEntry]) -> String {
    ArtifactKey::new("caption-translation-v1")
        .param("decoding", "marian-greedy-sentences-v2")
        .param("source", source)
        .param("target", target)
        .input_hash("sourceHash", text.as_bytes())
        .models(route.iter().map(|m| ModelRef {
            id: &m.id,
            revision: &m.revision,
        }))
        .provenance()
}

fn validate_output(output: &[String], expected: usize) -> Result<(), ApiError> {
    if output.len() != expected
        || output
            .iter()
            .any(|s| s.trim().is_empty() || s.len() > 16_384)
    {
        return Err(ApiError::Internal(
            "Translation returned invalid caption text; source captions remain available".into(),
        ));
    }
    Ok(())
}

/// What a translation needs besides its lines: where the models are, the
/// cache, and how urgent it is.
pub(crate) struct TranslateContext<'a> {
    pub runtime: &'a ModelRuntimeManager,
    pub root: &'a std::path::Path,
    pub pool: &'a sqlx::SqlitePool,
    pub cancel: &'a RuntimeCancellation,
    /// When the first line is on screen; earlier goes first on the CPU lane.
    pub due: Option<Instant>,
    /// `Realtime` for the player; `Explicit` for a whole-title job.
    pub class: WorkClass,
}

async fn translate_hop(
    ctx: &TranslateContext<'_>,
    entry: &ManifestEntry,
    source: &str,
    target: &str,
    texts: Vec<String>,
) -> Result<Vec<String>, ApiError> {
    let source = source.to_string();
    let target = target.to_string();
    let count = texts.len();
    let cancel = ctx.cancel;
    let lease = ctx.runtime.acquire_at(ctx.root, &entry.id, ctx.class, cancel).await
        .map_err(|_| ApiError::Internal("Translation model unavailable; check Models & Storage. Source captions remain available".into()))?;
    let output = lease
        .run_blocking_due(ctx.class, ctx.due, cancel, move |lease| {
            let translator = lease
                .translator()
                .ok_or(nova_core::intelligence::EngineError::LoadFailed)?;
            translator.translate(TranslateBatch {
                source: &source,
                target: &target,
                context: &[],
                segments: &texts,
            })
        })
        .await
        .map_err(|_| {
            ApiError::Internal("Translation stopped; source captions remain available".into())
        })?
        .map_err(|_| {
            ApiError::Internal("Translation failed; source captions remain available".into())
        })?;
    validate_output(&output, count)?;
    Ok(output)
}

/// Translate committed lines of one transcript from `source` into `target`
/// (cache first, then the manifest's direct or English-pivot route). Called
/// by the translation stage, one bounded batch at a time.
pub(crate) async fn translate_lines(
    ctx: &TranslateContext<'_>,
    segments: Vec<SourceSegment>,
    source: &str,
    target: &str,
) -> Result<Vec<CaptionCue>, ApiError> {
    let (source, target) = (source.to_string(), target.to_string());
    if source == target {
        return Ok(segments
            .into_iter()
            .map(|s| cue(&s, s.text.clone()))
            .collect());
    }
    let manifest = bundled_manifest()
        .map_err(|_| ApiError::Internal("Translation configuration unavailable".into()))?;
    let route = manifest
        .translation_route(&source, &target)
        .ok_or_else(|| {
            ApiError::InvalidInput("No local translation route for these languages".into())
        })?;
    let entries = match route {
        TranslationRoute::Direct(entry) => vec![entry],
        TranslationRoute::Pivot(first, second) => vec![first, second],
    };
    translate_cached_batch(
        ctx.pool,
        segments,
        &source,
        &target,
        &entries,
        ctx.cancel,
        |texts| async {
            match route {
                TranslationRoute::Direct(entry) => {
                    translate_hop(ctx, entry, &source, &target, texts).await
                }
                TranslationRoute::Pivot(first, second) => {
                    // Only one hop's lease/permit is held at a time.
                    let via = translate_hop(ctx, first, &source, "en", texts).await?;
                    translate_hop(ctx, second, "en", &target, via).await
                }
            }
        },
    )
    .await
}

/// Translate `texts` from `source` into `target` with the local models, one
/// output per input, without the caption cache (its rows belong to stored
/// transcript segments, and feed dialogue search). The dub uses it for lines
/// merged from several segments.
pub(crate) async fn translate_texts(
    ctx: &TranslateContext<'_>,
    texts: Vec<String>,
    source: &str,
    target: &str,
) -> Result<Vec<String>, ApiError> {
    if source == target || texts.is_empty() {
        return Ok(texts);
    }
    if texts.iter().any(|t| !translatable(t)) {
        return Err(ApiError::InvalidInput(
            "Line is not valid caption text".into(),
        ));
    }
    let manifest = bundled_manifest()
        .map_err(|_| ApiError::Internal("Translation configuration unavailable".into()))?;
    let route = manifest.translation_route(source, target).ok_or_else(|| {
        ApiError::InvalidInput("No local translation route for these languages".into())
    })?;
    let expected = texts.len();
    let out = match route {
        TranslationRoute::Direct(entry) => translate_hop(ctx, entry, source, target, texts).await?,
        TranslationRoute::Pivot(first, second) => {
            let via = translate_hop(ctx, first, source, "en", texts).await?;
            translate_hop(ctx, second, "en", target, via).await?
        }
    };
    validate_output(&out, expected)?;
    Ok(out)
}

/// Install every downloadable translation model that is not yet verified, one
/// model at a time under its runtime lock, so nothing loads a half-written
/// install. Progress is one `model:download:progress` stream over all of them.
#[tauri::command]
pub async fn download_translation_models(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), ApiError> {
    install_capabilities(&app, &state, &[Capability::Translation], "Translation").await
}

/// Install the caption timing models: the CTC forced aligner and the voice
/// activity detector the ASR worker runs around Whisper (ADR-0014).
#[tauri::command]
pub async fn download_caption_timing_models(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), ApiError> {
    install_capabilities(
        &app,
        &state,
        &[Capability::Alignment, Capability::VoiceActivity],
        "Caption timing",
    )
    .await
}

async fn install_capabilities(
    app: &AppHandle,
    state: &State<'_, AppState>,
    capabilities: &[Capability],
    label: &str,
) -> Result<(), ApiError> {
    let manifest = bundled_manifest()
        .map_err(|_| ApiError::Internal(format!("{label} configuration unavailable")))?;
    let root = internal_library()
        .map_err(|_| ApiError::Internal("Model library unavailable".into()))?
        .relative_root
        .resolve(&super::transcription::app_data_dir(app)?);
    // Only models that need work take the runtime lock: a verified model may
    // be leased by live captions, and one usable from an external library
    // needs no internal copy.
    crate::model_registry::refresh_external(&state.pool).await?;
    let external = nova_storage::ModelRepository::new(&state.pool)
        .list_external_models()
        .await?;
    let entries: Vec<ManifestEntry> = manifest
        .models
        .iter()
        .filter(|e| capabilities.contains(&e.capability) && e.source.is_some())
        .filter(|e| !is_attested(&root.join(&e.relative_path), e))
        .filter(|e| {
            !external.iter().any(|m| {
                m.model.descriptor.id.as_str() == e.id
                    && m.model.availability == nova_core::models::ModelAvailability::Available
            })
        })
        .cloned()
        .collect();
    let total: u64 = entries
        .iter()
        .map(|e| pending_bytes(&root.join(&e.relative_path), e))
        .sum();
    let client = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(20))
        .read_timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|_| ApiError::Internal("Could not start the download".into()))?;
    let done = std::sync::Arc::new(std::sync::atomic::AtomicU64::new(0));
    for entry in entries {
        let dir = root.join(&entry.relative_path);
        let (app, client, done) = (app.clone(), client.clone(), done.clone());
        let id = entry.id.clone();
        state
            .model_runtime
            .mutate(&id, async move {
                use std::sync::atomic::Ordering;
                let emit = |now: u64| {
                    // A corrupt same-size file is fetched again, beyond `total`.
                    let _ = app.emit(
                        "model:download:progress",
                        super::transcription::ModelDownloadEvent {
                            artifact: entry.id.clone(),
                            downloaded_bytes: now,
                            total_bytes: Some(total.max(now)),
                        },
                    );
                };
                let mut last_emit = done.load(Ordering::Relaxed);
                let result = install_pinned(&client, &dir, &entry, |bytes| {
                    let now = done.fetch_add(bytes, Ordering::Relaxed) + bytes;
                    // About one event per MiB keeps IPC quiet on fast links.
                    if now - last_emit >= 1 << 20 {
                        last_emit = now;
                        emit(now);
                    }
                })
                .await;
                if result.is_ok() {
                    emit(done.load(Ordering::Relaxed));
                }
                result
            })
            .await
            .map_err(super::models::runtime_api_error)?
            .map_err(|e| ApiError::Internal(format!("{label} download stopped: {e}")))?;
    }
    Ok(())
}

/// Cache-first orchestration shared by the command and offline failure tests.
async fn translate_cached_batch<F, Fut>(
    pool: &sqlx::SqlitePool,
    segments: Vec<SourceSegment>,
    source: &str,
    target: &str,
    entries: &[&ManifestEntry],
    cancel: &RuntimeCancellation,
    infer: F,
) -> Result<Vec<CaptionCue>, ApiError>
where
    F: FnOnce(Vec<String>) -> Fut,
    Fut: std::future::Future<Output = Result<Vec<String>, ApiError>>,
{
    let cache = TranslationRepository::new(pool);
    let mut output = Vec::with_capacity(segments.len());
    let mut missing = Vec::new();
    for segment in segments {
        if cancel.is_cancelled() {
            return Err(ApiError::Conflict("Caption session stopped".into()));
        }
        if !translatable(&segment.text) {
            return Err(ApiError::InvalidInput(
                "Source segment is not valid caption text".into(),
            ));
        }
        let key = cache_key(source, target, &segment.text, entries);
        if let Some(text) = cache.cached_segment(segment.id, target, &key).await? {
            validate_output(std::slice::from_ref(&text), 1)?;
            output.push(cue(&segment, text));
        } else {
            missing.push((segment, key));
        }
    }
    if !missing.is_empty() {
        if cancel.is_cancelled() {
            return Err(ApiError::Conflict("Caption session stopped".into()));
        }
        let texts = infer(missing.iter().map(|(s, _)| s.text.clone()).collect()).await?;
        validate_output(&texts, missing.len())?;
        if cancel.is_cancelled() {
            return Err(ApiError::Conflict("Caption session stopped".into()));
        }
        let rows: Vec<_> = missing
            .iter()
            .zip(&texts)
            .map(|((s, key), text)| TranslationRow {
                segment_id: s.id,
                target_lang: target.to_string(),
                backend: key.clone(),
                text: text.clone(),
            })
            .collect();
        cache.insert_batch(&rows).await?;
        output.extend(missing.iter().zip(texts).map(|((s, _), text)| cue(s, text)));
    }
    if cancel.is_cancelled() {
        return Err(ApiError::Conflict("Caption session stopped".into()));
    }
    output.sort_by(|a, b| {
        a.start
            .total_cmp(&b.start)
            .then(a.segment_id.cmp(&b.segment_id))
    });
    Ok(output)
}

fn cue(s: &SourceSegment, text: String) -> CaptionCue {
    CaptionCue {
        segment_id: s.id,
        start: s.start_sec,
        end: s.end_sec,
        text,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use nova_storage::TranscriptRepository;

    /// The key exactly as it was built before the engine's `ArtifactKey`:
    /// rows already in `transcript_translations` must keep hitting.
    fn legacy_cache_key(
        source: &str,
        target: &str,
        text: &str,
        route: &[&ManifestEntry],
    ) -> String {
        use sha2::{Digest, Sha256};
        serde_json::json!({
            "pipeline": "caption-translation-v1",
            "decoding": "marian-greedy-sentences-v2",
            "source": source, "target": target,
            "sourceHash": format!("{:x}", Sha256::digest(text.as_bytes())),
            "models": route.iter().map(|m| serde_json::json!({"id":m.id,"revision":m.revision})).collect::<Vec<_>>(),
        }).to_string()
    }

    #[test]
    fn cache_keys_are_byte_identical_to_the_previous_builder() {
        let manifest = bundled_manifest().unwrap();
        let en_ar = manifest
            .models
            .iter()
            .find(|m| m.id == "opus-mt-en-ar")
            .unwrap();
        for (source, target, text, route) in [
            ("en", "fr", "Hello there.", vec![en_fr()]),
            ("fr", "ar", "Où est « la gare » ? 😀", vec![en_fr(), en_ar]),
            ("ar", "en", "مرحبا", vec![en_ar]),
        ] {
            assert_eq!(
                cache_key(source, target, text, &route),
                legacy_cache_key(source, target, text, &route)
            );
        }
    }

    async fn fixture() -> (tempfile::TempDir, sqlx::SqlitePool, Vec<SourceSegment>) {
        let dir = tempfile::tempdir().unwrap();
        let pool = nova_storage::init_profile_db(dir.path().join("profile.db").to_str().unwrap())
            .await
            .unwrap();
        let transcripts = TranscriptRepository::new(&pool);
        let id = transcripts
            .get_or_create_transcript("fixture", "vod", 1, 0, "en", "m", "", "")
            .await
            .unwrap();
        let ids = transcripts
            .append_segments(
                id,
                &[nova_core::TranscriptSegment {
                    seq: 0,
                    start_sec: 4.0,
                    end_sec: 5.0,
                    text: "Hello".into(),
                    words: None,
                }],
            )
            .await
            .unwrap();
        let segments = transcripts.segments_by_ids(id, &ids).await.unwrap();
        (dir, pool, segments)
    }

    fn en_fr() -> &'static ManifestEntry {
        bundled_manifest()
            .unwrap()
            .models
            .iter()
            .find(|m| m.id == "opus-mt-en-fr")
            .unwrap()
    }

    #[tokio::test]
    async fn warm_cache_skips_inference_even_when_the_model_is_unavailable() {
        let (_dir, pool, segments) = fixture().await;
        let cancel = RuntimeCancellation::default();
        let cold = translate_cached_batch(
            &pool,
            segments.clone(),
            "en",
            "fr",
            &[en_fr()],
            &cancel,
            |texts| async move {
                assert_eq!(texts, ["Hello"]);
                Ok(vec!["Bonjour".into()])
            },
        )
        .await
        .unwrap();
        assert_eq!((cold[0].start, cold[0].end), (4.0, 5.0));
        let warm = translate_cached_batch(
            &pool,
            segments.clone(),
            "en",
            "fr",
            &[en_fr()],
            &cancel,
            |_| async { panic!("a warm cache must not acquire the unavailable model") },
        )
        .await
        .unwrap();
        assert_eq!(warm[0].text, "Bonjour");
        let mut next = en_fr().clone();
        next.revision.push_str("-next");
        let miss =
            translate_cached_batch(&pool, segments, "en", "fr", &[&next], &cancel, |_| async {
                Err(ApiError::Internal("offline model".into()))
            })
            .await;
        assert!(miss.is_err(), "new revision must not reuse previous text");
    }

    #[tokio::test]
    async fn cancelled_failed_or_malformed_inference_never_populates_the_cache() {
        let (_dir, pool, segments) = fixture().await;
        for result in [
            Ok(vec![]),
            Ok(vec![" ".into()]),
            Err(ApiError::Internal("failed".into())),
        ] {
            let cancel = RuntimeCancellation::default();
            assert!(translate_cached_batch(
                &pool,
                segments.clone(),
                "en",
                "fr",
                &[en_fr()],
                &cancel,
                |_| async { result }
            )
            .await
            .is_err());
            assert_eq!(TranslationRepository::new(&pool).count().await.unwrap(), 0);
        }
        let cancel = RuntimeCancellation::default();
        assert!(translate_cached_batch(
            &pool,
            segments,
            "en",
            "fr",
            &[en_fr()],
            &cancel,
            |_| async {
                cancel.cancel();
                Ok(vec!["Bonjour".into()])
            }
        )
        .await
        .is_err());
        assert_eq!(TranslationRepository::new(&pool).count().await.unwrap(), 0);
    }

    #[test]
    fn languages_normalize_track_tags_and_reject_unknowns() {
        assert_eq!(language_base("fr-CA"), Some("fr".into()));
        assert_eq!(language_base("ARA"), Some("ar".into()));
        assert_eq!(language_base("und"), None);
    }

    #[test]
    fn cache_identity_changes_with_source_direction_revision_and_route() {
        let manifest = bundled_manifest().unwrap();
        let mut entry = manifest
            .models
            .iter()
            .find(|m| m.id == "opus-mt-en-fr")
            .unwrap()
            .clone();
        let key = cache_key("en", "fr", "Hello", &[&entry]);
        assert_ne!(key, cache_key("en", "fr", "Hello!", &[&entry]));
        assert_ne!(key, cache_key("fr", "en", "Hello", &[&entry]));
        assert_ne!(key, cache_key("en", "fr", "Hello", &[&entry, &entry]));
        entry.revision.push_str("-next");
        assert_ne!(key, cache_key("en", "fr", "Hello", &[&entry]));
        let value: serde_json::Value = serde_json::from_str(&key).unwrap();
        assert_eq!(value["pipeline"], "caption-translation-v1");
        assert!(!key.contains("Hello"));
    }

    #[test]
    fn rejects_malformed_engine_output_before_cache_write() {
        assert!(validate_output(&["Bonjour".into()], 1).is_ok());
        assert!(validate_output(&[], 1).is_err());
        assert!(validate_output(&[" ".into()], 1).is_err());
    }
}
