//! Local HLS reverse proxy built on Axum.
//!
//! Surface (every route is scoped to a session token; no upstream URL is ever
//! in a locator, and nothing a session's manifests didn't name is fetched):
//! - `/stream/{token}/master.m3u8`: the session's manifest, its URIs rewritten
//!   to `/stream/{token}/r/{id}`; or the remux's local manifest.
//! - `/stream/{token}/r/{id}`: a segment, key or sub-playlist the session's
//!   manifests named (sub-playlists rewritten the same way).
//! - `/stream/{token}/file`: a direct-file session's bytes (Range forwarded).
//! - `/stream/{token}/local/{file}`: files ffmpeg writes for a remux.
//!   Sessions are created via [`SessionRegistry::register`].
//! - Cast links ([`ProxyHandle::open_cast`]): a second listener on the LAN
//!   address serves the same `/stream/...` routes to a receiver under its
//!   own token, open only while a link is (see `cast.rs`).
//! - `/captions/{token}/...` stub routes that 404 today and will be populated
//!   by Phase 6 (source captions) and Phase 7 (translated captions) without
//!   touching the player.
//!
//! Why a proxy at all in Phase 5: subsequent phases need a stable point to
//! rewrite manifests + serve generated VTTs from. Standing the proxy up now
//! means the player URL contract doesn't change later.
//!
//! See `docs/reference/hls-proxy.md` for the manifest rewriting rules.

mod captions;
mod cast;
mod dub_audio;
mod manifest;
mod resources;
mod routes;
mod session;

use std::time::Duration;

use axum::routing::get;
use axum::Router;
use thiserror::Error;
use tokio::net::TcpListener;
use tokio::sync::oneshot;

pub use captions::{
    CaptionFuture, CaptionSource, CaptionTrack, CaptionWindow, Cue, CueStyle, LivePlaylist,
    LiveStarts,
};
pub use cast::{CastError, CastLink};
pub use dub_audio::{
    playlist_path as dub_playlist_path, DubAudio, DubAudioSource, DubRegistry, DubSegmentFuture,
};
pub use manifest::{inject_subtitles, rewrite_manifest, SubtitleTrack};
pub use nova_media::PlaybackRoute;
pub use session::{PlaybackKind, SessionError, SessionInfo, SessionRegistry};

// -- Error ---------------------------------------------------------------------

#[derive(Debug, Error)]
pub enum ProxyError {
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("HTTP client error: {0}")]
    Client(#[from] reqwest::Error),
}

// -- Handle --------------------------------------------------------------------

/// Handle returned by [`start`]. Holding it keeps the proxy alive; dropping
/// it signals graceful shutdown.
pub struct ProxyHandle {
    pub port: u16,
    sessions: SessionRegistry,
    cast: cast::CastServer,
    shutdown: Option<oneshot::Sender<()>>,
}

impl ProxyHandle {
    /// Origin string the proxy uses in rewritten URLs.
    pub fn origin(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    /// Access the registry so callers can create / release sessions. This is
    /// what the Tauri `resolve_stream` command holds onto.
    pub fn sessions(&self) -> &SessionRegistry {
        &self.sessions
    }

    /// Hand the session `session_token` to a receiver at `receiver`: a
    /// fresh cast token and a URL on the LAN address that reaches it. Opens
    /// the cast listener if none is open.
    pub async fn open_cast(
        &self,
        session_token: &str,
        receiver: std::net::IpAddr,
    ) -> Result<CastLink, CastError> {
        self.cast.open(session_token, receiver).await
    }

    /// Hand the session `session_token` to a receiver Nova can't name
    /// (AirPlay): the link belongs to the first device on the home network
    /// that opens it.
    pub async fn open_cast_first_peer(&self, session_token: &str) -> Result<CastLink, CastError> {
        self.cast.open_for_first_peer(session_token).await
    }

    /// Drop a cast link; the last one closes the cast listener.
    pub async fn close_cast(&self, cast_token: &str) {
        self.cast.close(cast_token).await;
    }

    /// Drop every cast link of a session, ending what they still stream.
    /// Call it when the session is released.
    pub async fn close_casts_of(&self, session_token: &str) {
        self.cast.close_session(session_token).await;
    }

    /// Drop every cast link and close the cast listener.
    pub async fn close_all_casts(&self) {
        self.cast.close_all().await;
    }

    /// Send the shutdown signal explicitly. The proxy will stop accepting
    /// new connections and drain in-flight requests.
    pub fn shutdown(mut self) {
        if let Some(tx) = self.shutdown.take() {
            let _ = tx.send(());
        }
    }
}

impl Drop for ProxyHandle {
    fn drop(&mut self) {
        if let Some(tx) = self.shutdown.take() {
            let _ = tx.send(());
        }
    }
}

// -- DNS -----------------------------------------------------------------------

/// Resolves upstream hosts, dropping addresses on this machine.
struct NoLocalResolver;

impl reqwest::dns::Resolve for NoLocalResolver {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        let host = name.as_str().to_string();
        Box::pin(async move {
            let addrs: Vec<std::net::SocketAddr> = tokio::net::lookup_host((host.as_str(), 0))
                .await?
                .filter(|addr| !routes::is_local_ip(addr.ip()))
                .collect();
            if addrs.is_empty() {
                return Err("upstream host resolves only to this machine".into());
            }
            Ok(Box::new(addrs.into_iter()) as reqwest::dns::Addrs)
        })
    }
}

// -- Server boot ---------------------------------------------------------------

/// Boot the proxy on `127.0.0.1:0` (OS picks a free port). Returns once
/// the listener is bound - the actual serve loop runs in a spawned task.
pub async fn start() -> Result<ProxyHandle, ProxyError> {
    start_with(false).await
}

/// `allow_loopback_upstream` lets tests serve an upstream on 127.0.0.1; the
/// app never allows it (a manifest must not reach local services).
async fn start_with(allow_loopback_upstream: bool) -> Result<ProxyHandle, ProxyError> {
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let port = listener.local_addr()?.port();

    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::custom(move |attempt| {
            if attempt.previous().len() >= 10 {
                attempt.error("too many upstream redirects")
            } else if !allow_loopback_upstream && !routes::is_safe_upstream(attempt.url().as_str())
            {
                attempt.error("blocked local upstream redirect")
            } else {
                attempt.follow()
            }
        }))
        .user_agent("Mozilla/5.0 (compatible; nova-iptv/1.0)");
    // Names are checked where they resolve: a manifest naming a host that
    // points at 127.0.0.1 (`*.nip.io`, `localtest.me`) can't reach local
    // services either.
    let client = if allow_loopback_upstream {
        client
    } else {
        client.dns_resolver(std::sync::Arc::new(NoLocalResolver))
    }
    .build()?;

    let sessions = SessionRegistry::new();
    let state = routes::AppState {
        client,
        sessions: sessions.clone(),
        origin: format!("http://127.0.0.1:{port}"),
        scope: routes::Scope::Local,
        allow_loopback_upstream,
    };
    let cast = cast::CastServer::new(state.clone());

    let app = Router::new()
        .route("/health", get(routes::health))
        .route("/stream/{token}/master.m3u8", get(routes::stream_master))
        .route("/stream/{token}/r/{id}", get(routes::stream_resource))
        .route("/stream/{token}/file", get(routes::stream_file))
        .route("/stream/{token}/local/{file}", get(routes::stream_local))
        .route("/stream/{token}/vod.m3u8", get(routes::stream_vod_playlist))
        .route(
            "/stream/{token}/vod/{segment}",
            get(routes::stream_vod_segment),
        )
        .route(
            "/stream/{token}/captioned.m3u8",
            get(routes::stream_captioned_master),
        )
        .route(
            "/stream/{token}/subs/{file}",
            get(routes::stream_subtitle_playlist),
        )
        .route(
            "/stream/{token}/subs/{track}/{segment}",
            get(routes::stream_subtitle_segment),
        )
        // Both "source-only" and "translated" caption URLs share the same
        // {spec} segment. Spec is `<lang>.vtt` for source captions and
        // `<src>-to-<tgt>.vtt` for translated; the handler parses the form.
        // Axum forbids two `{}` captures in one segment, so the split lives
        // inside the handler.
        .route("/captions/{token}/{spec}", get(routes::captions_stub))
        .route("/dub/{token}/audio.m3u8", get(routes::dub_playlist))
        .route("/dub/{token}/{segment}", get(routes::dub_segment))
        .with_state(state);

    let (tx, rx) = oneshot::channel::<()>();
    tokio::spawn(async move {
        let serve = axum::serve(listener, app).with_graceful_shutdown(async move {
            let _ = rx.await;
        });
        if let Err(e) = serve.await {
            tracing::error!(error = %e, "hls-proxy serve loop terminated");
        }
    });

    tracing::info!(port, "hls-proxy listening on 127.0.0.1");

    Ok(ProxyHandle {
        port,
        sessions,
        cast,
        shutdown: Some(tx),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    use crate::routes::{is_hls_manifest_response, is_safe_upstream};

    #[test]
    fn rejects_non_http_scheme() {
        assert!(!is_safe_upstream("file:///etc/passwd"));
        assert!(!is_safe_upstream("ftp://example.com/x"));
    }

    #[test]
    fn rejects_loopback() {
        assert!(!is_safe_upstream("http://127.0.0.1/stream/t/file"));
        assert!(!is_safe_upstream("http://localhost:8080/x"));
        for url in [
            "http://[::1]/x",
            "http://127.2.3.4/x",
            "http://localhost./x",
            "http://a.localhost/x",
            "http://0.0.0.0/x",
            "http://[::ffff:127.0.0.1]/x",
        ] {
            assert!(!is_safe_upstream(url));
        }
    }

    #[test]
    fn accepts_normal_urls() {
        assert!(is_safe_upstream("http://example.com/stream.m3u8"));
        assert!(is_safe_upstream(
            "https://provider.com:2082/live/u/p/1.m3u8"
        ));
    }

    #[test]
    fn detects_hls_manifest_proxy_responses() {
        assert!(is_hls_manifest_response(
            "https://provider.com/path/master.m3u8?token=abc",
            None,
        ));
        assert!(is_hls_manifest_response(
            "https://provider.com/path/master",
            Some(&HeaderValue::from_static("application/vnd.apple.mpegurl")),
        ));
        assert!(!is_hls_manifest_response(
            "https://provider.com/path/segment.ts",
            Some(&HeaderValue::from_static("video/mp2t")),
        ));
    }

    #[tokio::test]
    async fn health_endpoint_responds() {
        let handle = start().await.unwrap();
        let url = format!("http://127.0.0.1:{}/health", handle.port);
        let body = reqwest::get(&url).await.unwrap().text().await.unwrap();
        assert_eq!(body, "ok");
        handle.shutdown();
    }

    #[tokio::test]
    async fn captions_stub_returns_404() {
        let handle = start().await.unwrap();
        for path in &[
            format!("http://127.0.0.1:{}/captions/abc/en.vtt", handle.port),
            format!("http://127.0.0.1:{}/captions/abc/en-to-fr.vtt", handle.port),
        ] {
            let res = reqwest::get(path).await.unwrap();
            assert_eq!(res.status(), 404);
        }
        handle.shutdown();
    }

    /// A fake provider on 127.0.0.1 whose paths carry "credentials".
    async fn upstream() -> String {
        use axum::http::{header, StatusCode};
        use axum::response::IntoResponse;
        let app = Router::new()
            .route(
                "/live/alice/s3cret/master.m3u8",
                get(|| async {
                    "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nchunks.m3u8\n".into_response()
                }),
            )
            .route(
                "/live/alice/s3cret/chunks.m3u8",
                get(|| async {
                    "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin\"\n#EXTINF:6,\nseg1.ts\n"
                        .into_response()
                }),
            )
            .route("/live/alice/s3cret/seg1.ts", get(|| async { "SEGMENT" }))
            // What ffprobe calls HLS without saying so: no `.m3u8`, served
            // as `text/plain`, reached through a redirect to another path.
            .route(
                "/go/abc",
                get(|| async {
                    (
                        StatusCode::FOUND,
                        [(header::LOCATION, "/play/alice/s3cret/stream")],
                    )
                        .into_response()
                }),
            )
            .route(
                "/play/alice/s3cret/stream",
                get(|| async {
                    "\u{feff}#EXTM3U\n#EXT-X-MAP:URI=\"init.mp4\"\n#EXTINF:6,\npart1\n"
                        .into_response()
                }),
            )
            .route("/play/alice/s3cret/init.mp4", get(|| async { "INIT" }))
            .route("/play/alice/s3cret/part1", get(|| async { "PART" }))
            .route("/live/alice/s3cret/key.bin", get(|| async { "KEY" }))
            // A response that never ends, as a live stream or long film.
            .route(
                "/movie/alice/s3cret/endless.ts",
                get(|| async {
                    let ticks = futures_util::stream::unfold((), |()| async {
                        tokio::time::sleep(Duration::from_millis(10)).await;
                        Some((Ok::<_, std::io::Error>(bytes_chunk()), ()))
                    });
                    axum::body::Body::from_stream(ticks)
                }),
            )
            .route(
                "/movie/alice/s3cret/1.mp4",
                get(|headers: axum::http::HeaderMap| async move {
                    match headers.get(header::RANGE) {
                        Some(_) => (StatusCode::PARTIAL_CONTENT, "MP").into_response(),
                        None => "MP4BYTES".into_response(),
                    }
                }),
            );
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        format!("http://{addr}")
    }

    fn bytes_chunk() -> Vec<u8> {
        b"TSDATA".to_vec()
    }

    async fn text(url: &str) -> (u16, String) {
        let res = reqwest::get(url).await.unwrap();
        (res.status().as_u16(), res.text().await.unwrap())
    }

    /// The URIs a manifest points at (non-tag lines and `URI="…"`).
    fn uris(manifest: &str) -> Vec<String> {
        manifest
            .lines()
            .filter_map(|line| match line.find("URI=\"") {
                Some(at) => line[at + 5..].split('"').next().map(str::to_string),
                None if !line.starts_with('#') && !line.is_empty() => Some(line.to_string()),
                None => None,
            })
            .collect()
    }

    #[tokio::test]
    async fn a_session_only_exposes_opaque_urls_of_its_own_manifests() {
        let provider = upstream().await;
        let proxy = start_with(true).await.unwrap();
        let origin = proxy.origin();
        let live = proxy
            .sessions()
            .register(
                format!("{provider}/live/alice/s3cret/master.m3u8"),
                true,
                Some(PlaybackRoute::HlsPassthrough),
            )
            .await
            .unwrap();

        let (status, master) = text(&format!("{origin}/stream/{}/master.m3u8", live.token)).await;
        assert_eq!(status, 200);
        let variant = &uris(&master)[0];
        assert!(variant.starts_with(&format!("{origin}/stream/{}/r/", live.token)));
        let (_, chunks) = text(variant).await;
        let links = uris(&chunks);
        assert_eq!(links.len(), 2, "{chunks}");
        let mut bodies = Vec::new();
        for link in &links {
            bodies.push(text(link).await.1);
        }
        assert_eq!(bodies, ["KEY", "SEGMENT"]);
        for manifest in [&master, &chunks] {
            assert!(
                !manifest.contains("alice") && !manifest.contains("s3cret"),
                "{manifest}"
            );
            assert!(!manifest.contains(&provider), "{manifest}");
        }

        // No open relay: the old route is gone, an unknown id is refused,
        // and one session's ids mean nothing under another token.
        let relay = format!("{origin}/proxy?url={provider}/live/alice/s3cret/seg1.ts");
        assert_eq!(text(&relay).await.0, 404);
        assert_eq!(
            text(&format!(
                "{origin}/stream/{}/r/0000000000000000",
                live.token
            ))
            .await
            .0,
            404
        );
        let other = proxy
            .sessions()
            .register(
                format!("{provider}/live/alice/s3cret/master.m3u8"),
                true,
                Some(PlaybackRoute::HlsPassthrough),
            )
            .await
            .unwrap();
        let foreign = links[1].replace(&live.token, &other.token);
        assert_eq!(text(&foreign).await.0, 404);

        // A direct file plays from its session, with Range forwarded.
        let file = proxy
            .sessions()
            .register(
                format!("{provider}/movie/alice/s3cret/1.mp4"),
                false,
                Some(PlaybackRoute::FilePassthrough),
            )
            .await
            .unwrap();
        let file_url = format!("{origin}/stream/{}/file", file.token);
        assert_eq!(text(&file_url).await, (200, "MP4BYTES".to_string()));
        let ranged = reqwest::Client::new()
            .get(&file_url)
            .header("Range", "bytes=0-1")
            .send()
            .await
            .unwrap();
        assert_eq!(ranged.status().as_u16(), 206);
        assert_eq!(
            text(&format!("{origin}/stream/{}/file", live.token))
                .await
                .0,
            400,
            "an HLS session has no file"
        );

        // Released sessions answer nothing.
        proxy.sessions().release(&live.token).await;
        assert_eq!(text(variant).await.0, 404);
        proxy.shutdown();
    }

    #[tokio::test]
    async fn a_playlist_is_rewritten_whatever_it_is_called_and_wherever_it_moved() {
        let provider = upstream().await;
        let proxy = start_with(true).await.unwrap();
        let session = proxy
            .sessions()
            .register(
                format!("{provider}/go/abc"),
                true,
                Some(PlaybackRoute::HlsPassthrough),
            )
            .await
            .unwrap();
        let origin = proxy.origin();
        let (status, master) =
            text(&format!("{origin}/stream/{}/master.m3u8", session.token)).await;
        assert_eq!(status, 200);
        assert!(
            !master.contains("alice") && !master.contains("s3cret"),
            "{master}"
        );
        let links = uris(&master);
        assert_eq!(links.len(), 2, "{master}");
        let mut bodies = Vec::new();
        for link in &links {
            bodies.push(text(link).await);
        }
        assert_eq!(
            bodies,
            [(200, "INIT".to_string()), (200, "PART".to_string())],
            "relative URIs resolve against the redirected playlist"
        );
        proxy.shutdown();
    }

    #[tokio::test]
    async fn hosts_that_resolve_to_this_machine_are_refused() {
        use reqwest::dns::Resolve;
        let refused = NoLocalResolver.resolve("localhost".parse().unwrap()).await;
        assert!(refused.is_err());
    }

    #[tokio::test]
    async fn the_app_proxy_never_fetches_local_services() {
        let provider = upstream().await;
        let proxy = start().await.unwrap();
        let live = proxy
            .sessions()
            .register(
                format!("{provider}/live/alice/s3cret/master.m3u8"),
                true,
                Some(PlaybackRoute::HlsPassthrough),
            )
            .await
            .unwrap();
        let url = format!("{}/stream/{}/master.m3u8", proxy.origin(), live.token);
        assert_eq!(text(&url).await.0, 400, "a 127.0.0.1 upstream is refused");
        proxy.shutdown();
    }

    // -- Cast links ------------------------------------------------------------

    const LOOPBACK: std::net::IpAddr = std::net::IpAddr::V4(std::net::Ipv4Addr::LOCALHOST);

    async fn live_session(proxy: &ProxyHandle, provider: &str) -> SessionInfo {
        proxy
            .sessions()
            .register(
                format!("{provider}/live/alice/s3cret/master.m3u8"),
                true,
                Some(PlaybackRoute::HlsPassthrough),
            )
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn a_cast_link_serves_its_session_under_its_own_origin_and_token() {
        let provider = upstream().await;
        let proxy = start_with(true).await.unwrap();
        let live = live_session(&proxy, &provider).await;
        // The receiver is this machine, so the route lookup picks loopback.
        let link = proxy.open_cast(&live.token, LOOPBACK).await.unwrap();
        let at = proxy.cast.address().await.unwrap();
        assert_ne!(at.port(), proxy.port);
        let cast_origin = format!("http://{at}");
        assert_eq!(
            link.url,
            format!("{cast_origin}/stream/{}/master.m3u8", link.token)
        );
        assert_ne!(link.token, live.token);

        let (status, master) = text(&link.url).await;
        assert_eq!(status, 200);
        let variant = &uris(&master)[0];
        assert!(
            variant.starts_with(&format!("{cast_origin}/stream/{}/r/", link.token)),
            "{variant}"
        );
        let (_, chunks) = text(variant).await;
        let mut bodies = Vec::new();
        for uri in uris(&chunks) {
            assert!(uri.starts_with(&cast_origin), "{uri}");
            bodies.push(text(&uri).await.1);
        }
        assert_eq!(bodies, ["KEY", "SEGMENT"]);
        for manifest in [&master, &chunks] {
            assert!(!manifest.contains("alice") && !manifest.contains("s3cret"));
        }
    }

    #[tokio::test]
    async fn cast_and_playback_tokens_only_work_on_their_own_listener() {
        let provider = upstream().await;
        let proxy = start_with(true).await.unwrap();
        let live = live_session(&proxy, &provider).await;
        let link = proxy
            .cast
            .open_on(&live.token, LOOPBACK, LOOPBACK)
            .await
            .unwrap();
        let cast_origin = format!("http://{}", proxy.cast.address().await.unwrap());

        let on_cast = format!("{cast_origin}/stream/{}/master.m3u8", live.token);
        assert_eq!(text(&on_cast).await.0, 404);
        let on_local = format!("{}/stream/{}/master.m3u8", proxy.origin(), link.token);
        assert_eq!(text(&on_local).await.0, 404);
        assert_eq!(text(&format!("{cast_origin}/health")).await.0, 404);
        assert_eq!(
            text(&format!("{cast_origin}/captions/x/en.vtt")).await.0,
            404
        );
    }

    #[tokio::test]
    async fn only_the_receiver_may_use_a_cast_link() {
        let provider = upstream().await;
        let proxy = start_with(true).await.unwrap();
        let live = live_session(&proxy, &provider).await;
        let tv: std::net::IpAddr = "192.0.2.10".parse().unwrap();
        let link = proxy.cast.open_on(&live.token, tv, LOOPBACK).await.unwrap();
        let (status, body) = text(&link.url).await;
        assert_eq!(status, 403);
        assert!(!body.contains("alice"));
    }

    #[tokio::test]
    async fn the_cast_listener_closes_with_its_last_link() {
        let provider = upstream().await;
        let proxy = start_with(true).await.unwrap();
        let live = live_session(&proxy, &provider).await;
        let first = proxy
            .cast
            .open_on(&live.token, LOOPBACK, LOOPBACK)
            .await
            .unwrap();
        let second = proxy
            .cast
            .open_on(&live.token, LOOPBACK, LOOPBACK)
            .await
            .unwrap();
        let at = proxy.cast.address().await.unwrap();

        proxy.close_cast(&first.token).await;
        assert_eq!(text(&first.url).await.0, 404);
        assert_eq!(text(&second.url).await.0, 200);

        proxy.close_cast(&second.token).await;
        assert!(proxy.cast.address().await.is_none());
        let mut closed = false;
        for _ in 0..50 {
            if tokio::net::TcpStream::connect(at).await.is_err() {
                closed = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(closed, "cast listener still accepting on {at}");
    }

    #[tokio::test]
    async fn a_cast_stays_on_one_interface_and_one_known_session() {
        let provider = upstream().await;
        let proxy = start_with(true).await.unwrap();
        let live = live_session(&proxy, &provider).await;
        proxy
            .cast
            .open_on(&live.token, LOOPBACK, LOOPBACK)
            .await
            .unwrap();
        let other: std::net::IpAddr = "::1".parse().unwrap();
        assert!(matches!(
            proxy.cast.open_on(&live.token, LOOPBACK, other).await,
            Err(CastError::InterfaceInUse)
        ));
        assert!(matches!(
            proxy.cast.open_on("nope", LOOPBACK, LOOPBACK).await,
            Err(CastError::UnknownSession)
        ));
        for bad in ["0.0.0.0", "255.255.255.255", "224.0.0.251", "fe80::1"] {
            assert!(matches!(
                proxy.open_cast(&live.token, bad.parse().unwrap()).await,
                Err(CastError::BadReceiver(_))
            ));
        }
    }

    #[tokio::test]
    async fn a_released_session_stops_answering_on_its_cast_links() {
        let provider = upstream().await;
        let proxy = start_with(true).await.unwrap();
        let live = live_session(&proxy, &provider).await;
        let link = proxy
            .cast
            .open_on(&live.token, LOOPBACK, LOOPBACK)
            .await
            .unwrap();
        assert_eq!(text(&link.url).await.0, 200);
        proxy.sessions().release(&live.token).await;
        assert_eq!(text(&link.url).await.0, 404);
    }

    #[tokio::test]
    async fn a_direct_file_is_cast_as_its_file_url() {
        let provider = upstream().await;
        let proxy = start_with(true).await.unwrap();
        let movie = proxy
            .sessions()
            .register(
                format!("{provider}/movie/alice/s3cret/1.mp4"),
                false,
                Some(PlaybackRoute::FilePassthrough),
            )
            .await
            .unwrap();
        let link = proxy
            .cast
            .open_on(&movie.token, LOOPBACK, LOOPBACK)
            .await
            .unwrap();
        assert!(link.url.ends_with(&format!("/stream/{}/file", link.token)));
        assert_eq!(text(&link.url).await, (200, "MP4BYTES".to_string()));
    }

    /// A 30 s test film made with ffmpeg, or `None` without libx264.
    async fn test_film(dir: &std::path::Path) -> Option<String> {
        let path = dir.join("film.mp4");
        let status = tokio::process::Command::new(nova_media::ffmpeg_bin())
            .args(["-v", "error", "-y", "-f", "lavfi", "-i"])
            .arg("testsrc2=size=640x360:rate=24")
            .args(["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000"])
            .args(["-t", "30", "-c:v", "libx264", "-g", "240", "-c:a", "aac"])
            .arg(&path)
            .status()
            .await
            .ok()?;
        status
            .success()
            .then(|| path.to_string_lossy().into_owned())
    }

    #[tokio::test]
    async fn a_film_is_cast_as_seekable_vod_hls_made_on_demand() {
        let work = tempfile::tempdir().unwrap();
        let Some(film) = test_film(work.path()).await else {
            eprintln!("ffmpeg with libx264 isn't available; skipping");
            return;
        };
        let proxy = start_with(true).await.unwrap();
        let movie = proxy
            .sessions()
            .register_vod_hls(film, Some(30.0), 0)
            .await
            .expect("a single file with a length gets VOD HLS");
        assert!(movie.supports_seek);
        let link = proxy
            .cast
            .open_on(&movie.token, LOOPBACK, LOOPBACK)
            .await
            .unwrap();
        assert!(link
            .url
            .ends_with(&format!("/stream/{}/vod.m3u8", link.token)));

        let (status, playlist) = text(&link.url).await;
        assert_eq!(status, 200);
        assert!(playlist.contains("#EXT-X-PLAYLIST-TYPE:VOD"));
        assert!(playlist.trim_end().ends_with("#EXT-X-ENDLIST"));
        assert_eq!(playlist.matches("#EXTINF:").count(), 8);
        assert!(!playlist.contains("film.mp4"), "the source isn't named");

        // A segment deep into the title, fetched first, as after a seek.
        let segment = link.url.replace("vod.m3u8", "vod/6.ts");
        let reply = reqwest::get(&segment).await.unwrap();
        assert_eq!(reply.status(), 200);
        assert_eq!(reply.headers()[reqwest::header::CONTENT_TYPE], "video/mp2t");
        let bytes = reply.bytes().await.unwrap();
        assert!(
            bytes.len() > 10_000 && bytes[0] == 0x47,
            "an MPEG-TS segment"
        );

        let past = link.url.replace("vod.m3u8", "vod/8.ts");
        assert_eq!(reqwest::get(&past).await.unwrap().status(), 404);
        let bad = link.url.replace("vod.m3u8", "vod/x.ts");
        assert_eq!(reqwest::get(&bad).await.unwrap().status(), 400);

        // Releasing the session ends it.
        proxy.sessions().release(&movie.token).await;
        assert_eq!(text(&link.url).await.0, 404);
    }

    /// Captions transcribed up to `covered` seconds.
    struct Transcribed {
        covered: f64,
    }

    impl crate::CaptionSource for Transcribed {
        fn window(&self, from: f64, to: f64) -> crate::CaptionFuture {
            let ready = to <= self.covered;
            Box::pin(async move {
                crate::CaptionWindow {
                    cues: (4.0..8.0)
                        .contains(&from)
                        .then(|| crate::Cue {
                            start_sec: 5.0,
                            end_sec: 6.5,
                            text: "Bonjour".into(),
                        })
                        .into_iter()
                        .collect(),
                    ready,
                    style: None,
                }
            })
        }
    }

    /// A live channel on the TV: one remux with an audio tap, behind a master
    /// naming its captions, held back while they are on.
    #[tokio::test]
    async fn a_captioned_live_channel_is_held_back_and_mirrored() {
        use axum::response::IntoResponse;
        let ffmpeg = nova_media::ffmpeg_bin();
        if tokio::process::Command::new(&ffmpeg)
            .arg("-version")
            .output()
            .await
            .is_err()
        {
            eprintln!("ffmpeg not available on PATH; skipping");
            return;
        }
        let work = tempfile::tempdir().unwrap();
        let channel = work.path().join("channel.ts");
        let made = tokio::process::Command::new(&ffmpeg)
            .args(["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i"])
            .arg("testsrc=size=320x240:rate=25:duration=20")
            .args(["-f", "lavfi", "-i", "sine=frequency=440:duration=20"])
            .args([
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-g",
                "25",
                "-c:a",
                "aac",
            ])
            .arg(&channel)
            .status()
            .await
            .unwrap();
        assert!(made.success());
        let body = std::fs::read(&channel).unwrap();
        let app = Router::new().route(
            "/live/ch.ts",
            get(move || {
                let body = body.clone();
                async move { ([("content-type", "video/mp2t")], body).into_response() }
            }),
        );
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let provider = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

        let proxy = start_with(true).await.unwrap();
        let sessions = proxy.sessions();
        let live = sessions
            .register_for_airplay(format!("{provider}/live/ch.ts"), true)
            .await
            .unwrap();
        assert_eq!(live.route, PlaybackRoute::RemuxHls);
        assert!(sessions.asr_dir(&live.token).await.is_some());
        let track = crate::CaptionTrack {
            id: "source".into(),
            name: "Original".into(),
            language: None,
            source: std::sync::Arc::new(Transcribed { covered: 1e9 }),
        };
        assert!(sessions.set_captions(&live.token, vec![track]).await);

        let link = proxy
            .cast
            .open_on(&live.token, LOOPBACK, LOOPBACK)
            .await
            .unwrap();
        assert!(link.url.ends_with("/captioned.m3u8"), "{}", link.url);
        let (status, master) = text(&link.url).await;
        assert_eq!(status, 200);
        assert!(
            master.contains("SUBTITLES=\"subs\"\nmaster.m3u8\n"),
            "{master}"
        );
        let base = link.url.replace("captioned.m3u8", "");

        // Read the remux to its end (20 s of 1 s segments, not real time).
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
        let full = loop {
            let (_, video) = text(&format!("{base}master.m3u8")).await;
            let count = video.matches("#EXTINF:").count();
            if count >= 15 || std::time::Instant::now() > deadline {
                break count;
            }
            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        };
        assert!(full >= 15, "{full} segments");

        // Captions on: 5 s behind, but what the TV has seen stays listed.
        assert!(sessions.set_hold(&live.token, 5.0).await);
        let (_, video) = text(&format!("{base}master.m3u8")).await;
        let listed = video.matches("#EXTINF:").count();
        assert!(listed >= full, "{listed} < {full}: the list shrank");
        let (_, subs) = text(&format!("{base}subs/source.m3u8")).await;
        assert_eq!(subs.matches("#EXTINF:").count(), listed, "{subs}");

        let (status, vtt) = text(&format!("{base}subs/source/3.vtt")).await;
        assert_eq!(status, 200);
        assert!(
            vtt.starts_with("WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:0,"),
            "{vtt}"
        );
        assert_eq!(text(&format!("{base}subs/source/9999.vtt")).await.0, 404);
        proxy.shutdown();
    }

    #[tokio::test]
    async fn a_live_hold_back_lists_segments_behind_the_newest() {
        let live = crate::captions::LivePlaylist::parse(
            "#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:1.0,\nlocal/seg_00000.m4s\n\
             #EXTINF:1.0,\nlocal/seg_00001.m4s\n#EXTINF:1.0,\nlocal/seg_00002.m4s\n",
        );
        // Held 1 s behind, and the TV listed through segment 0: the newest
        // segment isn't listed.
        assert_eq!(live.held_through(1.0, Some(0)), Some(1));
    }

    #[tokio::test]
    async fn a_film_with_captions_is_cast_behind_a_master_naming_them() {
        let proxy = start_with(true).await.unwrap();
        let sessions = proxy.sessions();
        let work = tempfile::tempdir().unwrap();
        // Never encoded here: only playlists and subtitles are fetched.
        let film = work.path().join("film.mp4").to_string_lossy().into_owned();
        let movie = sessions
            .register_vod_hls(film, Some(10.0), 0)
            .await
            .unwrap();
        let track = crate::CaptionTrack {
            id: "source".into(),
            name: "Captions".into(),
            language: Some("fr".into()),
            source: std::sync::Arc::new(Transcribed { covered: 10.0 }),
        };
        let mut bad = track.clone();
        bad.id = "../x".into();
        assert!(!sessions.set_captions(&movie.token, vec![bad]).await);
        assert!(!sessions.set_captions("unknown", vec![track.clone()]).await);
        assert!(sessions.set_captions(&movie.token, vec![track]).await);

        let link = proxy
            .cast
            .open_on(&movie.token, LOOPBACK, LOOPBACK)
            .await
            .unwrap();
        assert!(link
            .url
            .ends_with(&format!("/stream/{}/captioned.m3u8", link.token)));
        let (status, master) = text(&link.url).await;
        assert_eq!(status, 200);
        assert!(master.contains("URI=\"subs/source.m3u8\""), "{master}");
        assert!(
            master.contains("SUBTITLES=\"subs\"\nvod.m3u8\n"),
            "{master}"
        );

        let base = link.url.replace("captioned.m3u8", "");
        let (status, subs) = text(&format!("{base}subs/source.m3u8")).await;
        assert_eq!(status, 200);
        assert_eq!(subs.matches("#EXTINF:").count(), 3);
        assert!(subs.contains("\nsource/1.vtt\n"));

        let reply = reqwest::get(format!("{base}subs/source/1.vtt"))
            .await
            .unwrap();
        assert_eq!(reply.status(), 200);
        assert_eq!(reply.headers()[reqwest::header::CONTENT_TYPE], "text/vtt");
        let body = reply.text().await.unwrap();
        assert!(body.starts_with("WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:126000"));
        assert!(
            body.contains("00:00:05.000 --> 00:00:06.500\nBonjour\n"),
            "{body}"
        );
        let (status, empty) = text(&format!("{base}subs/source/0.vtt")).await;
        assert_eq!(status, 200);
        assert!(!empty.contains("-->"));

        for (path, code) in [
            ("subs/source/3.vtt", 404),
            ("subs/source/x.vtt", 400),
            ("subs/other/0.vtt", 404),
            ("subs/other.m3u8", 404),
        ] {
            assert_eq!(text(&format!("{base}{path}")).await.0, code, "{path}");
        }
        // On the local listener too.
        let local = format!("{}/stream/{}/captioned.m3u8", proxy.origin(), movie.token);
        assert_eq!(text(&local).await.0, 200);
        proxy.shutdown();
    }

    #[tokio::test]
    async fn an_hls_title_or_one_without_a_length_keeps_its_usual_route() {
        let proxy = start().await.unwrap();
        let sessions = proxy.sessions();
        assert!(sessions
            .register_vod_hls("https://provider.test/movie/1.m3u8".into(), Some(60.0), 0)
            .await
            .is_none());
        let work = tempfile::tempdir().unwrap();
        let missing = work.path().join("none.mp4").to_string_lossy().into_owned();
        assert!(sessions.register_vod_hls(missing, None, 0).await.is_none());
        proxy.shutdown();
    }

    #[tokio::test]
    async fn closing_a_link_ends_what_it_is_still_streaming() {
        use futures_util::StreamExt;
        let provider = upstream().await;
        let proxy = start_with(true).await.unwrap();
        let film = proxy
            .sessions()
            .register(
                format!("{provider}/movie/alice/s3cret/endless.ts"),
                false,
                Some(PlaybackRoute::FilePassthrough),
            )
            .await
            .unwrap();
        let link = proxy
            .cast
            .open_on(&film.token, LOOPBACK, LOOPBACK)
            .await
            .unwrap();
        let mut body = reqwest::get(&link.url).await.unwrap().bytes_stream();
        assert!(body.next().await.unwrap().is_ok());

        proxy.close_cast(&link.token).await;
        let drained = tokio::time::timeout(Duration::from_secs(2), async {
            while let Some(Ok(_)) = body.next().await {}
        })
        .await;
        assert!(
            drained.is_ok(),
            "the stream kept going after its link closed"
        );
    }

    #[tokio::test]
    async fn links_of_a_released_session_are_dropped() {
        let provider = upstream().await;
        let proxy = start_with(true).await.unwrap();
        let first = live_session(&proxy, &provider).await;
        let second = live_session(&proxy, &provider).await;
        proxy
            .cast
            .open_on(&first.token, LOOPBACK, LOOPBACK)
            .await
            .unwrap();
        let kept = proxy
            .cast
            .open_on(&second.token, LOOPBACK, LOOPBACK)
            .await
            .unwrap();

        proxy.close_casts_of(&second.token).await;
        assert_eq!(text(&kept.url).await.0, 404);
        assert!(proxy.cast.address().await.is_some());

        // A session released without telling the casts: its links go the
        // next time links change, closing the listener with the last one.
        proxy.sessions().release(&first.token).await;
        proxy.close_cast("no-such-link").await;
        assert!(proxy.cast.address().await.is_none());
    }

    #[tokio::test]
    async fn close_all_casts_closes_the_listener() {
        let provider = upstream().await;
        let proxy = start_with(true).await.unwrap();
        let live = live_session(&proxy, &provider).await;
        let link = proxy.open_cast(&live.token, LOOPBACK).await.unwrap();
        proxy.close_all_casts().await;
        assert!(proxy.cast.address().await.is_none());
        assert!(reqwest::get(&link.url).await.is_err() || text(&link.url).await.0 == 404);
    }
}
