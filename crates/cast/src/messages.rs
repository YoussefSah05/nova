//! JSON payloads of the receiver and media namespaces.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// The Default Media Receiver running on a device, and the transport id
/// media messages go to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppSession {
    pub session_id: String,
    pub transport_id: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum PlayerState {
    Idle,
    Playing,
    Paused,
    Buffering,
    #[default]
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum IdleReason {
    Cancelled,
    Interrupted,
    Finished,
    Error,
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Volume {
    pub level: Option<f64>,
    pub muted: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaInfo {
    pub duration: Option<f64>,
}

/// One entry of a MEDIA_STATUS message.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaStatus {
    pub media_session_id: i64,
    #[serde(default)]
    pub player_state: PlayerState,
    #[serde(default)]
    pub current_time: f64,
    pub idle_reason: Option<IdleReason>,
    pub media: Option<MediaInfo>,
    pub volume: Option<Volume>,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Application {
    #[serde(default)]
    pub app_id: String,
    #[serde(default)]
    pub session_id: String,
    #[serde(default)]
    pub transport_id: String,
    pub display_name: Option<String>,
}

/// The `status` of a RECEIVER_STATUS message.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReceiverStatus {
    #[serde(default)]
    pub applications: Vec<Application>,
    pub volume: Option<Volume>,
}

impl ReceiverStatus {
    pub fn app(&self, app_id: &str) -> Option<AppSession> {
        self.applications
            .iter()
            .find(|a| a.app_id == app_id && !a.transport_id.is_empty())
            .map(|a| AppSession {
                session_id: a.session_id.clone(),
                transport_id: a.transport_id.clone(),
            })
    }
}

/// A WebVTT side track the receiver loads next to the stream.
#[derive(Debug, Clone, PartialEq)]
pub struct TextTrack {
    pub id: u32,
    pub url: String,
    pub name: String,
    /// RFC 5646 tag; required for subtitles.
    pub language: String,
}

/// What to play on the receiver.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct LoadRequest {
    pub url: String,
    pub content_type: String,
    pub live: bool,
    pub title: String,
    pub subtitle: Option<String>,
    pub image: Option<String>,
    /// Where to start a buffered stream, in seconds.
    pub start_at: Option<f64>,
    /// `fmp4` when the HLS segments are fragmented MP4 (Nova's remux);
    /// omitted otherwise, which the receiver reads as MPEG-TS.
    pub hls_segment_format: Option<String>,
    pub tracks: Vec<TextTrack>,
    pub active_track: Option<u32>,
}

impl LoadRequest {
    /// The LOAD payload (without `requestId`).
    pub fn payload(&self) -> Value {
        let mut metadata = json!({ "metadataType": 0, "title": self.title });
        if let Some(subtitle) = &self.subtitle {
            metadata["subtitle"] = json!(subtitle);
        }
        if let Some(image) = &self.image {
            metadata["images"] = json!([{ "url": image }]);
        }
        let mut media = json!({
            "contentId": self.url,
            "contentUrl": self.url,
            "contentType": self.content_type,
            "streamType": if self.live { "LIVE" } else { "BUFFERED" },
            "metadata": metadata,
        });
        if let Some(format) = &self.hls_segment_format {
            media["hlsSegmentFormat"] = json!(format);
            media["hlsVideoSegmentFormat"] = json!(format);
        }
        if !self.tracks.is_empty() {
            media["tracks"] = Value::Array(
                self.tracks
                    .iter()
                    .map(|t| {
                        let mut track = json!({
                            "trackId": t.id,
                            "type": "TEXT",
                            "subtype": "SUBTITLES",
                            "trackContentId": t.url,
                            "trackContentType": "text/vtt",
                            "name": t.name,
                        });
                        if !t.language.is_empty() {
                            track["language"] = json!(t.language);
                        }
                        track
                    })
                    .collect(),
            );
        }
        let mut load = json!({ "type": "LOAD", "media": media, "autoplay": true });
        if let (Some(at), false) = (self.start_at, self.live) {
            load["currentTime"] = json!(at);
        }
        let known = |id: &u32| self.tracks.iter().any(|t| t.id == *id);
        if let Some(track) = self.active_track.filter(known) {
            load["activeTrackIds"] = json!([track]);
        }
        load
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_media_status_parses_with_unknown_and_missing_fields() {
        let status: MediaStatus = serde_json::from_value(json!({
            "mediaSessionId": 3,
            "playerState": "SOMETHING_NEW",
            "playbackRate": 1,
        }))
        .unwrap();
        assert_eq!(status.player_state, PlayerState::Unknown);
        assert_eq!(status.current_time, 0.0);
        let idle: MediaStatus = serde_json::from_value(json!({
            "mediaSessionId": 3, "playerState": "IDLE", "idleReason": "FINISHED",
            "currentTime": 12.5, "media": {"duration": 90.0}
        }))
        .unwrap();
        assert_eq!(idle.idle_reason, Some(IdleReason::Finished));
        assert_eq!(idle.media.unwrap().duration, Some(90.0));
    }

    #[test]
    fn a_live_load_has_no_start_position() {
        let load = LoadRequest {
            url: "http://192.168.1.2:5000/stream/t/master.m3u8".into(),
            content_type: "application/x-mpegurl".into(),
            live: true,
            title: "News".into(),
            start_at: Some(30.0),
            ..Default::default()
        }
        .payload();
        assert_eq!(load["media"]["streamType"], "LIVE");
        assert!(load.get("currentTime").is_none());
        assert!(load["media"].get("hlsSegmentFormat").is_none());
    }
}
