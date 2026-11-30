pub mod ai_engine;
pub mod airplay;
pub mod airplay_captions;
#[cfg(target_os = "macos")]
pub mod airplay_progress;
pub mod airplay_remote;
pub mod artwork_protocol;
pub mod caption_session;
pub mod cast_session;
pub mod commands;
pub mod desktop_jobs;
#[cfg(target_os = "macos")]
pub mod display_refresh;
pub mod dub_session;
pub mod dub_setup;
pub mod ipc;
pub mod lifecycle;
pub mod live_captions;
pub mod log_redaction;
#[cfg(target_os = "macos")]
pub mod mac_model_library;
pub mod macos_integration;
pub mod memory_pressure;
pub mod model_catalog;
pub mod model_downloads;
pub mod model_install;
pub mod model_registry;
pub mod model_runtime;
#[cfg(target_os = "macos")]
pub mod mpv_layer;
#[cfg(target_os = "macos")]
pub mod native_player_view;
pub mod playback_coordinator;
pub mod resource_policy;
pub mod state;
pub mod thumbnail_session;
#[cfg(all(target_os = "macos", debug_assertions))]
mod ui_snapshot;

use std::sync::Arc;

use nova_mpv_player::{EventEmitter, MpvEngine};
use nova_storage::init_app_db;
use tauri::{webview::PageLoadEvent, AppHandle, Emitter, Manager, RunEvent};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Every line redacted: no URL in a log keeps its credentials.
    log_redaction::init();

    let (pool, proxy_handle) = tauri::async_runtime::block_on(async {
        let data_dir = validation_data_dir().unwrap_or_else(|| {
            dirs::data_dir()
                .unwrap_or_else(|| std::path::PathBuf::from("."))
                .join("nova")
        });
        std::fs::create_dir_all(&data_dir).expect("failed to create Nova data dir");
        let db_path = data_dir.join("app.db");
        let pool = init_app_db(db_path.to_str().expect("non-utf8 path"))
            .await
            .expect("failed to initialise Nova database");

        // Local HLS reverse proxy. Phase 5 ships a passthrough; later phases
        // rewrite manifests through this port to inject captions.
        let proxy = nova_hls_proxy::start()
            .await
            .expect("failed to start HLS proxy");
        (pool, proxy)
    });

    let proxy_port = proxy_handle.port;
    let proxy_sessions = proxy_handle.sessions().clone();
    // The app state holds the proxy for the process's lifetime (casting
    // opens links on it); the process exit ends it.
    let proxy_handle = std::sync::Arc::new(proxy_handle);

    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        // Remember the window's size / position / maximized state across launches.
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .manage(state::AppState::new(pool, proxy_port, proxy_sessions).with_proxy(proxy_handle))
        .register_asynchronous_uri_scheme_protocol(
            artwork_protocol::SCHEME,
            |ctx, request, responder| {
                artwork_protocol::handle(ctx.app_handle().clone(), request, responder)
            },
        )
        .setup(|app| {
            // GUI launches have a restricted PATH. Resolve the private,
            // verified CLI installed by `just install-whisper` independently.
            nova_transcribe::whisper::configure_whisper_cli(&app.path().app_data_dir()?);
            // Artwork cache behind `nova-art://`: disposable, so it lives in the
            // cache dir; trimmed to its budget once per launch.
            let art_dir = app.path().app_cache_dir()?.join("artwork");
            let artwork = Arc::new(nova_artwork::ArtworkCache::new(
                art_dir,
                nova_artwork::DEFAULT_MAX_BYTES,
            ));
            app.manage(artwork.clone());
            tauri::async_runtime::spawn(async move {
                if let Err(e) = artwork.evict().await {
                    tracing::warn!(error = %e, "artwork cache eviction failed");
                }
            });

            // Tighten AI admission and drop idle models when macOS is short
            // of memory.
            memory_pressure::spawn_monitor(app.state::<state::AppState>().model_runtime.clone());

            let engine = app.state::<state::AppState>().mpv_engine.clone();

            // A removed drive should stop advertising its models even when
            // Settings is closed. The probe only reads local metadata and the
            // app DB; it never touches playback or starts inference.
            let model_pool = app.state::<state::AppState>().pool.clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    if model_registry::refresh_external(&model_pool).await.is_err() {
                        tracing::warn!("could not refresh external model-library status");
                    }
                    tokio::time::sleep(std::time::Duration::from_secs(30)).await;
                }
            });

            // Wire the wakeup callback → "mpv:state" Tauri event. The
            // frontend `PlayerModal` listens for this instead of polling.
            // The playback coordinator's actor, announcing `playback:ended`
            // (autoplay) and `playback:recover` (bounded failover).
            let ended_app = app.handle().clone();
            app.state::<state::AppState>()
                .playback
                .start(Arc::new(move |event| {
                    use playback_coordinator::PlaybackEvent;
                    let sent = match event {
                        PlaybackEvent::Ended(p) => ended_app.emit("playback:ended", *p),
                        PlaybackEvent::Recover(p) => ended_app.emit("playback:recover", p),
                    };
                    if let Err(e) = sent {
                        tracing::debug!(error = %e, "failed to emit a playback event");
                    }
                }));
            let emitter = AppEventEmitter::new(app.handle().clone(), engine.clone());
            if let Err(e) = engine.set_event_emitter(Arc::new(emitter)) {
                tracing::warn!(error = %e, "failed to register mpv event emitter");
            }

            #[cfg(target_os = "macos")]
            if let Some(window) = app.get_webview_window("main") {
                native_player_view::install_mpv_render_view(&window, engine)?;

                // Parallel AVFoundation engine + AirPlay route picker overlay.
                let airplay = app.state::<state::AppState>().airplay.clone();
                airplay::install_picker(&window, &airplay, app.handle());
            }
            // Interface refresh rate (120 Hz on ProMotion unless turned off).
            let display_app = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let pool = display_app.state::<state::AppState>().pool.clone();
                let high = nova_storage::repositories::display_preferences::DisplayPreferencesRepository::new(&pool)
                    .high_refresh_rate()
                    .await
                    .unwrap_or(true);
                commands::display::apply_to_main_window(&display_app, high);
            });
            // Sleep pauses native playback; wake reconnects a live channel.
            lifecycle::observe_power(app.handle());
            // Notch/safe-area geometry, Low Power Mode and the menu bar.
            if let Some(window) = app.get_webview_window("main") {
                macos_integration::install(&window);
            }
            app.set_menu(macos_integration::build_menu(app.handle())?)?;
            app.on_menu_event(|app, event| {
                let _ = app.emit("menu:command", event.id().as_ref());
            });
            // Debug builds: scripted interface snapshots for visual QA.
            #[cfg(all(target_os = "macos", debug_assertions))]
            if let Some(window) = app.get_webview_window("main") {
                ui_snapshot::spawn_from_env(window);
            }
            Ok(())
        })
        // A page starting to load (a reload, or the first load) has no player:
        // nothing a previous page opened may keep playing or hold playback
        // guards. The epoch moves at once, so opens still in flight for the
        // old page undo themselves.
        .on_page_load(|webview, payload| {
            if payload.event() != PageLoadEvent::Started || webview.label() != "main" {
                return;
            }
            let app = webview.app_handle().clone();
            let epoch = app.state::<state::AppState>().next_page();
            tauri::async_runtime::spawn(async move {
                let state = app.state::<state::AppState>();
                lifecycle::release_for_page(&state, Some(&app), epoch).await;
            });
        })
        .invoke_handler(tauri::generate_handler![
            // Phase 1
            commands::list_profiles,
            commands::create_profile,
            commands::delete_profile,
            commands::select_profile,
            commands::profile_recovery::inspect_profile_recovery,
            commands::profile_recovery::recover_profile_copy,
            commands::get_profile_overview,
            // Phase 2
            commands::list_sources,
            commands::add_source,
            commands::refresh_source,
            commands::list_channels,
            commands::count_channels,
            commands::list_channel_countries,
            commands::list_channel_categories,
            commands::list_channel_regions,
            commands::list_channel_groups,
            commands::list_channels_in_group,
            commands::list_live_channels,
            commands::get_live_channel,
            commands::resolve_live_channel,
            commands::list_vod,
            commands::movies::list_movies,
            commands::movies::count_movies,
            commands::movies::get_movie,
            commands::movies::set_movie_favorite,
            commands::movies::set_movie_in_watchlist,
            commands::movies::resolve_movie_playback,
            commands::movies::list_movie_genres,
            commands::movies::list_movie_decades,
            commands::movies::list_library_collections,
            commands::count_vod,
            commands::list_vod_categories,
            commands::list_series,
            commands::count_series,
            commands::series::list_series_genres,
            commands::series::list_series_schedule,
            commands::series::list_series_cards,
            commands::list_series_categories,
            commands::list_series_episodes,
            commands::list_player_episodes,
            // Phase 3
            commands::set_channel_favorite,
            commands::set_vod_favorite,
            commands::set_series_favorite,
            commands::set_channel_in_watchlist,
            commands::set_vod_in_watchlist,
            commands::set_series_in_watchlist,
            commands::list_continue_watching,
            commands::dismiss_continue_watching,
            commands::library::list_library_history,
            // Phase 4 — EPG
            commands::epg::epg_now_and_next,
            commands::epg::epg_range,
            commands::epg::epg_guide,
            commands::epg::list_live_overview,
            commands::epg::epg_refresh_if_stale,
            commands::epg::add_epg_url,
            commands::epg::epg_refresh,
            commands::epg::epg_channels_now_and_next,
            commands::epg::list_epg_feeds,
            // Phase 5 — Playback
            commands::playback::get_proxy_port,
            commands::audio_languages::get_audio_languages,
            commands::playback::resolve_stream,
            commands::playback::stop_playback,
            commands::playback::mpv_open_stream,
            commands::playback::mpv_close,
            commands::playback::mpv_player_state,
            commands::playback::mpv_toggle_pause,
            commands::playback::mpv_seek_relative,
            commands::playback::mpv_seek_absolute,
            commands::playback::mpv_seek_live_edge,
            commands::playback::mpv_set_volume,
            commands::playback::mpv_set_mute,
            commands::playback::mpv_set_audio_track,
            commands::dub::dub_languages,
            commands::dub::start_dub,
            commands::dub::stop_dub,
            commands::dub::dub_status,
            commands::dub_setup::dub_setup_status,
            commands::dub_setup::choose_dub_folder,
            commands::dub_setup::link_dub_folder,
            commands::dub_setup::remove_dub,
            commands::dub_setup::save_hf_token,
            commands::dub_setup::reveal_dub_folder,
            commands::dub_setup::prewarm_dub,
            commands::dub_setup::open_dub_model_page,
            model_catalog::list_model_catalog,
            model_catalog::enqueue_model_downloads,
            model_catalog::cancel_model_download,
            model_catalog::clear_model_downloads,
            model_catalog::model_download_queue,
            model_catalog::remove_model,
            commands::playback::mpv_set_subtitle_track,
            commands::playback::mpv_set_audio_delay,
            commands::playback::mpv_set_sub_delay,
            commands::playback::mpv_set_video_track,
            commands::playback::mpv_set_speed,
            commands::playback::mpv_frame_step,
            commands::playback::mpv_request_redraw,
            commands::playback::mpv_set_video_rect,
            commands::playback::set_player_surface_active,
            commands::playback::record_watch_progress,
            commands::playback::get_resume_position,
            commands::playback::playback_caption_mode,
            commands::playback::playback_caption_position,
            // Phase 6 — Transcription (VOD), streaming caption sessions
            commands::transcription::get_model_status,
            commands::models::list_internal_models,
            commands::models::list_model_controls,
            commands::models::set_model_enabled,
            macos_integration::window_environment,
            commands::display::get_high_refresh_rate,
            commands::display::set_high_refresh_rate,
            commands::models::unload_model,
            commands::models::model_runtime_status,
            commands::models::add_external_model_library,
            commands::models::list_external_model_libraries,
            commands::transcription::download_whisper_model,
            commands::transcription::start_caption_session,
            commands::transcription::prepare_captions,
            commands::transcription::cancel_caption_prepare,
            commands::transcription::prewarm_captions,
            commands::transcription::set_caption_playhead,
            commands::transcription::stop_caption_session,
            commands::series::get_next_episode,
            commands::thumbnails::start_seek_thumbnails,
            commands::thumbnails::stop_seek_thumbnails,
            commands::ai_jobs::ai_job_submit,
            commands::ai_jobs::ai_job_cancel,
            commands::ai_jobs::ai_title_job_submit,
            commands::ai_jobs::ai_title_job_cancel,
            commands::ai_jobs::ai_title_jobs_list,
            commands::translation::download_translation_models,
            commands::translation::download_caption_timing_models,
            // Phase 8 — Search (transcript companion panel + dialogue FTS)
            commands::search::get_transcript,
            commands::search::search_transcript,
            commands::search::search_moments,
            // Semantic / hybrid search (catalog discovery)
            commands::search::semantic_search_catalog,
            commands::search::search_movies,
            commands::search::semantic_search_channels,
            commands::search::semantic_search_series,
            // Phase 6.2 — per-profile caption styling
            commands::caption_style::get_caption_style,
            commands::caption_style::set_caption_style,
            // Catalog enrichment (Phase B) — embeddings de-dup + genre fill
            commands::enrich::get_enrich_model_status,
            commands::enrich::download_enrich_models,
            commands::enrich::start_enrichment,
            commands::title_art::get_title_art,
            commands::title_facts::get_title_facts,
            commands::title_facts::get_season_episodes,
            commands::title_facts::get_series_resume,
            commands::title_facts::open_trailer,
            commands::discovery::get_related_titles,
            commands::discovery::get_trending_in_library,
            commands::channel_logos::match_channel_logos,
            commands::channel_logos::clear_channel_logo_matches,
            commands::channel_logos::get_logo_directory_status,
            // Cleanup — per-profile viewing settings + player episode list
            commands::profile_settings::get_profile_settings,
            commands::profile_settings::set_profile_settings,
            commands::profile_settings::set_tmdb_credential,
            commands::profile_settings::clear_tmdb_credential,
            commands::profile_settings::set_fanart_credential,
            commands::profile_settings::clear_fanart_credential,
            // Cleanup — Settings sections
            commands::settings::update_profile,
            commands::settings::delete_source,
            commands::settings::set_source_auto_refresh,
            commands::settings::remove_whisper_model,
            commands::settings::get_transcription_cache_stats,
            commands::settings::clear_transcription_cache,
            commands::settings::get_artwork_cache_stats,
            commands::settings::clear_artwork_cache,
            commands::settings::get_app_info,
            // Phase 5 — AirPlay (parallel AVPlayer route)
            commands::playback::airplay_open_picker,
            commands::playback::airplay_close_picker,
            commands::playback::airplay_engage,
            commands::playback::airplay_set_captions,
            commands::playback::airplay_reload_captions,
            commands::playback::airplay_disengage,
            commands::playback::airplay_set_paused,
            commands::playback::airplay_seek_absolute,
            commands::playback::airplay_set_mute,
            commands::cast::cast_discovery,
            commands::cast::cast_devices,
            commands::cast::cast_engage,
            commands::cast::cast_disengage,
            commands::cast::cast_set_paused,
            commands::cast::cast_seek_absolute,
            commands::cast::cast_set_volume,
            commands::cast::cast_set_mute,
            commands::cast::cast_status,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Nova")
        .run(|app, event| {
            // Quitting: write the native session's progress and stop every
            // playback resource (ffmpeg remuxes, caption transcription).
            if let RunEvent::Exit = event {
                let state = app.state::<state::AppState>();
                // The TV first: it would play on from its buffer.
                state.airplay.release_for_exit(app);
                tauri::async_runtime::block_on(lifecycle::release_for_exit(&state));
            }
        });
}

/// libmpv wakeup callback adapter. Fires on libmpv's internal thread, so we
/// schedule the actual state snapshot + event emission onto the Tauri async
/// runtime to avoid blocking the wakeup thread.
struct AppEventEmitter {
    app: AppHandle,
    engine: Arc<MpvEngine>,
}

impl AppEventEmitter {
    fn new(app: AppHandle, engine: Arc<MpvEngine>) -> Self {
        Self { app, engine }
    }
}

impl EventEmitter for AppEventEmitter {
    fn wake(&self) {
        // Rust-owned playback policy (resume, progress, end) runs on its own
        // ordered task; the poke never blocks and never delays `mpv:state`.
        self.app.state::<state::AppState>().playback.poke();
        let app = self.app.clone();
        let engine = self.engine.clone();
        // The wakeup callback must return immediately. Snapshot + emit on a
        // background tokio task. We accept that a flurry of wakeups produces
        // a flurry of events — Tauri's IPC channel coalesces sensibly and
        // the frontend's React state setters are idempotent.
        tauri::async_runtime::spawn(async move {
            match engine.state(None) {
                Ok(state) => {
                    if let Err(e) = app.emit("mpv:state", state) {
                        tracing::debug!(error = %e, "failed to emit mpv:state");
                    }
                }
                Err(e) => {
                    tracing::debug!(error = %e, "failed to snapshot mpv state");
                }
            }
        });
    }
}

/// Debug-only isolated profile/database root for repeatable native validation.
/// Release builds always use the normal application directories.
pub(crate) fn validation_data_dir() -> Option<std::path::PathBuf> {
    #[cfg(debug_assertions)]
    {
        std::env::var_os("NOVA_VALIDATION_DIR")
            .map(std::path::PathBuf::from)
            .filter(|p| p.is_absolute())
    }
    #[cfg(not(debug_assertions))]
    {
        None
    }
}
