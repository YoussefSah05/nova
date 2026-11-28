//! Per-playback session registry.
//!
//! A session is created when the player opens a media item: the Tauri command
//! resolves the upstream URL from the DB, calls [`SessionRegistry::register`],
//! and hands the resulting [`SessionInfo`] back to the frontend. The proxy
//! then routes `/stream/{token}/...` and `/captions/{token}/...` requests through
//! the matching session. Dropping/releasing a session kills any ffmpeg
//! remuxer and frees the temp dir.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use crate::captions::CaptionTrack;
use nova_media::{
    is_hevc, probe_stream, url_looks_like_browser_file, url_looks_like_hls_playlist,
    url_looks_like_transport_stream, PlaybackRoute, ProbeError, RemuxError, RemuxSession,
    StreamProbe, VodHls,
};
use thiserror::Error;
use tokio::sync::Mutex;
use uuid::Uuid;

/// Maximum time we wait for ffprobe before giving up and assuming passthrough.
/// IPTV providers can be slow; a probe budget keeps the player snappy.
const PROBE_DEADLINE: Duration = Duration::from_secs(2);
/// Time we give ffmpeg to write `master.m3u8` before declaring the remux
/// failed.
const REMUX_STARTUP: Duration = Duration::from_secs(8);
/// Budget for reading a title's duration when the caller doesn't know it.
const VOD_PROBE_DEADLINE: Duration = Duration::from_secs(5);

#[derive(Debug, Error)]
pub enum SessionError {
    #[error("probe failed: {0}")]
    Probe(#[from] ProbeError),
    #[error("remux failed: {0}")]
    Remux(#[from] RemuxError),
}

/// What the player should do with this session.
///
/// `Hls` - pull `/stream/{token}/master.m3u8` and attach hls.js.
/// `File` - pull the upstream bytes through `/stream/{token}/file`; use
/// the native `<video>` element with byte-range seek.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PlaybackKind {
    Hls,
    File,
}

/// Returned by [`SessionRegistry::register`]; included in the IPC
/// `resolve_stream` response so the player knows how to consume the URL.
#[derive(Debug, Clone)]
pub struct SessionInfo {
    pub token: String,
    pub kind: PlaybackKind,
    pub route: PlaybackRoute,
    /// `true` for VOD/episode, `false` for live. Used to disable the seek bar.
    pub supports_seek: bool,
    pub duration_sec: Option<f64>,
    pub container: Option<String>,
    pub video_codec: Option<String>,
    pub audio_codec: Option<String>,
    pub width: Option<i64>,
    pub height: Option<i64>,
    pub fallback_reason: Option<String>,
}

/// Internal state for a live session. Held behind an `Arc<Mutex>` so the
/// route handlers can borrow without blocking other sessions.
pub(crate) struct Session {
    pub upstream_url: String,
    pub probe: StreamProbe,
    pub route: PlaybackRoute,
    pub fallback_reason: Option<String>,
    pub remux: Option<RemuxSession>,
    /// The title as seekable VOD HLS made on demand (`/vod.m3u8`). Shared so
    /// a request waiting for a segment doesn't hold the session lock.
    pub vod: Option<Arc<VodHls>>,
    /// Subtitle renditions (`/captioned.m3u8`): of the VOD HLS, or of a live
    /// channel's remux with an audio tap.
    pub captions: Vec<CaptionTrack>,
    /// A captioned live channel is listed this far behind its newest segment
    /// (0: not held back).
    pub hold_sec: f64,
    /// The last live segment listed to the receiver: the list never goes
    /// back before it.
    pub listed: Option<u32>,
    /// Live segment start times on the stream's timeline, kept as the
    /// remux's window slides.
    pub live_starts: crate::captions::LiveStarts,
    /// Upstream URLs this session's manifests named, by opaque id.
    pub resources: crate::resources::ResourceTable,
}

#[derive(Clone, Default)]
pub struct SessionRegistry {
    sessions: Arc<Mutex<HashMap<String, Arc<Mutex<Session>>>>>,
    dubs: crate::dub_audio::DubRegistry,
}

impl SessionRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    /// The dub tracks played on the Mac as they are made.
    pub fn dubs(&self) -> &crate::dub_audio::DubRegistry {
        &self.dubs
    }

    /// Probe `upstream_url`, optionally start a remuxer, and remember the
    /// session against a fresh token. The caller hands the token + kind to
    /// the player so it can build the manifest URL.
    pub async fn register(
        &self,
        upstream_url: String,
        is_live: bool,
        route_override: Option<PlaybackRoute>,
    ) -> Result<SessionInfo, SessionError> {
        self.register_for(upstream_url, is_live, route_override, Receiver::Local)
            .await
    }

    /// [`Self::register`] for an AirPlay receiver. HEVC sent as MPEG-TS
    /// (common on live IPTV) is repackaged to fMP4 tagged `hvc1`, video
    /// copied: Apple's HLS allows HEVC only that way, and a receiver given
    /// it as MPEG-TS plays the sound over a black picture.
    pub async fn register_for_airplay(
        &self,
        upstream_url: String,
        is_live: bool,
    ) -> Result<SessionInfo, SessionError> {
        self.register_for(upstream_url, is_live, None, Receiver::AirPlay)
            .await
    }

    async fn register_for(
        &self,
        upstream_url: String,
        is_live: bool,
        route_override: Option<PlaybackRoute>,
        receiver: Receiver,
    ) -> Result<SessionInfo, SessionError> {
        let forced_route = route_override;
        let (probe, mut route, mut fallback_reason) = if let Some(route) = forced_route {
            (
                forced_probe_from_url(&upstream_url, route),
                route,
                Some(format!("player decode fallback forced {route:?}")),
            )
        } else {
            // URL shape is enough for common Xtream/IPTV paths. Avoid blocking
            // startup on ffprobe when a direct route is obvious.
            match fast_probe_from_url(&upstream_url) {
                Some(p) => {
                    let route = p.route;
                    (p, route, None)
                }
                None => match probe_stream(&upstream_url, PROBE_DEADLINE).await {
                    Ok(p) => {
                        let route = p.route;
                        (p, route, None)
                    }
                    Err(e) => {
                        let route = fallback_route_for_url(&upstream_url);
                        // ffprobe's stderr names the input URL (credentials).
                        let reason = nova_core::redact_urls(&format!("probe failed: {e}"));
                        tracing::warn!(
                            error = %e,
                            route = ?route,
                            "probe failed; using fast playback fallback"
                        );
                        (
                            StreamProbe {
                                container: None,
                                format_name: None,
                                video_codec: None,
                                audio_codec: None,
                                duration_sec: None,
                                width: None,
                                height: None,
                                is_playlist_hls: matches!(route, PlaybackRoute::HlsPassthrough),
                                is_transport_stream: matches!(route, PlaybackRoute::RemuxHls),
                                route,
                            },
                            route,
                            Some(reason),
                        )
                    }
                },
            }
        };
        if fallback_reason.is_none() {
            route = probe.route;
        }
        if receiver == Receiver::AirPlay && needs_hvc1_repackage(&probe, route) {
            tracing::info!(from = ?route, "airplay: HEVC repackaged to fMP4 (hvc1)");
            route = PlaybackRoute::RemuxHls;
        }
        // A live channel remuxed for the TV can have captions: its audio is
        // tapped from the remux's output once they are turned on. (A channel
        // the TV plays as it is keeps that route: on the device, sending
        // every live channel through the remux stalled them.)
        let tappable = receiver == Receiver::AirPlay && is_live;

        let remux = if route_requires_remux(route) {
            match RemuxSession::start(
                &upstream_url,
                route,
                REMUX_STARTUP,
                probe.video_codec.as_deref(),
                tappable,
            )
            .await
            {
                Ok(session) => Some(session),
                Err(e) => {
                    if forced_route.is_some() {
                        return Err(SessionError::Remux(e));
                    }
                    let fallback_route = fallback_route_for_probe(&upstream_url, &probe);
                    let reason =
                        nova_core::redact_urls(&format!("remux failed for {route:?}: {e}"));
                    tracing::warn!(
                        error = %e,
                        route = ?route,
                        fallback_route = ?fallback_route,
                        "remux failed; using fast playback fallback"
                    );
                    route = fallback_route;
                    fallback_reason = Some(reason);
                    None
                }
            }
        } else {
            None
        };

        let kind = playback_kind_for_route(route);
        let token = Uuid::new_v4().to_string();
        let duration_sec = probe.duration_sec;
        let container = probe.container.clone();
        let video_codec = probe.video_codec.clone();
        let audio_codec = probe.audio_codec.clone();
        let width = probe.width;
        let height = probe.height;
        let session = Arc::new(Mutex::new(Session {
            upstream_url,
            probe,
            route,
            fallback_reason: fallback_reason.clone(),
            remux,
            vod: None,
            captions: Vec::new(),
            hold_sec: 0.0,
            listed: None,
            live_starts: Default::default(),
            resources: crate::resources::ResourceTable::new(),
        }));
        self.sessions.lock().await.insert(token.clone(), session);

        Ok(SessionInfo {
            token,
            kind,
            route,
            supports_seek: !is_live,
            duration_sec,
            container,
            video_codec,
            audio_codec,
            width,
            height,
            fallback_reason,
        })
    }

    /// Register a single-file title to be served as seekable VOD HLS
    /// (`/stream/{token}/vod.m3u8`, segments made on demand), for players
    /// that can't seek such a file ahead (an Apple TV over AirPlay).
    ///
    /// `duration_hint` is the title's length when the caller knows it (the
    /// local player does); otherwise it's probed. `None` when VOD HLS doesn't
    /// fit: the upstream is already HLS, or its length can't be read. The
    /// caller then registers it the usual way.
    pub async fn register_vod_hls(
        &self,
        upstream_url: String,
        duration_hint: Option<f64>,
        audio_track: u32,
    ) -> Option<SessionInfo> {
        if url_looks_like_hls_playlist(&upstream_url) {
            return None;
        }
        let (probe, duration_sec) = match duration_hint.filter(|d| d.is_finite() && *d > 0.0) {
            Some(duration) => {
                let mut probe = fast_probe_from_url(&upstream_url).unwrap_or_else(|| {
                    forced_probe_from_url(&upstream_url, PlaybackRoute::FilePassthrough)
                });
                probe.duration_sec = Some(duration);
                (probe, duration)
            }
            None => match probe_stream(&upstream_url, VOD_PROBE_DEADLINE).await {
                Ok(probe) if !probe.is_playlist_hls => {
                    let duration = probe.duration_sec.filter(|d| d.is_finite() && *d > 0.0)?;
                    (probe, duration)
                }
                Ok(_) => return None,
                Err(e) => {
                    tracing::warn!(error = %e, "vod-hls: couldn't read the title's length");
                    return None;
                }
            },
        };
        let vod = match VodHls::new(upstream_url.clone(), duration_sec, probe.height) {
            Ok(vod) => vod.with_audio_track(audio_track),
            Err(e) => {
                tracing::warn!(error = %e, "vod-hls: couldn't set up");
                return None;
            }
        };

        let token = Uuid::new_v4().to_string();
        let info = SessionInfo {
            token: token.clone(),
            kind: PlaybackKind::Hls,
            route: probe.route,
            supports_seek: true,
            duration_sec: Some(duration_sec),
            container: probe.container.clone(),
            video_codec: probe.video_codec.clone(),
            audio_codec: probe.audio_codec.clone(),
            width: probe.width,
            height: probe.height,
            fallback_reason: None,
        };
        let route = probe.route;
        let session = Arc::new(Mutex::new(Session {
            upstream_url,
            probe,
            route,
            fallback_reason: None,
            remux: None,
            vod: Some(Arc::new(vod)),
            captions: Vec::new(),
            hold_sec: 0.0,
            listed: None,
            live_starts: Default::default(),
            resources: crate::resources::ResourceTable::new(),
        }));
        self.sessions.lock().await.insert(token, session);
        Some(info)
    }

    /// Drop the session keyed by `token`; the contained [`RemuxSession`]'s
    /// `Drop` reaps ffmpeg and clears the temp dir.
    pub async fn release(&self, token: &str) {
        let _ = self.sessions.lock().await.remove(token);
    }

    /// Drop every session (the webview that held their tokens is gone).
    pub async fn release_all(&self) {
        self.sessions.lock().await.clear();
    }

    /// Give a VOD HLS session its subtitle renditions; a cast link opened
    /// afterwards points at the master that names them. `false` for an
    /// unknown session, one that isn't VOD HLS, or a track id unfit for a URL.
    pub async fn set_captions(&self, token: &str, tracks: Vec<CaptionTrack>) -> bool {
        if !tracks.iter().all(|t| CaptionTrack::valid_id(&t.id)) {
            return false;
        }
        let Some(session) = self.get(token).await else {
            return false;
        };
        let mut session = session.lock().await;
        let live_tap = session
            .remux
            .as_ref()
            .is_some_and(|r| r.asr_dir().is_some());
        if session.vod.is_none() && !live_tap {
            return false;
        }
        session.captions = tracks;
        true
    }

    /// Hold a captioned live channel `hold_sec` behind its newest segment
    /// (see [`crate::captions::LivePlaylist::held_through`]).
    pub async fn set_hold(&self, token: &str, hold_sec: f64) -> bool {
        let Some(session) = self.get(token).await else {
            return false;
        };
        session.lock().await.hold_sec = hold_sec.max(0.0);
        true
    }

    /// Start a live channel's audio tap (once). Whether it runs.
    pub async fn start_audio_tap(&self, token: &str) -> bool {
        let Some(session) = self.get(token).await else {
            return false;
        };
        let mut session = session.lock().await;
        match session.remux.as_mut() {
            Some(remux) => remux.start_audio_tap().await,
            None => false,
        }
    }

    /// The folder a live channel's audio tap writes its chunks into.
    pub async fn asr_dir(&self, token: &str) -> Option<std::path::PathBuf> {
        let session = self.get(token).await?;
        let session = session.lock().await;
        session.remux.as_ref()?.asr_dir()
    }

    pub(crate) async fn get(&self, token: &str) -> Option<Arc<Mutex<Session>>> {
        self.sessions.lock().await.get(token).cloned()
    }
}

/// Who plays a session.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Receiver {
    /// This Mac (libmpv or WebKit).
    Local,
    /// An AirPlay receiver (Apple TV, or a TV with AirPlay built in).
    AirPlay,
}

/// HEVC that would reach an Apple player as MPEG-TS (passed through from
/// an HLS or TS upstream): not playable there until it's repackaged.
fn needs_hvc1_repackage(probe: &StreamProbe, route: PlaybackRoute) -> bool {
    probe.video_codec.as_deref().is_some_and(is_hevc)
        && matches!(route, PlaybackRoute::HlsPassthrough)
}

fn route_requires_remux(route: PlaybackRoute) -> bool {
    matches!(route, PlaybackRoute::RemuxHls | PlaybackRoute::TranscodeHls)
}

pub(crate) fn playback_kind_for_route(route: PlaybackRoute) -> PlaybackKind {
    match route {
        PlaybackRoute::FilePassthrough => PlaybackKind::File,
        PlaybackRoute::HlsPassthrough | PlaybackRoute::RemuxHls | PlaybackRoute::TranscodeHls => {
            PlaybackKind::Hls
        }
    }
}

fn fallback_route_for_url(url: &str) -> PlaybackRoute {
    if url_looks_like_hls_playlist(url) {
        PlaybackRoute::HlsPassthrough
    } else if url_looks_like_transport_stream(url) {
        PlaybackRoute::RemuxHls
    } else {
        PlaybackRoute::FilePassthrough
    }
}

fn fallback_route_for_probe(url: &str, probe: &StreamProbe) -> PlaybackRoute {
    if probe.is_playlist_hls || url_looks_like_hls_playlist(url) {
        PlaybackRoute::HlsPassthrough
    } else {
        PlaybackRoute::FilePassthrough
    }
}

fn fast_probe_from_url(url: &str) -> Option<StreamProbe> {
    let (route, format_name, is_playlist_hls, is_transport_stream) =
        if url_looks_like_hls_playlist(url) {
            // Do not fast-path HLS playlists. The manifest extension tells us
            // nothing about segment codecs; IPTV providers often hide AC-3,
            // E-AC-3, HEVC, or other browser-hostile tracks behind .m3u8.
            return None;
        } else if url_looks_like_transport_stream(url) {
            (
                PlaybackRoute::RemuxHls,
                Some("mpegts".to_string()),
                false,
                true,
            )
        } else if url_looks_like_browser_file(url) {
            (
                PlaybackRoute::FilePassthrough,
                Some("mov,mp4,m4a,3gp,3g2,mj2".to_string()),
                false,
                false,
            )
        } else {
            return None;
        };

    Some(StreamProbe {
        container: None,
        format_name,
        video_codec: None,
        audio_codec: None,
        duration_sec: None,
        width: None,
        height: None,
        is_playlist_hls,
        is_transport_stream,
        route,
    })
}

fn forced_probe_from_url(url: &str, route: PlaybackRoute) -> StreamProbe {
    let (format_name, is_playlist_hls, is_transport_stream) = if url_looks_like_hls_playlist(url) {
        (Some("hls".to_string()), true, false)
    } else if url_looks_like_transport_stream(url) {
        (Some("mpegts".to_string()), false, true)
    } else if url_looks_like_browser_file(url) {
        (Some("mov,mp4,m4a,3gp,3g2,mj2".to_string()), false, false)
    } else {
        (None, false, false)
    };

    StreamProbe {
        container: None,
        format_name,
        video_codec: None,
        audio_codec: None,
        duration_sec: None,
        width: None,
        height: None,
        is_playlist_hls,
        is_transport_stream,
        route,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hevc_passed_through_as_hls_is_repackaged_for_airplay() {
        let mut probe = forced_probe_from_url(
            "https://provider.test/live/1.m3u8",
            PlaybackRoute::HlsPassthrough,
        );
        probe.video_codec = Some("hevc".into());
        assert!(needs_hvc1_repackage(&probe, PlaybackRoute::HlsPassthrough));
        // Already repackaged (a .ts upstream), or not HEVC: left alone.
        assert!(!needs_hvc1_repackage(&probe, PlaybackRoute::RemuxHls));
        probe.video_codec = Some("h264".into());
        assert!(!needs_hvc1_repackage(&probe, PlaybackRoute::HlsPassthrough));
        probe.video_codec = None;
        assert!(!needs_hvc1_repackage(&probe, PlaybackRoute::HlsPassthrough));
    }

    #[test]
    fn fast_probe_does_not_trust_hls_extension() {
        assert!(fast_probe_from_url("https://provider.test/live/1.m3u8").is_none());
    }

    #[test]
    fn forced_probe_preserves_requested_route() {
        let probe = forced_probe_from_url(
            "https://provider.test/live/1.m3u8",
            PlaybackRoute::TranscodeHls,
        );
        assert_eq!(probe.route, PlaybackRoute::TranscodeHls);
        assert!(probe.is_playlist_hls);
    }
}
