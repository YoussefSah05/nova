//! HTTP routes.
//!
//! - `GET /health` - liveness.
//! - `GET /stream/{token}/master.m3u8` - manifest endpoint. Behaviour depends
//!   on the session route: passthrough-HLS rewrites the upstream
//!   manifest; remux serves the file ffmpeg is writing into the temp dir.
//! - `GET /stream/{token}/r/{id}` - a URI the session's manifests named.
//! - `GET /stream/{token}/file` - a direct-file session's upstream bytes
//!   (what the player uses when `resolve_stream` returns `PlaybackKind::File`).
//! - `GET /stream/{token}/local/{file}` - file inside the remux session's
//!   temp dir (segments).
//! - `GET /captions/{token}/{lang}.vtt` - source-language captions. 404 in
//!   Phase 5 until `crates/transcribe/` populates these in Phase 6.
//! - `GET /captions/{token}/{src}-to-{tgt}.vtt` - translated captions. 404
//!   in Phase 5 until `crates/translate/` populates these in Phase 7.

use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::{header, HeaderMap, HeaderName, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use std::sync::Arc;

use futures_util::StreamExt;
use tokio::fs::File;
use tokio::sync::Mutex;
use tokio_util::io::ReaderStream;

use crate::cast::CastLinks;
use crate::manifest::rewrite_manifest;
use crate::session::{Session, SessionRegistry};
use nova_media::PlaybackRoute;

#[derive(Clone)]
pub(crate) struct AppState {
    pub client: reqwest::Client,
    pub sessions: SessionRegistry,
    pub origin: String,
    /// Which tokens this listener answers to.
    pub scope: Scope,
    /// Tests only: an upstream on 127.0.0.1.
    pub allow_loopback_upstream: bool,
}

/// The local listener answers to playback tokens; a cast listener only to
/// the cast tokens handed to receivers, each mapped to a playback session.
#[derive(Clone)]
pub(crate) enum Scope {
    Local,
    Cast(CastLinks),
}

impl AppState {
    /// The session `token` names on this listener.
    pub(crate) async fn session(&self, token: &str) -> Option<Arc<Mutex<Session>>> {
        match &self.scope {
            Scope::Local => self.sessions.get(token).await,
            Scope::Cast(links) => {
                let session_token = links.session_token(token).await?;
                self.sessions.get(&session_token).await
            }
        }
    }

    /// For a cast link, fires when the link closes.
    async fn closed(&self, token: &str) -> Option<tokio_util::sync::CancellationToken> {
        match &self.scope {
            Scope::Local => None,
            Scope::Cast(links) => links.closed(token).await,
        }
    }
}

pub(crate) async fn health() -> &'static str {
    "ok"
}

/// A segment, key or sub-playlist one of the session's manifests named.
pub(crate) async fn stream_resource(
    State(state): State<AppState>,
    Path((token, id)): Path<(String, String)>,
    headers: HeaderMap,
) -> Response {
    let Some(session) = state.session(&token).await else {
        return (StatusCode::NOT_FOUND, "unknown session").into_response();
    };
    let Some(url) = session.lock().await.resources.get(&id) else {
        return (StatusCode::NOT_FOUND, "unknown resource").into_response();
    };
    forward(&state, &session, &token, &url, &headers, false).await
}

/// A direct-file session's upstream bytes.
pub(crate) async fn stream_file(
    State(state): State<AppState>,
    Path(token): Path<String>,
    headers: HeaderMap,
) -> Response {
    let Some(session) = state.session(&token).await else {
        return (StatusCode::NOT_FOUND, "unknown session").into_response();
    };
    let url = {
        let s = session.lock().await;
        if s.route != PlaybackRoute::FilePassthrough || s.remux.is_some() {
            return (StatusCode::BAD_REQUEST, "session is not a direct file").into_response();
        }
        s.upstream_url.clone()
    };
    forward(&state, &session, &token, &url, &headers, false).await
}

pub(crate) async fn stream_master(
    State(state): State<AppState>,
    Path(token): Path<String>,
    headers: HeaderMap,
) -> Response {
    let session_arc = match state.session(&token).await {
        Some(s) => s,
        None => return (StatusCode::NOT_FOUND, "unknown session").into_response(),
    };
    let mut session = session_arc.lock().await;
    let route = session.route;
    let fallback_reason = session.fallback_reason.clone();
    let is_transport_stream = session.probe.is_transport_stream;

    if let Some(remux) = &session.remux {
        let master = remux.dir().join("master.m3u8");
        let playlist = match tokio::fs::read_to_string(&master).await {
            Ok(text) => text,
            Err(e) => {
                tracing::warn!(error = %e, "remux playlist unreadable");
                return (StatusCode::NOT_FOUND, "playlist not ready").into_response();
            }
        };
        let mut headers = HeaderMap::new();
        headers.insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/vnd.apple.mpegurl"),
        );
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        add_cors(&mut headers);
        let playlist = remux_playlist(&playlist);
        if session.captions.is_empty() {
            return (headers, playlist).into_response();
        }
        // A captioned live channel: listed behind its newest segment while
        // held back, and never shrinking; its subtitle list follows it.
        let mut live = crate::captions::LivePlaylist::parse(&playlist);
        live.anchor(&mut session.live_starts);
        let Some(through) = live.held_through(session.hold_sec, session.listed) else {
            return (headers, playlist).into_response();
        };
        session.listed = Some(through);
        return (headers, live.render(through)).into_response();
    }

    match route {
        PlaybackRoute::HlsPassthrough => {
            let upstream = session.upstream_url.clone();
            drop(session);
            // The session's master is a playlist whatever the upstream calls
            // it (ffprobe said so: no `.m3u8`, `text/plain`).
            forward(&state, &session_arc, &token, &upstream, &headers, true).await
        }
        PlaybackRoute::FilePassthrough => {
            tracing::debug!(
                route = ?route,
                is_transport_stream,
                fallback_reason = fallback_reason.as_deref(),
                "master playlist requested for direct-file session"
            );
            // The player should have used /stream/{token}/file
            // (PlaybackKind::File). If we got here the frontend is confused;
            // serve a synthetic 400 rather than streaming an MP4 disguised
            // as a manifest.
            (
                StatusCode::BAD_REQUEST,
                "session is a direct file; use the file URL instead",
            )
                .into_response()
        }
        PlaybackRoute::RemuxHls | PlaybackRoute::TranscodeHls => {
            tracing::warn!(
                route = ?route,
                fallback_reason = fallback_reason.as_deref(),
                "remux route had no active remux session"
            );
            (StatusCode::INTERNAL_SERVER_ERROR, "remux session missing").into_response()
        }
    }
}

pub(crate) async fn stream_local(
    State(state): State<AppState>,
    Path((token, file)): Path<(String, String)>,
) -> Response {
    let session_arc = match state.session(&token).await {
        Some(s) => s,
        None => return (StatusCode::NOT_FOUND, "unknown session").into_response(),
    };
    let session = session_arc.lock().await;
    let Some(remux) = &session.remux else {
        return (StatusCode::NOT_FOUND, "no local files for this session").into_response();
    };
    // Defensive: refuse any path that escapes the temp dir.
    if file.contains('/') || file.contains('\\') || file.contains("..") {
        return (StatusCode::BAD_REQUEST, "bad filename").into_response();
    }
    let path = remux.dir().join(&file);
    let mime = if file.ends_with(".m3u8") {
        "application/vnd.apple.mpegurl"
    } else if file.ends_with(".m4s") || file.ends_with(".mp4") {
        "video/iso.segment"
    } else {
        "application/octet-stream"
    };
    serve_local_file(&path, mime).await
}

/// ffmpeg prefixes the remux's segment URIs with `-hls_base_url` (`local/`)
/// but not its fMP4 init segment, which then points at a path the proxy
/// doesn't serve. A player that fetches the init first (an AirPlay
/// receiver) never starts. Point it under `local/` like the segments.
pub(crate) fn remux_playlist(playlist: &str) -> String {
    playlist
        .lines()
        .map(|line| match line.strip_prefix("#EXT-X-MAP:URI=\"") {
            Some(rest) if !rest.starts_with("local/") && !rest.contains("://") => {
                format!("#EXT-X-MAP:URI=\"local/{rest}")
            }
            _ => line.to_string(),
        })
        .collect::<Vec<_>>()
        .join("\n")
        + "\n"
}

#[cfg(test)]
mod remux_playlist_tests {
    use super::remux_playlist;

    #[test]
    fn the_init_segment_is_served_from_where_the_segments_are() {
        let ffmpeg = "#EXTM3U\n#EXT-X-MAP:URI=\"init.mp4\"\n#EXTINF:0.96,\nlocal/seg_00000.m4s\n";
        let out = remux_playlist(ffmpeg);
        assert!(out.contains("#EXT-X-MAP:URI=\"local/init.mp4\"\n"), "{out}");
        assert!(out.contains("\nlocal/seg_00000.m4s\n"));
        // Already prefixed: unchanged.
        assert_eq!(remux_playlist(&out), out);
    }
}

/// The session's VOD HLS playlist: the whole title in fixed segments.
pub(crate) async fn stream_vod_playlist(
    State(state): State<AppState>,
    Path(token): Path<String>,
) -> Response {
    let Some(vod) = vod_of(&state, &token).await else {
        return (StatusCode::NOT_FOUND, "no VOD HLS for this session").into_response();
    };
    let mut headers = HeaderMap::new();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/vnd.apple.mpegurl"),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    add_cors(&mut headers);
    (headers, vod.playlist(|n| format!("vod/{n}.ts"))).into_response()
}

/// One VOD HLS segment, made if needed (see `nova_media::vod_hls`).
pub(crate) async fn stream_vod_segment(
    State(state): State<AppState>,
    Path((token, segment)): Path<(String, String)>,
) -> Response {
    let Some(n) = segment
        .strip_suffix(".ts")
        .and_then(|n| n.parse::<u32>().ok())
    else {
        return (StatusCode::BAD_REQUEST, "bad segment").into_response();
    };
    let Some(vod) = vod_of(&state, &token).await else {
        return (StatusCode::NOT_FOUND, "no VOD HLS for this session").into_response();
    };
    let started = std::time::Instant::now();
    match vod.segment(n).await {
        Ok(path) => {
            tracing::debug!(
                segment = n,
                ms = started.elapsed().as_millis() as u64,
                "vod-hls segment ready"
            );
            serve_local_file(&path, "video/mp2t").await
        }
        Err(nova_media::VodHlsError::OutOfRange(_)) => {
            (StatusCode::NOT_FOUND, "segment out of range").into_response()
        }
        Err(e) => {
            tracing::warn!(segment = n, error = %e, "vod-hls segment failed");
            (StatusCode::BAD_GATEWAY, "segment unavailable").into_response()
        }
    }
}

/// The master playlist naming the session's subtitle renditions and its
/// VOD HLS video (see `captions`).
/// The master naming a session's subtitle renditions, then its video: the
/// VOD HLS of a film, or a live channel's remux playlist.
pub(crate) async fn stream_captioned_master(
    State(state): State<AppState>,
    Path(token): Path<String>,
) -> Response {
    let Some((media, tracks)) = captions_of(&state, &token).await else {
        return (
            StatusCode::NOT_FOUND,
            "no captioned stream for this session",
        )
            .into_response();
    };
    let body = match media {
        CaptionMedia::Vod(vod) => crate::captions::master(&tracks, "vod.m3u8", vod.bandwidth()),
        // The remux copies the provider's video: its rate isn't known, and
        // the one variant makes the figure informational.
        CaptionMedia::Live { .. } => {
            crate::captions::master(&tracks, "master.m3u8", LIVE_BANDWIDTH)
        }
    };
    playlist_response(body)
}

/// Informational bandwidth of a live channel's one variant.
const LIVE_BANDWIDTH: u32 = 8_000_000;

/// A subtitle rendition's playlist (`subs/<track>.m3u8`).
pub(crate) async fn stream_subtitle_playlist(
    State(state): State<AppState>,
    Path((token, file)): Path<(String, String)>,
) -> Response {
    let Some(id) = file.strip_suffix(".m3u8") else {
        return (StatusCode::NOT_FOUND, "no such subtitle playlist").into_response();
    };
    let Some((media, tracks)) = captions_of(&state, &token).await else {
        return (
            StatusCode::NOT_FOUND,
            "no captioned stream for this session",
        )
            .into_response();
    };
    if !tracks.iter().any(|t| t.id == id) {
        return (StatusCode::NOT_FOUND, "no such subtitle track").into_response();
    }
    playlist_response(match media {
        CaptionMedia::Vod(vod) => crate::captions::subtitle_playlist(vod.duration_sec(), id),
        // The segments the TV's video list shows, no more.
        CaptionMedia::Live { playlist, listed } => playlist.subtitles(listed.unwrap_or(0), id),
    })
}

/// One WebVTT segment of a subtitle rendition, once its span is transcribed
/// (or the wait is over).
pub(crate) async fn stream_subtitle_segment(
    State(state): State<AppState>,
    Path((token, track, segment)): Path<(String, String, String)>,
) -> Response {
    let Some(n) = segment
        .strip_suffix(".vtt")
        .and_then(|n| n.parse::<u32>().ok())
    else {
        return (StatusCode::BAD_REQUEST, "bad segment").into_response();
    };
    let Some((media, tracks)) = captions_of(&state, &token).await else {
        return (
            StatusCode::NOT_FOUND,
            "no captioned stream for this session",
        )
            .into_response();
    };
    let Some(track) = tracks.into_iter().find(|t| t.id == track) else {
        return (StatusCode::NOT_FOUND, "no such subtitle track").into_response();
    };
    let (span, wait, map) = match &media {
        CaptionMedia::Vod(vod) => (
            crate::captions::segment_span(vod.duration_sec(), n),
            crate::captions::SEGMENT_WAIT,
            crate::captions::TIMESTAMP_MAP,
        ),
        CaptionMedia::Live { playlist, .. } => (
            playlist.span(n),
            crate::captions::LIVE_SEGMENT_WAIT,
            crate::captions::LIVE_TIMESTAMP_MAP,
        ),
    };
    let Some(span) = span else {
        return (StatusCode::NOT_FOUND, "segment out of range").into_response();
    };
    let started = std::time::Instant::now();
    let window = crate::captions::segment_cues(track.source.as_ref(), span, wait).await;
    tracing::debug!(
        track = %track.id,
        segment = n,
        cues = window.cues.len(),
        ready = window.ready,
        ms = started.elapsed().as_millis() as u64,
        "subtitle segment served"
    );
    let mut headers = HeaderMap::new();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("text/vtt"));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    add_cors(&mut headers);
    (
        headers,
        crate::captions::vtt(&window.cues, window.style.as_ref(), map),
    )
        .into_response()
}

/// A dub track's playlist (the Mac's player only: the cast listener has no
/// dub routes).
pub(crate) async fn dub_playlist(
    State(state): State<AppState>,
    Path(token): Path<String>,
) -> Response {
    match state.sessions.dubs().get(&token).await {
        Some(dub) => playlist_response(crate::dub_audio::audio_playlist(dub.duration_sec)),
        None => (StatusCode::NOT_FOUND, "no such dub").into_response(),
    }
}

/// One segment of a dub track: the dub where it is made, else the original.
pub(crate) async fn dub_segment(
    State(state): State<AppState>,
    Path((token, segment)): Path<(String, String)>,
) -> Response {
    let Some(n) = segment
        .strip_suffix(".ts")
        .and_then(|n| n.parse::<u32>().ok())
    else {
        return (StatusCode::BAD_REQUEST, "bad segment").into_response();
    };
    let Some(dub) = state.sessions.dubs().get(&token).await else {
        return (StatusCode::NOT_FOUND, "no such dub").into_response();
    };
    let Some((from, to)) = crate::dub_audio::segment_span(dub.duration_sec, n) else {
        return (StatusCode::NOT_FOUND, "segment out of range").into_response();
    };
    let started = std::time::Instant::now();
    let Some(bytes) = dub.source.segment(from, to).await else {
        return (StatusCode::SERVICE_UNAVAILABLE, "segment not available").into_response();
    };
    tracing::debug!(
        segment = n,
        bytes = bytes.len(),
        ms = started.elapsed().as_millis() as u64,
        "dub segment served"
    );
    let mut headers = HeaderMap::new();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("video/mp2t"));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    add_cors(&mut headers);
    (headers, bytes).into_response()
}

fn playlist_response(body: String) -> Response {
    let mut headers = HeaderMap::new();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/vnd.apple.mpegurl"),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    add_cors(&mut headers);
    (headers, body).into_response()
}

/// What a captioned session's subtitles follow.
enum CaptionMedia {
    Vod(Arc<nova_media::VodHls>),
    /// The live remux playlist (on the stream's timeline), and the last of
    /// its segments listed to the receiver.
    Live {
        playlist: crate::captions::LivePlaylist,
        listed: Option<u32>,
    },
}

/// The session's captioned stream and subtitle renditions, without holding
/// its lock across a wait.
async fn captions_of(
    state: &AppState,
    token: &str,
) -> Option<(CaptionMedia, Vec<crate::captions::CaptionTrack>)> {
    let session = state.session(token).await?;
    let session = session.lock().await;
    if session.captions.is_empty() {
        return None;
    }
    let tracks = session.captions.clone();
    if let Some(vod) = &session.vod {
        return Some((CaptionMedia::Vod(Arc::clone(vod)), tracks));
    }
    let path = session.remux.as_ref()?.dir().join("master.m3u8");
    let mut session = session;
    // A local file: read under the lock, so the times anchor as the master's.
    let text = tokio::fs::read_to_string(path).await.ok()?;
    let mut playlist = crate::captions::LivePlaylist::parse(&remux_playlist(&text));
    playlist.anchor(&mut session.live_starts);
    let listed = session.listed;
    Some((CaptionMedia::Live { playlist, listed }, tracks))
}

/// The session's VOD HLS, without holding its lock past the lookup.
async fn vod_of(state: &AppState, token: &str) -> Option<Arc<nova_media::VodHls>> {
    let session = state.session(token).await?;
    let session = session.lock().await;
    session.vod.clone()
}

/// 404 for every caption URL in Phase 5. Phase 6 will swap this for a
/// handler that returns the VTT file generated by `crates/transcribe/`;
/// Phase 7 will overload it for the translated variant.
pub(crate) async fn captions_stub() -> Response {
    (StatusCode::NOT_FOUND, "captions arrive in Phase 6").into_response()
}

// -- Helpers -----------------------------------------------------------------

/// Manifests are small; anything bigger isn't one worth rewriting.
const MAX_MANIFEST_BYTES: usize = 16 * 1024 * 1024;

/// Fetch `url` for the session `token`. A manifest (`manifest`, or one
/// recognised by URL, type or its `#EXTM3U` start) comes back with its URIs
/// registered in the session and rewritten to `/stream/{token}/r/{id}`;
/// anything else streams through (Range forwarded, for seeking).
async fn forward(
    state: &AppState,
    session: &Arc<Mutex<Session>>,
    token: &str,
    url: &str,
    in_headers: &HeaderMap,
    manifest: bool,
) -> Response {
    if !state.allow_loopback_upstream && !is_safe_upstream(url) {
        return (StatusCode::BAD_REQUEST, "invalid upstream URL").into_response();
    }
    let mut req = state.client.get(url);
    if let Some(range) = in_headers.get(header::RANGE) {
        req = req.header(header::RANGE, range);
    }
    let mut upstream = match req.send().await {
        Ok(r) => r,
        Err(e) => {
            tracing::warn!(error = %e.without_url(), "upstream fetch failed");
            return (StatusCode::BAD_GATEWAY, "upstream fetch failed").into_response();
        }
    };

    let status = upstream.status();
    // Relative URIs resolve against where the playlist actually came from
    // (providers redirect `.m3u8` requests to tokenised hosts).
    let base = upstream.url().to_string();
    let content_type = upstream.headers().get(header::CONTENT_TYPE).cloned();
    let first = match upstream.chunk().await {
        Ok(chunk) => chunk,
        Err(e) => {
            tracing::warn!(error = %e.without_url(), "upstream body read failed");
            return (StatusCode::BAD_GATEWAY, "upstream body read failed").into_response();
        }
    };
    let is_manifest = manifest
        || is_hls_manifest_response(url, content_type.as_ref())
        || first.as_deref().is_some_and(starts_like_playlist);
    if is_manifest {
        let mut bytes = first.map(|b| b.to_vec()).unwrap_or_default();
        loop {
            match upstream.chunk().await {
                Ok(Some(chunk)) => {
                    bytes.extend_from_slice(&chunk);
                    if bytes.len() > MAX_MANIFEST_BYTES {
                        return (StatusCode::BAD_GATEWAY, "manifest too large").into_response();
                    }
                }
                Ok(None) => break,
                Err(e) => {
                    tracing::warn!(error = %e.without_url(), "manifest body read failed");
                    return (StatusCode::BAD_GATEWAY, "manifest body read failed").into_response();
                }
            }
        }
        let body = String::from_utf8_lossy(&bytes);
        let rewritten = {
            let mut s = session.lock().await;
            let origin = &state.origin;
            rewrite_manifest(&body, &base, |absolute| {
                format!(
                    "{origin}/stream/{token}/r/{}",
                    s.resources.register(absolute)
                )
            })
        };
        let mut response = Response::new(Body::from(rewritten));
        *response.status_mut() = status;
        response.headers_mut().insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/vnd.apple.mpegurl"),
        );
        response
            .headers_mut()
            .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        add_cors(response.headers_mut());
        return response;
    }

    // Providers often answer a request they won't serve (a connection
    // limit, an expired account) with 200 and a text page; a player shows
    // nothing and says nothing. Say so in the log.
    if let Some(chunk) = first.as_deref() {
        if looks_like_text(chunk) {
            tracing::warn!(
                status = status.as_u16(),
                content_type = ?content_type,
                start = %String::from_utf8_lossy(&chunk[..chunk.len().min(80)]).replace(['\r', '\n'], " "),
                "upstream sent text where media was expected"
            );
        }
    }

    let mut forwarded = HeaderMap::new();
    for name in &[
        header::CONTENT_TYPE,
        header::CONTENT_LENGTH,
        header::CONTENT_RANGE,
        header::CACHE_CONTROL,
        HeaderName::from_static("accept-ranges"),
    ] {
        if let Some(v) = upstream.headers().get(name) {
            forwarded.insert(name.clone(), v.clone());
        }
    }
    add_cors(&mut forwarded);

    // The peeked chunk, then the rest.
    let head = futures_util::stream::iter(first.map(Ok::<_, reqwest::Error>));
    let bytes = head.chain(upstream.bytes_stream());
    // A cast response ends when its link closes, and the upstream with it.
    let body = match state.closed(token).await {
        Some(closed) => Body::from_stream(bytes.take_until(closed.cancelled_owned())),
        None => Body::from_stream(bytes),
    };
    let mut response = Response::new(body);
    *response.status_mut() = status;
    *response.headers_mut() = forwarded;
    response
}

/// Whether a body that should be media starts like text (HTML, JSON or a
/// plain message): media starts with binary (MPEG-TS sync 0x47, an MP4 box
/// size, ADTS/ID3 headers).
fn looks_like_text(chunk: &[u8]) -> bool {
    let head = chunk
        .iter()
        .skip_while(|b| b.is_ascii_whitespace())
        .take(64);
    let head: Vec<u8> = head.copied().collect();
    if head.len() < 8 {
        return false;
    }
    if head.starts_with(b"ID3") || head[0] == 0x47 {
        return false;
    }
    head.iter()
        .all(|b| b.is_ascii_graphic() || b.is_ascii_whitespace())
}

async fn serve_local_file(path: &std::path::Path, mime: &str) -> Response {
    let file = match File::open(path).await {
        Ok(f) => f,
        Err(e) => {
            tracing::warn!(error = %e, path = ?path, "local file open failed");
            return (StatusCode::NOT_FOUND, "file not found").into_response();
        }
    };
    let meta = match file.metadata().await {
        Ok(m) => m,
        Err(_) => return (StatusCode::INTERNAL_SERVER_ERROR, "stat failed").into_response(),
    };
    let stream = ReaderStream::new(file);
    let body = Body::from_stream(stream);
    let mut headers = HeaderMap::new();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(mime).unwrap_or(HeaderValue::from_static("application/octet-stream")),
    );
    headers.insert(
        header::CONTENT_LENGTH,
        HeaderValue::from_str(&meta.len().to_string()).unwrap(),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    add_cors(&mut headers);
    let mut response = Response::new(body);
    *response.status_mut() = StatusCode::OK;
    *response.headers_mut() = headers;
    response
}

fn add_cors(headers: &mut HeaderMap) {
    headers.insert(
        HeaderName::from_static("access-control-allow-origin"),
        HeaderValue::from_static("*"),
    );
}

/// A playlist's body: `#EXTM3U` after an optional BOM and whitespace.
fn starts_like_playlist(bytes: &[u8]) -> bool {
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    let start = bytes
        .iter()
        .position(|b| !b.is_ascii_whitespace())
        .unwrap_or(bytes.len());
    bytes[start..].starts_with(b"#EXTM3U")
}

/// An address the proxy must never fetch from: this machine.
pub(crate) fn is_local_ip(ip: std::net::IpAddr) -> bool {
    if ip.is_loopback() || ip.is_unspecified() {
        return true;
    }
    match ip {
        std::net::IpAddr::V6(ip) => ip
            .to_ipv4_mapped()
            .is_some_and(|v4| v4.is_loopback() || v4.is_unspecified()),
        std::net::IpAddr::V4(_) => false,
    }
}

pub(crate) fn is_safe_upstream(url: &str) -> bool {
    let parsed = match reqwest::Url::parse(url) {
        Ok(u) => u,
        Err(_) => return false,
    };
    if !matches!(parsed.scheme(), "http" | "https") {
        return false;
    }
    let Some(host) = parsed.host_str() else {
        return false;
    };
    let lower = host.trim_end_matches('.').to_ascii_lowercase();
    if lower == "localhost" || lower.ends_with(".localhost") {
        return false;
    }
    let literal = lower.trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip) = literal.parse::<std::net::IpAddr>() {
        return !is_local_ip(ip);
    }
    true
}

pub(crate) fn is_hls_manifest_response(url: &str, content_type: Option<&HeaderValue>) -> bool {
    let lower_url = url.to_ascii_lowercase();
    if lower_url.contains(".m3u8") {
        return true;
    }

    content_type
        .and_then(|v| v.to_str().ok())
        .map(|v| {
            let lower = v.to_ascii_lowercase();
            lower.contains("mpegurl") || lower.contains("application/vnd.apple.mpegurl")
        })
        .unwrap_or(false)
}

#[cfg(test)]
mod text_tests {
    use super::looks_like_text;

    #[test]
    fn text_pages_are_told_apart_from_media() {
        assert!(looks_like_text(
            b"<html><body>Max connections reached</body></html>"
        ));
        assert!(looks_like_text(b"{\"error\":\"account expired\"}"));
        assert!(looks_like_text(b"  Access denied: too many connections"));
        // MPEG-TS, ID3-tagged AAC and an MP4 box are media.
        let mut ts = vec![0x47u8, 0x40, 0x00, 0x10];
        ts.extend_from_slice(&[0xFFu8; 60]);
        assert!(!looks_like_text(&ts));
        assert!(!looks_like_text(b"ID3\x04\x00\x00\x00\x00\x00\x3f"));
        assert!(!looks_like_text(
            b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00"
        ));
        // Too short to tell.
        assert!(!looks_like_text(b"ok"));
    }
}
