//! Title artwork on demand (artwork v1): the TMDB title logo and text-free
//! backdrop of the title the UI is showing (hero, detail page, hover preview).
//!
//! Lazy by design: nothing is fetched in bulk. A title's art is read from
//! `tmdb_title_art`; when missing or stale (other metadata language, older
//! `ARTWORK_VERSION`) and the user enabled TMDB, one cached `/images` request
//! fills it. When TMDB has no logo or no text-free backdrop and the user saved
//! a fanart.tv key, fanart.tv is asked once for the missing part. Offline, or
//! with TMDB off, stored art is returned as is. The command never fails the
//! UI: any problem yields whatever art is known.

use nova_enrich::fanart::{self, tvdb_id_from_tmdb_tv, FanartClient, FanartSubject};
use nova_enrich::tmdb_art::{parse_images, select_title_art, ARTWORK_VERSION};
use nova_enrich::{TmdbClient, TmdbMediaKind};
use nova_storage::{
    ProfileSettingsRepository, StoredTitleArt, TitleArtMedia, TitleArtRepository,
    TmdbCacheRepository,
};
use serde::{Deserialize, Serialize};
use tauri::State;

use super::enrich::{CachedTmdb, TmdbFetch, TmdbRequest};
use super::require_profile_pool;
use crate::ipc::ApiError;
use crate::state::AppState;

/// Which title the art (or facts, or related titles) is for, as the
/// frontend names it: canonical entity IDs only.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TitleArtSubject {
    #[serde(rename_all = "camelCase")]
    Movie { entity_id: String },
    #[serde(rename_all = "camelCase")]
    Series { series_id: String },
}

/// A subject resolved to where its title is listed now.
#[derive(Debug, Clone)]
pub(crate) enum ResolvedSubject {
    Movie {
        entity_id: String,
    },
    Series {
        source_id: i64,
        series_title: String,
    },
}

/// Resolve a series subject to its current `(source_id, series_title)`.
pub(crate) async fn resolve_subject(
    pool: &sqlx::SqlitePool,
    subject: &TitleArtSubject,
) -> Result<ResolvedSubject, ApiError> {
    Ok(match subject {
        TitleArtSubject::Movie { entity_id } => ResolvedSubject::Movie {
            entity_id: entity_id.clone(),
        },
        TitleArtSubject::Series { series_id } => {
            let (source_id, series_title) = super::series_key(pool, series_id).await?;
            ResolvedSubject::Series {
                source_id,
                series_title,
            }
        }
    })
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TitleArtView {
    pub logo_url: Option<String>,
    /// ISO 639-1 of the logo's text (`None`: language-neutral).
    pub logo_language: Option<String>,
    pub logo_width: Option<i64>,
    pub logo_height: Option<i64>,
    /// Text-free backdrop; `None` keeps the title's existing backdrop.
    pub backdrop_url: Option<String>,
}

impl From<StoredTitleArt> for TitleArtView {
    fn from(a: StoredTitleArt) -> Self {
        Self {
            logo_url: a.logo_url,
            logo_language: a.logo_language,
            logo_width: a.logo_width,
            logo_height: a.logo_height,
            backdrop_url: a.backdrop_url,
        }
    }
}

#[tauri::command]
pub async fn get_title_art(
    profile_id: String,
    subject: TitleArtSubject,
    state: State<'_, AppState>,
) -> Result<TitleArtView, ApiError> {
    let pool = require_profile_pool(&profile_id, &state).await?;
    let repo = TitleArtRepository::new(&pool);
    // Never fails for an unknown title: a series no longer listed has no art.
    let subject = match resolve_subject(&pool, &subject).await {
        Ok(subject) => subject,
        Err(ApiError::NotFound(_)) => return Ok(TitleArtView::default()),
        Err(e) => return Err(e),
    };
    let Some((media, tmdb_id)) = tmdb_work(&pool, &subject).await? else {
        return Ok(TitleArtView::default());
    };
    let (client, language) = tmdb_access(&pool).await?;
    let cache = TmdbCacheRepository::new(&pool);
    let tmdb = client.as_ref().map(|client| CachedTmdb {
        client,
        cache: &cache,
    });
    let fanart = fanart_access(&pool).await?;
    Ok(resolve_title_art(
        &repo,
        tmdb.as_ref(),
        fanart.as_ref(),
        media,
        tmdb_id,
        &language,
    )
    .await)
}

/// The TMDB work a title is confidently matched to, if any.
pub(crate) async fn tmdb_work(
    pool: &sqlx::SqlitePool,
    subject: &ResolvedSubject,
) -> Result<Option<(TitleArtMedia, i64)>, ApiError> {
    let repo = TitleArtRepository::new(pool);
    Ok(match subject {
        ResolvedSubject::Movie { entity_id } => repo
            .movie_tmdb_id(entity_id)
            .await?
            .map(|id| (TitleArtMedia::Movie, id)),
        ResolvedSubject::Series {
            source_id,
            series_title,
        } => repo
            .series_tmdb_id(*source_id, series_title)
            .await?
            .map(|id| (TitleArtMedia::Tv, id)),
    })
}

/// The profile's TMDB client (only when enabled with a credential) and its
/// metadata language.
pub(crate) async fn tmdb_access(
    pool: &sqlx::SqlitePool,
) -> Result<(Option<TmdbClient>, String), ApiError> {
    let settings = ProfileSettingsRepository::new(pool).get().await?;
    let language = nova_core::metadata_language(&settings.metadata_language).to_string();
    let credential = settings
        .tmdb_api_key
        .filter(|k| settings.tmdb_enabled && !k.trim().is_empty());
    let client = credential.and_then(|key| TmdbClient::new(key, &language).ok());
    Ok((client, language))
}

/// fanart.tv access, as a trait so tests can serve fixture bodies.
pub(crate) trait FanartFetch {
    /// The images body, or `None` when fanart.tv has no entry for the title.
    async fn images(&self, subject: FanartSubject) -> Result<Option<String>, ApiError>;
}

impl FanartFetch for FanartClient {
    async fn images(&self, subject: FanartSubject) -> Result<Option<String>, ApiError> {
        FanartClient::images(self, subject)
            .await
            .map_err(|e| ApiError::Internal(e.to_string()))
    }
}

/// The profile's fanart.tv client, when it saved a key.
pub(crate) async fn fanart_access(
    pool: &sqlx::SqlitePool,
) -> Result<Option<FanartClient>, ApiError> {
    let settings = ProfileSettingsRepository::new(pool).get().await?;
    Ok(settings
        .fanart_api_key
        .filter(|k| !k.trim().is_empty())
        .and_then(|key| FanartClient::new(key).ok()))
}

/// Stored art when current; otherwise fetch (if a TMDB client is available),
/// store and return it. Falls back to stored (possibly stale) art on errors.
/// When the art lacks a logo or a text-free backdrop and a fanart.tv key is
/// set, fanart.tv is asked once for the missing part.
async fn resolve_title_art(
    repo: &TitleArtRepository<'_>,
    tmdb: Option<&impl TmdbFetch>,
    fanart: Option<&impl FanartFetch>,
    media: TitleArtMedia,
    tmdb_id: i64,
    language: &str,
) -> TitleArtView {
    let stored = repo.get(media, tmdb_id).await.ok().flatten();
    let current = stored
        .as_ref()
        .is_some_and(|a| a.artwork_version >= ARTWORK_VERSION && a.language == language);
    let mut row = match (current, tmdb) {
        (true, _) => stored.clone().expect("current art is stored"),
        (false, Some(tmdb)) => match fetch_tmdb_art(tmdb, media, tmdb_id, language).await {
            Some(row) => row,
            None => return stored.map(Into::into).unwrap_or_default(),
        },
        // Offline or TMDB off: whatever is stored, as is.
        (false, None) => return stored.map(Into::into).unwrap_or_default(),
    };
    let fresh = !current;
    let incomplete = row.logo_url.is_none() || row.backdrop_url.is_none();
    let mut fanart_ran = false;
    if let Some(fanart) = fanart.filter(|_| incomplete && !row.fanart_checked) {
        fanart_ran = fill_from_fanart(fanart, tmdb, media, tmdb_id, language, &mut row).await;
    }
    if fresh || fanart_ran {
        if let Err(e) = repo.put(media, tmdb_id, &row).await {
            tracing::warn!(error = %e, tmdb_id, "title art: could not store");
        }
    }
    row.into()
}

/// TMDB's choice for a title; `None` when TMDB could not be reached. A 404 or
/// an unparsable body records "no art" (not retried until the language or
/// artwork version changes).
async fn fetch_tmdb_art(
    tmdb: &impl TmdbFetch,
    media: TitleArtMedia,
    tmdb_id: i64,
    language: &str,
) -> Option<StoredTitleArt> {
    let kind = match media {
        TitleArtMedia::Movie => TmdbMediaKind::Movie,
        TitleArtMedia::Tv => TmdbMediaKind::Tv,
    };
    let body = match tmdb.fetch(&TmdbRequest::Images(kind, tmdb_id)).await {
        Ok(body) => body,
        Err(e) => {
            tracing::warn!(error = ?e, tmdb_id, "title art: TMDB images unavailable");
            return None;
        }
    };
    let art = body
        .as_deref()
        .and_then(|b| parse_images(b).ok())
        .map(|images| select_title_art(&images, language))
        .unwrap_or_default();
    Some(StoredTitleArt {
        language: language.to_string(),
        logo_url: art.logo.as_ref().map(|l| l.url.clone()),
        logo_language: art.logo.as_ref().and_then(|l| l.language.clone()),
        logo_width: art.logo.as_ref().map(|l| l.width).filter(|w| *w > 0),
        logo_height: art.logo.as_ref().map(|l| l.height).filter(|h| *h > 0),
        backdrop_url: art.backdrop.map(|b| b.url),
        artwork_version: ARTWORK_VERSION,
        fanart_checked: false,
    })
}

/// Fill a missing logo or backdrop from fanart.tv. `true` when fanart.tv gave
/// an answer (art, or "no entry"), so the row records it was consulted; a
/// network failure leaves it to be asked again next time.
async fn fill_from_fanart(
    fanart: &impl FanartFetch,
    tmdb: Option<&impl TmdbFetch>,
    media: TitleArtMedia,
    tmdb_id: i64,
    language: &str,
    row: &mut StoredTitleArt,
) -> bool {
    let subject = match media {
        TitleArtMedia::Movie => FanartSubject::Movie { tmdb_id },
        // Shows are keyed by TheTVDB id, read from TMDB's cached facts.
        TitleArtMedia::Tv => {
            let Some(tmdb) = tmdb else { return false };
            match tmdb
                .fetch(&TmdbRequest::Facts(TmdbMediaKind::Tv, tmdb_id))
                .await
            {
                Ok(body) => match body.as_deref().and_then(tvdb_id_from_tmdb_tv) {
                    Some(tvdb_id) => FanartSubject::Tv { tvdb_id },
                    None => {
                        row.fanart_checked = true;
                        return true;
                    }
                },
                Err(_) => return false,
            }
        }
    };
    let body = match fanart.images(subject).await {
        Ok(body) => body,
        Err(e) => {
            tracing::warn!(error = ?e, tmdb_id, "title art: fanart.tv unavailable");
            return false;
        }
    };
    let art = body
        .as_deref()
        .and_then(|b| fanart::parse_images(b).ok())
        .map(|images| fanart::select_title_art(&images, language))
        .unwrap_or_default();
    if row.logo_url.is_none() {
        if let Some(logo) = art.logo {
            row.logo_url = Some(logo.url);
            row.logo_language = logo.language;
            row.logo_width = Some(logo.width).filter(|w| *w > 0);
            row.logo_height = Some(logo.height).filter(|h| *h > 0);
        }
    }
    if row.backdrop_url.is_none() {
        row.backdrop_url = art.backdrop.map(|b| b.url);
    }
    row.fanart_checked = true;
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::collections::HashMap;

    #[test]
    fn subjects_are_named_by_canonical_ids_only() {
        let series: TitleArtSubject =
            serde_json::from_str(r#"{"kind":"series","seriesId":"ser-1"}"#).unwrap();
        assert!(matches!(series, TitleArtSubject::Series { series_id } if series_id == "ser-1"));
        let movie: TitleArtSubject =
            serde_json::from_str(r#"{"kind":"movie","entityId":"mov-1"}"#).unwrap();
        assert!(matches!(movie, TitleArtSubject::Movie { entity_id } if entity_id == "mov-1"));
        // The provider-title form is gone.
        assert!(serde_json::from_str::<TitleArtSubject>(
            r#"{"kind":"series","sourceId":1,"seriesTitle":"Dark"}"#
        )
        .is_err());
    }

    struct Fixture {
        language: String,
        bodies: HashMap<String, Option<String>>,
        requested: RefCell<Vec<String>>,
    }

    impl Fixture {
        fn new(language: &str) -> Self {
            Self {
                language: language.into(),
                bodies: HashMap::new(),
                requested: RefCell::new(Vec::new()),
            }
        }
        fn with(mut self, key: &str, body: Option<&str>) -> Self {
            self.bodies.insert(key.into(), body.map(str::to_owned));
            self
        }
    }

    impl TmdbFetch for Fixture {
        fn language(&self) -> &str {
            &self.language
        }
        async fn fetch(&self, request: &TmdbRequest) -> Result<Option<String>, ApiError> {
            let key = request.cache_key(&self.language);
            self.requested.borrow_mut().push(key.clone());
            self.bodies
                .get(&key)
                .cloned()
                .ok_or_else(|| ApiError::Internal(format!("no fixture for {key}")))
        }
    }

    const IMAGES: &str = r#"{
      "logos": [
        {"file_path": "/en.png", "iso_639_1": "en", "vote_average": 5.0, "width": 800, "height": 300},
        {"file_path": "/fr.png", "iso_639_1": "fr", "vote_average": 4.0, "width": 600, "height": 200}
      ],
      "backdrops": [{"file_path": "/clean.jpg", "iso_639_1": null, "vote_average": 5.0}]
    }"#;

    const NO_FANART: Option<&FanartFixture> = None;

    #[derive(Default)]
    struct FanartFixture {
        bodies: HashMap<String, Option<String>>,
        requested: RefCell<Vec<String>>,
    }

    impl FanartFixture {
        fn with(mut self, subject: FanartSubject, body: Option<&str>) -> Self {
            self.bodies
                .insert(format!("{subject:?}"), body.map(str::to_owned));
            self
        }
    }

    impl FanartFetch for FanartFixture {
        async fn images(&self, subject: FanartSubject) -> Result<Option<String>, ApiError> {
            let key = format!("{subject:?}");
            self.requested.borrow_mut().push(key.clone());
            self.bodies
                .get(&key)
                .cloned()
                .ok_or_else(|| ApiError::Internal(format!("no fanart fixture for {key}")))
        }
    }

    /// A logo in English, and only backdrops with text on them.
    const IMAGES_NO_CLEAN_BACKDROP: &str = r#"{
      "logos": [{"file_path": "/en.png", "iso_639_1": "en", "vote_average": 5.0, "width": 800, "height": 300}],
      "backdrops": [{"file_path": "/titled.jpg", "iso_639_1": "en", "vote_average": 5.0}]
    }"#;

    const FANART: &str = r#"{
      "hdmovielogo": [{"url": "https://assets.fanart.tv/fanart/logo.png", "lang": "en", "likes": "3"}],
      "moviebackground": [{"url": "https://assets.fanart.tv/fanart/bg.jpg", "lang": "", "likes": "5"}]
    }"#;

    const FANART_TV: &str = r#"{
      "hdtvlogo": [{"url": "https://assets.fanart.tv/fanart/tv.png", "lang": "en", "likes": "1"}],
      "showbackground": [{"url": "https://assets.fanart.tv/fanart/tv-bg.jpg", "lang": "00", "likes": "1"}]
    }"#;

    #[tokio::test]
    async fn fanart_fills_only_what_tmdb_lacks_and_is_asked_once() {
        let (_dir, pool) = pool().await;
        let repo = TitleArtRepository::new(&pool);
        let tmdb =
            Fixture::new("en-US").with("movie-images-v1::238", Some(IMAGES_NO_CLEAN_BACKDROP));
        let fanart =
            FanartFixture::default().with(FanartSubject::Movie { tmdb_id: 238 }, Some(FANART));

        let art = resolve_title_art(
            &repo,
            Some(&tmdb),
            Some(&fanart),
            TitleArtMedia::Movie,
            238,
            "en-US",
        )
        .await;
        assert_eq!(
            art.logo_url.as_deref(),
            Some("https://image.tmdb.org/t/p/w500/en.png"),
            "TMDB's logo is kept"
        );
        assert_eq!(
            art.backdrop_url.as_deref(),
            Some("https://assets.fanart.tv/fanart/bg.jpg"),
            "fanart.tv supplies the text-free backdrop"
        );
        let again = resolve_title_art(
            &repo,
            Some(&tmdb),
            Some(&fanart),
            TitleArtMedia::Movie,
            238,
            "en-US",
        )
        .await;
        assert_eq!(again, art);
        assert_eq!(fanart.requested.borrow().len(), 1, "fanart.tv asked once");

        // Complete TMDB art never calls fanart.tv.
        let complete = Fixture::new("en-US").with("movie-images-v1::7", Some(IMAGES));
        let unused = FanartFixture::default();
        resolve_title_art(
            &repo,
            Some(&complete),
            Some(&unused),
            TitleArtMedia::Movie,
            7,
            "en-US",
        )
        .await;
        assert!(unused.requested.borrow().is_empty());
    }

    #[tokio::test]
    async fn art_stored_before_a_key_was_added_is_completed_later() {
        let (_dir, pool) = pool().await;
        let repo = TitleArtRepository::new(&pool);
        let tmdb = Fixture::new("en-US").with(
            "movie-images-v1::238",
            Some(r#"{"logos": [], "backdrops": []}"#),
        );
        let none = resolve_title_art(
            &repo,
            Some(&tmdb),
            NO_FANART,
            TitleArtMedia::Movie,
            238,
            "en-US",
        )
        .await;
        assert_eq!(none, TitleArtView::default());

        // A key is saved later: no new TMDB request, fanart.tv fills both.
        let fanart =
            FanartFixture::default().with(FanartSubject::Movie { tmdb_id: 238 }, Some(FANART));
        let art = resolve_title_art(
            &repo,
            Some(&tmdb),
            Some(&fanart),
            TitleArtMedia::Movie,
            238,
            "en-US",
        )
        .await;
        assert_eq!(
            art.logo_url.as_deref(),
            Some("https://assets.fanart.tv/fanart/logo.png")
        );
        assert_eq!(art.logo_language.as_deref(), Some("en"));
        assert_eq!(
            art.backdrop_url.as_deref(),
            Some("https://assets.fanart.tv/fanart/bg.jpg")
        );
        assert_eq!(tmdb.requested.borrow().len(), 1);
    }

    #[tokio::test]
    async fn shows_are_looked_up_by_tvdb_id_and_failures_are_retried() {
        let (_dir, pool) = pool().await;
        let repo = TitleArtRepository::new(&pool);
        let tmdb = Fixture::new("en-US")
            .with(
                "tv-images-v1::1399",
                Some(r#"{"logos": [], "backdrops": []}"#),
            )
            .with(
                "tv-facts-v1::1399",
                Some(r#"{"external_ids": {"tvdb_id": 121361}}"#),
            );

        // fanart.tv down: nothing recorded as checked.
        let down = FanartFixture::default();
        let art = resolve_title_art(
            &repo,
            Some(&tmdb),
            Some(&down),
            TitleArtMedia::Tv,
            1399,
            "en-US",
        )
        .await;
        assert_eq!(art, TitleArtView::default());
        assert_eq!(
            down.requested.borrow().as_slice(),
            ["Tv { tvdb_id: 121361 }"]
        );

        let up =
            FanartFixture::default().with(FanartSubject::Tv { tvdb_id: 121361 }, Some(FANART_TV));
        let art = resolve_title_art(
            &repo,
            Some(&tmdb),
            Some(&up),
            TitleArtMedia::Tv,
            1399,
            "en-US",
        )
        .await;
        assert_eq!(
            art.logo_url.as_deref(),
            Some("https://assets.fanart.tv/fanart/tv.png")
        );
        assert_eq!(
            art.backdrop_url.as_deref(),
            Some("https://assets.fanart.tv/fanart/tv-bg.jpg")
        );
    }

    async fn pool() -> (tempfile::TempDir, sqlx::SqlitePool) {
        let dir = tempfile::tempdir().unwrap();
        let pool = nova_storage::init_profile_db(dir.path().join("p.db").to_str().unwrap())
            .await
            .unwrap();
        (dir, pool)
    }

    #[tokio::test]
    async fn fetches_once_then_serves_stored_art() {
        let (_dir, pool) = pool().await;
        let repo = TitleArtRepository::new(&pool);
        let tmdb = Fixture::new("fr-FR").with("movie-images-v1::238::fr-FR", Some(IMAGES));

        let art = resolve_title_art(
            &repo,
            Some(&tmdb),
            NO_FANART,
            TitleArtMedia::Movie,
            238,
            "fr-FR",
        )
        .await;
        assert_eq!(
            art.logo_url.as_deref(),
            Some("https://image.tmdb.org/t/p/w500/fr.png")
        );
        assert_eq!(art.logo_language.as_deref(), Some("fr"));
        assert_eq!((art.logo_width, art.logo_height), (Some(600), Some(200)));
        assert_eq!(
            art.backdrop_url.as_deref(),
            Some("https://image.tmdb.org/t/p/w1280/clean.jpg")
        );

        let again = resolve_title_art(
            &repo,
            Some(&tmdb),
            NO_FANART,
            TitleArtMedia::Movie,
            238,
            "fr-FR",
        )
        .await;
        assert_eq!(again, art);
        assert_eq!(
            tmdb.requested.borrow().len(),
            1,
            "stored art is not refetched"
        );

        // Offline / TMDB off: stored art still shows.
        let offline = resolve_title_art(
            &repo,
            None::<&Fixture>,
            NO_FANART,
            TitleArtMedia::Movie,
            238,
            "fr-FR",
        )
        .await;
        assert_eq!(offline, art);
    }

    #[tokio::test]
    async fn a_language_change_refetches_and_a_404_is_remembered() {
        let (_dir, pool) = pool().await;
        let repo = TitleArtRepository::new(&pool);
        let fr = Fixture::new("fr-FR").with("movie-images-v1::238::fr-FR", Some(IMAGES));
        resolve_title_art(
            &repo,
            Some(&fr),
            NO_FANART,
            TitleArtMedia::Movie,
            238,
            "fr-FR",
        )
        .await;

        let en = Fixture::new("en-US").with("movie-images-v1::238", Some(IMAGES));
        let art = resolve_title_art(
            &repo,
            Some(&en),
            NO_FANART,
            TitleArtMedia::Movie,
            238,
            "en-US",
        )
        .await;
        assert_eq!(
            art.logo_url.as_deref(),
            Some("https://image.tmdb.org/t/p/w500/en.png")
        );

        let gone = Fixture::new("en-US").with("tv-images-v1::9", None);
        let none =
            resolve_title_art(&repo, Some(&gone), NO_FANART, TitleArtMedia::Tv, 9, "en-US").await;
        assert_eq!(none, TitleArtView::default());
        resolve_title_art(&repo, Some(&gone), NO_FANART, TitleArtMedia::Tv, 9, "en-US").await;
        assert_eq!(gone.requested.borrow().len(), 1, "404 not retried");
    }

    #[tokio::test]
    async fn fetch_errors_fall_back_to_stored_art_without_overwriting_it() {
        let (_dir, pool) = pool().await;
        let repo = TitleArtRepository::new(&pool);
        let fr = Fixture::new("fr-FR").with("movie-images-v1::238::fr-FR", Some(IMAGES));
        let stored = resolve_title_art(
            &repo,
            Some(&fr),
            NO_FANART,
            TitleArtMedia::Movie,
            238,
            "fr-FR",
        )
        .await;

        // English wanted, network down: the French art is better than nothing.
        let failing = Fixture::new("en-US");
        let art = resolve_title_art(
            &repo,
            Some(&failing),
            NO_FANART,
            TitleArtMedia::Movie,
            238,
            "en-US",
        )
        .await;
        assert_eq!(art, stored);
        let row = repo.get(TitleArtMedia::Movie, 238).await.unwrap().unwrap();
        assert_eq!(row.language, "fr-FR", "a failed fetch never overwrites");
    }
}
