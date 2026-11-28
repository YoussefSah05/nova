//! Title artwork from fanart.tv, used where TMDB has none: a clear-logo
//! wordmark and a text-free background (both curated by the fanart.tv
//! community, backgrounds 1920×1080).
//!
//! API v3.2: `GET https://webservice.fanart.tv/v3.2/{movies|tv}/{id}?api_key=…`.
//! Movies are looked up by TMDB id, shows by TheTVDB id. An unknown id is a
//! 404. The project key is the user's own (fanart.tv asks each app or user to
//! register one); nothing is called without it.
//!
//! Selection is pure: logos in the metadata language, then English, then
//! language-neutral (`lang` `"00"` or empty); HD logos before the older
//! low-resolution set; the most liked first. Backgrounds are text-free by
//! fanart.tv's rules, so any language is accepted, neutral first.

use std::time::Duration;

use serde::Deserialize;

use crate::tmdb_art::{language_code, PickedImage, TitleArt};
use crate::EnrichError;

const API_BASE: &str = "https://webservice.fanart.tv/v3.2";

/// What a title is looked up by on fanart.tv.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FanartSubject {
    /// A film, by its TMDB id.
    Movie { tmdb_id: i64 },
    /// A show, by its TheTVDB id.
    Tv { tvdb_id: i64 },
}

impl FanartSubject {
    fn path(self) -> String {
        match self {
            Self::Movie { tmdb_id } => format!("/movies/{tmdb_id}"),
            Self::Tv { tvdb_id } => format!("/tv/{tvdb_id}"),
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct FanartImage {
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub lang: Option<String>,
    /// fanart.tv sends counts and sizes as strings.
    #[serde(default)]
    pub likes: Option<String>,
    #[serde(default)]
    pub width: Option<String>,
    #[serde(default)]
    pub height: Option<String>,
}

/// The parts of a movie or show response Nova uses.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct FanartImages {
    #[serde(default)]
    pub hdmovielogo: Vec<FanartImage>,
    #[serde(default)]
    pub movielogo: Vec<FanartImage>,
    #[serde(default)]
    pub moviebackground: Vec<FanartImage>,
    #[serde(default)]
    pub hdtvlogo: Vec<FanartImage>,
    #[serde(default)]
    pub clearlogo: Vec<FanartImage>,
    #[serde(default)]
    pub showbackground: Vec<FanartImage>,
}

pub fn parse_images(body: &str) -> Result<FanartImages, EnrichError> {
    serde_json::from_str(body).map_err(|e| EnrichError::Parse(format!("fanart.tv: {e}")))
}

/// TheTVDB id of a show from a TMDB `/tv/{id}` body with `external_ids`
/// appended (Nova's cached detail-page facts request).
pub fn tvdb_id_from_tmdb_tv(body: &str) -> Option<i64> {
    #[derive(Deserialize)]
    struct Ids {
        tvdb_id: Option<i64>,
    }
    #[derive(Deserialize)]
    struct Tv {
        external_ids: Option<Ids>,
    }
    serde_json::from_str::<Tv>(body)
        .ok()?
        .external_ids?
        .tvdb_id
        .filter(|id| *id > 0)
}

fn number(value: &Option<String>) -> i64 {
    value
        .as_deref()
        .and_then(|v| v.trim().parse().ok())
        .unwrap_or(0)
}

/// `None` for language-neutral art.
fn language(image: &FanartImage) -> Option<String> {
    image
        .lang
        .as_deref()
        .map(str::trim)
        .filter(|l| !l.is_empty() && *l != "00")
        .map(str::to_ascii_lowercase)
}

fn usable(image: &FanartImage) -> bool {
    image.url.starts_with("https://") || image.url.starts_with("http://")
}

fn picked(image: &FanartImage) -> PickedImage {
    PickedImage {
        // fanart.tv still lists some assets over http; the same path is served
        // over https, which the webview requires.
        url: image.url.replacen("http://", "https://", 1),
        language: language(image),
        width: number(&image.width),
        height: number(&image.height),
    }
}

/// Choose a logo and a background for `metadata_language` (BCP-47).
pub fn select_title_art(images: &FanartImages, metadata_language: &str) -> TitleArt {
    let want = language_code(metadata_language);
    let lang_rank = |image: &FanartImage| -> Option<u8> {
        match language(image) {
            Some(l) if l == want => Some(0),
            Some(l) if l == "en" => Some(1),
            None => Some(2),
            Some(_) => None,
        }
    };
    // HD sets (tier 0) before the older 400×155 sets (tier 1).
    let logos = images
        .hdmovielogo
        .iter()
        .chain(&images.hdtvlogo)
        .map(|i| (0u8, i))
        .chain(
            images
                .movielogo
                .iter()
                .chain(&images.clearlogo)
                .map(|i| (1u8, i)),
        );
    let logo = logos
        .filter(|(_, i)| usable(i))
        .filter_map(|(tier, i)| lang_rank(i).map(|rank| (rank, tier, i)))
        .min_by_key(|(rank, tier, i)| (*rank, *tier, -number(&i.likes)))
        .map(|(_, _, i)| picked(i));
    let backdrop = images
        .moviebackground
        .iter()
        .chain(&images.showbackground)
        .filter(|i| usable(i))
        .min_by_key(|i| (language(i).is_some(), -number(&i.likes)))
        .map(picked);
    TitleArt { logo, backdrop }
}

/// A fanart.tv client for one project key (and optional personal key).
pub struct FanartClient {
    http: reqwest::Client,
    api_key: String,
}

impl FanartClient {
    pub fn new(api_key: String) -> Result<Self, EnrichError> {
        let http = reqwest::Client::builder()
            .user_agent("Nova/0.1")
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(20))
            .build()
            .map_err(|e| EnrichError::Http(e.to_string()))?;
        Ok(Self { http, api_key })
    }

    /// The images body, or `None` when fanart.tv has no entry for the title.
    pub async fn images(&self, subject: FanartSubject) -> Result<Option<String>, EnrichError> {
        let resp = self
            .http
            .get(format!("{API_BASE}{}", subject.path()))
            .query(&[("api_key", self.api_key.as_str())])
            .send()
            .await
            // `without_url`: the key lives in the query string.
            .map_err(|e| EnrichError::Http(e.without_url().to_string()))?;
        let status = resp.status();
        if status == reqwest::StatusCode::NOT_FOUND {
            return Ok(None);
        }
        if !status.is_success() {
            return Err(EnrichError::Http(format!("fanart.tv {status}")));
        }
        resp.text()
            .await
            .map(Some)
            .map_err(|e| EnrichError::Http(e.without_url().to_string()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MOVIE: &str = r#"{
      "name": "Fixture", "tmdb_id": "550", "imdb_id": "tt0137523",
      "hdmovielogo": [
        {"id": "1", "url": "https://assets.fanart.tv/fanart/de.png", "lang": "de", "likes": "9"},
        {"id": "2", "url": "https://assets.fanart.tv/fanart/en-low.png", "lang": "en", "likes": "1"},
        {"id": "3", "url": "http://assets.fanart.tv/fanart/en-top.png", "lang": "en", "likes": "7", "width": "800", "height": "310"},
        {"id": "4", "url": "https://assets.fanart.tv/fanart/neutral.png", "lang": "00", "likes": "20"}
      ],
      "movielogo": [
        {"id": "5", "url": "https://assets.fanart.tv/fanart/fr-old.png", "lang": "fr", "likes": "3"}
      ],
      "moviebackground": [
        {"id": "6", "url": "https://assets.fanart.tv/fanart/bg-en.jpg", "lang": "en", "likes": "50"},
        {"id": "7", "url": "https://assets.fanart.tv/fanart/bg-a.jpg", "lang": "", "likes": "4"},
        {"id": "8", "url": "https://assets.fanart.tv/fanart/bg-b.jpg", "lang": "00", "likes": "12"}
      ]
    }"#;

    #[test]
    fn prefers_the_metadata_language_then_english_then_neutral() {
        let images = parse_images(MOVIE).unwrap();
        let en = select_title_art(&images, "en-US");
        let logo = en.logo.unwrap();
        assert_eq!(logo.url, "https://assets.fanart.tv/fanart/en-top.png");
        assert_eq!((logo.width, logo.height), (800, 310));
        assert_eq!(logo.language.as_deref(), Some("en"));

        // An older French logo still beats an English HD one for a French UI.
        let fr = select_title_art(&images, "fr-FR").logo.unwrap();
        assert_eq!(fr.url, "https://assets.fanart.tv/fanart/fr-old.png");

        // A German logo is never shown to a Spanish UI; English is.
        let es = select_title_art(&images, "es-ES").logo.unwrap();
        assert_eq!(es.language.as_deref(), Some("en"));
    }

    #[test]
    fn backgrounds_prefer_neutral_and_liked_art() {
        let art = select_title_art(&parse_images(MOVIE).unwrap(), "en-US");
        let bg = art.backdrop.unwrap();
        assert_eq!(bg.url, "https://assets.fanart.tv/fanart/bg-b.jpg");
        assert_eq!(bg.language, None);
    }

    #[test]
    fn shows_use_hdtvlogo_and_showbackground() {
        let body = r#"{"name": "Show", "thetvdb_id": "81189",
          "hdtvlogo": [{"url": "https://assets.fanart.tv/fanart/tv.png", "lang": "en", "likes": "2"}],
          "showbackground": [{"url": "https://assets.fanart.tv/fanart/tv-bg.jpg", "lang": "", "likes": "1"}]
        }"#;
        let art = select_title_art(&parse_images(body).unwrap(), "en-US");
        assert_eq!(
            art.logo.unwrap().url,
            "https://assets.fanart.tv/fanart/tv.png"
        );
        assert_eq!(
            art.backdrop.unwrap().url,
            "https://assets.fanart.tv/fanart/tv-bg.jpg"
        );
        let empty = select_title_art(&parse_images("{}").unwrap(), "en-US");
        assert_eq!(empty, TitleArt::default());
    }

    #[test]
    fn reads_the_tvdb_id_from_tmdb_facts() {
        assert_eq!(
            tvdb_id_from_tmdb_tv(
                r#"{"id": 1399, "external_ids": {"imdb_id": "tt0944947", "tvdb_id": 121361}}"#
            ),
            Some(121361)
        );
        assert_eq!(
            tvdb_id_from_tmdb_tv(r#"{"external_ids": {"tvdb_id": null}}"#),
            None
        );
        assert_eq!(tvdb_id_from_tmdb_tv(r#"{"id": 1}"#), None);
        assert_eq!(tvdb_id_from_tmdb_tv("not json"), None);
    }
}
