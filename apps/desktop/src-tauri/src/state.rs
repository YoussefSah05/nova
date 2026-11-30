use nova_hls_proxy::{ProxyHandle, SessionRegistry};
use nova_mpv_player::MpvEngine;
use sqlx::SqlitePool;
use std::{
    collections::HashMap,
    sync::atomic::{AtomicU64, Ordering},
    sync::Arc,
};
use tokio::sync::{Mutex, RwLock};

use crate::ai_engine::transcript_writer::TranscriptWriters;
use crate::ai_engine::AiJobs;
use crate::airplay::AirPlayEngine;
use crate::caption_session::CaptionSessionManager;
use crate::desktop_jobs::DesktopJobs;
use crate::model_runtime::ModelRuntimeManager;
use crate::playback_coordinator::PlaybackCoordinator;
use crate::resource_policy::PlaybackActivityGuard;
use crate::thumbnail_session::SeekThumbnailManager;

/// A playback resource held for the page that opened it: its session token,
/// the page epoch it was opened in, and the guard that keeps background work
/// suspended while it plays.
pub struct OwnedPlayback {
    pub token: String,
    pub epoch: u64,
    _guard: PlaybackActivityGuard,
}

/// Search vectors (`(key, vector)` pairs) of one table, by `(source, kind:model)`,
/// each with the table revision it was read at.
type VectorMap<K> = HashMap<(i64, String), (i64, Arc<Vec<(K, Vec<f32>)>>)>;

/// Search vectors kept in memory for one profile at a time (opening another
/// profile's search drops them). An entry is used only while its table's
/// revision (`vector_revisions`) is unchanged, so it is exactly what the
/// database holds: a refresh or re-enrichment shows up on the next search.
#[derive(Default)]
struct VectorCache {
    profile_id: String,
    catalog: VectorMap<i64>,
    series: VectorMap<String>,
}

impl VectorCache {
    fn for_profile(&mut self, profile_id: &str) -> &mut Self {
        if self.profile_id != profile_id {
            *self = Self {
                profile_id: profile_id.to_string(),
                ..Self::default()
            };
        }
        self
    }
}

/// Which table's vectors a cached search reads.
#[derive(Clone, Copy)]
pub struct VectorScope<'a> {
    pub profile_id: &'a str,
    pub source_id: i64,
    /// `"movie"` / `"live"` for the catalog; `"series"` for shows.
    pub kind: &'a str,
    pub model: &'a str,
    /// The table's revision, read before loading.
    pub revision: i64,
}

pub struct AppState {
    /// Pool for app.db (profiles, app_settings).
    pub pool: Arc<SqlitePool>,
    pub active_profile_id: Arc<RwLock<Option<String>>>,
    /// Per-profile SQLite pools, keyed by profile UUID.
    pub profile_pools: Arc<RwLock<HashMap<String, Arc<SqlitePool>>>>,
    /// One set of bounded persisted workers per opened profile.
    pub desktop_jobs: Mutex<HashMap<String, Arc<DesktopJobs>>>,
    /// Serializes profile DB opens: migrations and the canonical-catalog data
    /// step must run once per profile, never concurrently.
    pub profile_open: Arc<Mutex<()>>,
    /// Port the local HLS proxy bound to.
    pub hls_proxy_port: u16,
    /// Shared session registry on the proxy. `resolve_stream` calls
    /// [`SessionRegistry::register`]; `stop_playback` calls `release`.
    pub hls_sessions: SessionRegistry,
    /// Native libmpv playback engine used for reliable IPTV playback.
    pub mpv_engine: Arc<MpvEngine>,
    /// AVFoundation engine used only while an AirPlay route is active. On macOS
    /// it wraps an `AVPlayer` + route picker; elsewhere it's an inert stub.
    pub airplay: Arc<AirPlayEngine>,
    /// Drives streaming caption transcription for the open player (one active
    /// session at a time).
    pub caption_sessions: Arc<CaptionSessionManager>,
    /// The dub of the native player's title, made as it plays (one at a time).
    pub dub_sessions: Arc<crate::dub_session::DubSessions>,
    /// Model downloads (Settings → Models), one at a time.
    pub model_downloads: Arc<crate::model_downloads::DownloadQueue>,
    /// Seek-bar thumbnails for the item that is playing (one at a time).
    pub seek_thumbnails: Arc<SeekThumbnailManager>,
    /// Service-level AI jobs built on the caption session (translation).
    pub ai_jobs: AiJobs,
    /// One writer per transcript, shared by player sessions and title jobs.
    pub transcript_writers: Arc<TranscriptWriters>,
    /// Owns lazily loaded AI backends and prevents unload during active use.
    pub model_runtime: Arc<ModelRuntimeManager>,
    /// Playback policy of the native session: resume, progress, completion,
    /// next episode (Rust-owned; React renders).
    pub playback: Arc<PlaybackCoordinator>,
    /// Native mpv has one replaceable session; this tracks its lifetime.
    pub mpv_activity: Mutex<Option<OwnedPlayback>>,
    /// Web/HLS sessions, by proxy token.
    pub stream_activity: Mutex<HashMap<String, OwnedPlayback>>,
    /// AirPlay has one AVPlayer item (token: its proxy session).
    pub airplay_activity: Mutex<Option<OwnedPlayback>>,
    /// Writes the TV's watch progress while a title plays on AirPlay.
    pub airplay_progress: Mutex<Option<crate::airplay_progress::AirPlayProgress>>,
    /// A live channel's captions on the TV, with its proxy session's token.
    pub airplay_live_captions: Mutex<Option<(String, crate::live_captions::LiveCaptions)>>,
    /// The proxy itself, for cast links (`None` in tests that don't cast).
    pub proxy: Option<Arc<ProxyHandle>>,
    /// Google Cast: discovery and the one cast that is playing.
    pub casting: Arc<crate::cast_session::CastManager>,
    /// A cast has one proxy session (token) owned by a page.
    pub cast_activity: Mutex<Option<OwnedPlayback>>,
    /// Bumped whenever the webview starts loading a page: playback opened for
    /// an older page has no owner left and is released (see `lifecycle`).
    page_epoch: AtomicU64,
    /// Search vectors of the profile being searched (see [`VectorCache`]).
    vector_cache: Mutex<VectorCache>,
}

impl AppState {
    pub fn new(pool: SqlitePool, hls_proxy_port: u16, hls_sessions: SessionRegistry) -> Self {
        let pool = Arc::new(pool);
        let mpv_engine = MpvEngine::new();
        Self {
            pool: pool.clone(),
            active_profile_id: Arc::new(RwLock::new(None)),
            profile_pools: Arc::new(RwLock::new(HashMap::new())),
            desktop_jobs: Mutex::new(HashMap::new()),
            profile_open: Arc::new(Mutex::new(())),
            hls_proxy_port,
            hls_sessions,
            playback: PlaybackCoordinator::new(mpv_engine.clone()),
            mpv_engine,
            airplay: AirPlayEngine::new(),
            caption_sessions: Arc::new(CaptionSessionManager::new()),
            dub_sessions: Arc::new(crate::dub_session::DubSessions::new()),
            model_downloads: Arc::new(crate::model_downloads::DownloadQueue::new()),
            seek_thumbnails: Arc::new(SeekThumbnailManager::new()),
            ai_jobs: AiJobs::new(),
            transcript_writers: Arc::new(TranscriptWriters::new()),
            model_runtime: Arc::new(ModelRuntimeManager::new(pool)),
            mpv_activity: Mutex::new(None),
            stream_activity: Mutex::new(HashMap::new()),
            airplay_activity: Mutex::new(None),
            airplay_progress: Mutex::new(None),
            airplay_live_captions: Mutex::new(None),
            proxy: None,
            casting: Arc::new(crate::cast_session::CastManager::new()),
            cast_activity: Mutex::new(None),
            page_epoch: AtomicU64::new(0),
            vector_cache: Mutex::new(VectorCache::default()),
        }
    }

    /// Keep the proxy for cast links; it lives as long as the app.
    pub fn with_proxy(mut self, proxy: Arc<ProxyHandle>) -> Self {
        self.proxy = Some(proxy);
        self
    }

    /// The current page's epoch; capture it before a playback open awaits.
    pub fn page_epoch(&self) -> u64 {
        self.page_epoch.load(Ordering::SeqCst)
    }

    /// A new page started loading; returns its epoch.
    pub fn next_page(&self) -> u64 {
        self.page_epoch.fetch_add(1, Ordering::SeqCst) + 1
    }

    /// Hold a playback resource for the page of `epoch`.
    pub fn own_playback(&self, token: String, epoch: u64) -> OwnedPlayback {
        OwnedPlayback {
            token,
            epoch,
            _guard: self.model_runtime.playback_activity(),
        }
    }

    /// Returns the pool for a profile, or `None` if it hasn't been opened yet.
    pub async fn profile_pool(&self, profile_id: &str) -> Option<Arc<SqlitePool>> {
        self.profile_pools.read().await.get(profile_id).cloned()
    }

    pub async fn insert_profile_pool(&self, profile_id: String, pool: SqlitePool) {
        self.profile_pools
            .write()
            .await
            .insert(profile_id, Arc::new(pool));
    }

    pub async fn jobs_for_profile(
        &self,
        profile_id: &str,
        pool: Arc<SqlitePool>,
        app: tauri::AppHandle,
    ) -> Arc<DesktopJobs> {
        let mut jobs = self.desktop_jobs.lock().await;
        if let Some(existing) = jobs.get(profile_id) {
            return Arc::clone(existing);
        }
        let app_data = tauri::Manager::path(&app)
            .app_data_dir()
            .unwrap_or_default();
        let worker = Arc::new(DesktopJobs::new(
            profile_id,
            pool,
            app,
            Arc::clone(&self.model_runtime),
            Arc::clone(&self.transcript_writers),
            app_data,
        ));
        // First creation in this process: no worker for this profile has run
        // yet, so any `running` row was interrupted by a previous process.
        worker.recover_interrupted().await;
        worker.kick_all();
        // Automatic playlist refreshes, only while this is the active profile.
        let scheduler = Arc::downgrade(&worker);
        let active = Arc::clone(&self.active_profile_id);
        let owner = profile_id.to_string();
        tauri::async_runtime::spawn(async move {
            loop {
                let Some(worker) = scheduler.upgrade() else {
                    return;
                };
                if active.read().await.as_deref() == Some(owner.as_str()) {
                    worker.schedule_due_refreshes().await;
                }
                drop(worker);
                tokio::time::sleep(crate::desktop_jobs::SCHEDULE_INTERVAL).await;
            }
        });
        jobs.insert(profile_id.to_string(), Arc::clone(&worker));
        worker
    }

    /// Existing workers only; never creates or recovers a profile's queues.
    pub async fn existing_jobs(&self, profile_id: &str) -> Option<Arc<DesktopJobs>> {
        self.desktop_jobs.lock().await.get(profile_id).cloned()
    }

    pub async fn track_stream_activity(&self, token: String, epoch: u64) {
        let owned = self.own_playback(token.clone(), epoch);
        self.stream_activity.lock().await.insert(token, owned);
    }

    pub async fn release_stream_activity(&self, token: &str) {
        self.stream_activity.lock().await.remove(token);
    }

    /// Film or channel vectors for a search: the cached copy while the
    /// catalog revision is unchanged, else `load` (and cache it).
    pub async fn catalog_vectors<F, Fut>(
        &self,
        scope: VectorScope<'_>,
        load: F,
    ) -> Result<Arc<Vec<(i64, Vec<f32>)>>, String>
    where
        F: FnOnce() -> Fut,
        Fut: std::future::Future<Output = Result<Vec<(i64, Vec<f32>)>, String>>,
    {
        self.cached_vectors(scope, |c| &mut c.catalog, load).await
    }

    /// Show vectors for a search, cached like [`Self::catalog_vectors`].
    pub async fn series_vectors<F, Fut>(
        &self,
        scope: VectorScope<'_>,
        load: F,
    ) -> Result<Arc<Vec<(String, Vec<f32>)>>, String>
    where
        F: FnOnce() -> Fut,
        Fut: std::future::Future<Output = Result<Vec<(String, Vec<f32>)>, String>>,
    {
        self.cached_vectors(scope, |c| &mut c.series, load).await
    }

    async fn cached_vectors<K, F, Fut>(
        &self,
        scope: VectorScope<'_>,
        table: fn(&mut VectorCache) -> &mut VectorMap<K>,
        load: F,
    ) -> Result<Arc<Vec<(K, Vec<f32>)>>, String>
    where
        F: FnOnce() -> Fut,
        Fut: std::future::Future<Output = Result<Vec<(K, Vec<f32>)>, String>>,
    {
        let key = (scope.source_id, format!("{}:{}", scope.kind, scope.model));
        {
            let mut cache = self.vector_cache.lock().await;
            if let Some((revision, vectors)) = table(cache.for_profile(scope.profile_id)).get(&key)
            {
                if *revision == scope.revision {
                    return Ok(Arc::clone(vectors));
                }
            }
        }
        // Loaded without the lock, so other searches aren't held up. The
        // revision was read before loading: if a write lands in between, the
        // next search sees a newer revision and reloads.
        let vectors = Arc::new(load().await?);
        let mut cache = self.vector_cache.lock().await;
        table(cache.for_profile(scope.profile_id))
            .insert(key, (scope.revision, Arc::clone(&vectors)));
        Ok(vectors)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn search_vectors_are_reused_only_for_the_same_profile_source_and_revision() {
        let dir = tempfile::tempdir().unwrap();
        let pool = nova_storage::init_app_db(dir.path().join("app.db").to_str().unwrap())
            .await
            .unwrap();
        let state = AppState::new(pool, 0, SessionRegistry::default());
        let loads = std::sync::atomic::AtomicUsize::new(0);
        let scope = |profile_id, source_id, revision| VectorScope {
            profile_id,
            source_id,
            kind: "movie",
            model: "m",
            revision,
        };
        let read = |scope: VectorScope<'static>, id: i64| {
            let loads = &loads;
            let state = &state;
            async move {
                state
                    .catalog_vectors(scope, || async move {
                        loads.fetch_add(1, Ordering::SeqCst);
                        Ok(vec![(id, vec![1.0, 0.0])])
                    })
                    .await
                    .unwrap()
            }
        };

        assert_eq!(read(scope("a", 1, 5), 1).await[0].0, 1);
        // Same profile, source and revision: the cached copy, no reload.
        assert_eq!(read(scope("a", 1, 5), 99).await[0].0, 1);
        assert_eq!(loads.load(Ordering::SeqCst), 1);
        // A new revision (refresh, re-enrichment, even at the same count) reloads.
        assert_eq!(read(scope("a", 1, 6), 2).await[0].0, 2);
        // Another source of the same profile has its own vectors.
        assert_eq!(read(scope("a", 2, 6), 3).await[0].0, 3);
        // Source ids are per profile: another profile never sees these.
        assert_eq!(read(scope("b", 1, 6), 4).await[0].0, 4);
        // Switching back reloads (one profile is kept at a time).
        assert_eq!(read(scope("a", 1, 6), 5).await[0].0, 5);
        assert_eq!(loads.load(Ordering::SeqCst), 5);

        // Shows are cached on their own.
        let shows = state
            .series_vectors(
                VectorScope {
                    kind: "series",
                    ..scope("a", 1, 6)
                },
                || async { Ok(vec![("Dark".to_string(), vec![0.0, 1.0])]) },
            )
            .await
            .unwrap();
        assert_eq!(shows[0].0, "Dark");
        assert_eq!(read(scope("a", 1, 6), 6).await[0].0, 5);
    }

    #[tokio::test]
    async fn stream_tokens_hold_playback_priority_until_released() {
        let dir = tempfile::tempdir().unwrap();
        let pool = nova_storage::init_app_db(dir.path().join("app.db").to_str().unwrap())
            .await
            .unwrap();
        let state = AppState::new(pool, 0, SessionRegistry::default());

        state.track_stream_activity("one".into(), 0).await;
        state.track_stream_activity("two".into(), 0).await;
        assert_eq!(
            state
                .model_runtime
                .snapshot()
                .await
                .active_playback_sessions,
            2
        );

        state.release_stream_activity("one").await;
        assert_eq!(
            state
                .model_runtime
                .snapshot()
                .await
                .active_playback_sessions,
            1
        );
        state.release_stream_activity("two").await;
        assert_eq!(
            state
                .model_runtime
                .snapshot()
                .await
                .active_playback_sessions,
            0
        );
    }
}
