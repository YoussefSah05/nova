//! Cast links: a second listener on the LAN address that serves playback
//! sessions to receivers (TVs, phones) on the home network.
//!
//! - It opens with the first link and closes with the last, and binds only
//!   the address of the interface that reaches the receiver (never
//!   `0.0.0.0`).
//! - A link is a fresh cast token mapped to one playback session; the cast
//!   listener answers to cast tokens only, and only from the receiver's
//!   address. Playback tokens are refused there, as cast tokens are on the
//!   local listener.
//! - A receiver Nova can't name (AirPlay: macOS doesn't say which Apple TV
//!   was picked) gets a link that belongs to the first device that opens
//!   it. The Mac's own requests don't count: AVFoundation reads the
//!   playlist itself before handing it to the TV.
//! - The routes and their guarantees are the local listener's: opaque URLs,
//!   no provider URL or credential in any response, nothing fetched that the
//!   session's manifests didn't name.

use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::Arc;

use axum::extract::{ConnectInfo, Path, Request, State};
use axum::http::StatusCode;
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;
use thiserror::Error;
use tokio::net::{TcpListener, UdpSocket};
use tokio::sync::{oneshot, Mutex};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::routes::{self, AppState, Scope};
use crate::session::{playback_kind_for_route, PlaybackKind};

#[derive(Debug, Error)]
pub enum CastError {
    #[error("unknown playback session")]
    UnknownSession,
    #[error("{0} isn't a receiver address")]
    BadReceiver(IpAddr),
    #[error("no local address reaches the receiver: {0}")]
    NoRoute(std::io::Error),
    #[error("{0} can't serve a receiver")]
    BadInterface(IpAddr),
    #[error("a cast is already open on another network interface")]
    InterfaceInUse,
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
}

/// What a receiver is handed: the cast token and the URL to load.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CastLink {
    pub token: String,
    pub url: String,
}

/// Who may use a link.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Receiver {
    Known(IpAddr),
    /// The first device other than this Mac to open the link.
    FirstPeer(Option<IpAddr>),
}

/// Whether `peer` may use a link for `receiver`, claiming a first-peer
/// link. `own` is the cast listener's address (this Mac).
fn admit(receiver: &mut Receiver, peer: IpAddr, own: IpAddr) -> bool {
    let peer = peer.to_canonical();
    let this_mac = peer.is_loopback() || peer == own.to_canonical();
    match receiver {
        Receiver::Known(ip) => ip.to_canonical() == peer,
        Receiver::FirstPeer(Some(ip)) => *ip == peer || this_mac,
        Receiver::FirstPeer(slot @ None) => {
            if !this_mac {
                *slot = Some(peer);
            }
            true
        }
    }
}

struct Link {
    session_token: String,
    receiver: Receiver,
    /// Fired when the link closes: ends its responses still streaming.
    closed: CancellationToken,
}

/// Cast tokens and the session and receiver each belongs to.
#[derive(Clone, Default)]
pub(crate) struct CastLinks {
    links: Arc<Mutex<HashMap<String, Link>>>,
}

impl CastLinks {
    pub(crate) async fn session_token(&self, cast_token: &str) -> Option<String> {
        let links = self.links.lock().await;
        links.get(cast_token).map(|l| l.session_token.clone())
    }

    /// Fires when the link closes, so a long response (a film, a live
    /// stream) stops with it rather than when the receiver hangs up.
    pub(crate) async fn closed(&self, cast_token: &str) -> Option<CancellationToken> {
        let links = self.links.lock().await;
        links.get(cast_token).map(|l| l.closed.clone())
    }

    /// `None` for an unknown token, else whether `peer` may use it.
    async fn admit(&self, cast_token: &str, peer: IpAddr, own: IpAddr) -> Option<bool> {
        let mut links = self.links.lock().await;
        let link = links.get_mut(cast_token)?;
        let unclaimed = link.receiver == Receiver::FirstPeer(None);
        let admitted = admit(&mut link.receiver, peer, own);
        if !admitted {
            tracing::warn!(%peer, "cast link refused another device");
        } else if unclaimed && link.receiver != Receiver::FirstPeer(None) {
            tracing::info!(%peer, "cast link claimed by its receiver");
        }
        Some(admitted)
    }
}

fn drop_link(links: &mut HashMap<String, Link>, cast_token: &str) {
    if let Some(link) = links.remove(cast_token) {
        link.closed.cancel();
    }
}

struct Listener {
    ip: IpAddr,
    port: u16,
    shutdown: oneshot::Sender<()>,
}

/// The cast listener and its links. Held by the proxy handle; dropping it
/// stops the listener.
pub(crate) struct CastServer {
    base: AppState,
    links: CastLinks,
    listener: Mutex<Option<Listener>>,
}

impl CastServer {
    pub(crate) fn new(base: AppState) -> Self {
        Self {
            base,
            links: CastLinks::default(),
            listener: Mutex::new(None),
        }
    }

    /// A link for `session_token`, served to `receiver` from the address
    /// of the interface that reaches it.
    pub(crate) async fn open(
        &self,
        session_token: &str,
        receiver: IpAddr,
    ) -> Result<CastLink, CastError> {
        check_receiver(receiver)?;
        let local = local_ip_towards(receiver).await?;
        self.open_on(session_token, receiver, local).await
    }

    /// A link for `session_token` that belongs to the first device on the
    /// home network to open it, served from the LAN address.
    pub(crate) async fn open_for_first_peer(
        &self,
        session_token: &str,
    ) -> Result<CastLink, CastError> {
        let local = lan_ip().await?;
        self.open_link(session_token, Receiver::FirstPeer(None), local)
            .await
    }

    /// [`Self::open`] with the local address already chosen.
    pub(crate) async fn open_on(
        &self,
        session_token: &str,
        receiver: IpAddr,
        local: IpAddr,
    ) -> Result<CastLink, CastError> {
        check_receiver(receiver)?;
        self.open_link(session_token, Receiver::Known(receiver), local)
            .await
    }

    async fn open_link(
        &self,
        session_token: &str,
        receiver: Receiver,
        local: IpAddr,
    ) -> Result<CastLink, CastError> {
        if local.is_unspecified() || local.is_multicast() {
            return Err(CastError::BadInterface(local));
        }
        let kind = {
            let session = self
                .base
                .sessions
                .get(session_token)
                .await
                .ok_or(CastError::UnknownSession)?;
            let session = session.lock().await;
            if !session.captions.is_empty() {
                Err(true)
            } else if session.vod.is_some() {
                Err(false)
            } else {
                Ok(playback_kind_for_route(session.route))
            }
        };

        let mut listener = self.listener.lock().await;
        self.drop_released(&mut listener).await;
        let (ip, port) = match listener.as_ref() {
            Some(open) if open.ip != local => return Err(CastError::InterfaceInUse),
            Some(open) => (open.ip, open.port),
            None => {
                let open = self.bind(local).await?;
                let at = (open.ip, open.port);
                *listener = Some(open);
                at
            }
        };

        let token = Uuid::new_v4().to_string();
        self.links.links.lock().await.insert(
            token.clone(),
            Link {
                session_token: session_token.to_string(),
                receiver,
                closed: CancellationToken::new(),
            },
        );
        let origin = origin(ip, port);
        // `Err(true)`: behind a master naming its captions (a film's VOD HLS
        // or a live channel); `Err(false)`: VOD HLS without them.
        let url = match kind {
            Err(true) => format!("{origin}/stream/{token}/captioned.m3u8"),
            Err(false) => format!("{origin}/stream/{token}/vod.m3u8"),
            Ok(PlaybackKind::Hls) => format!("{origin}/stream/{token}/master.m3u8"),
            Ok(PlaybackKind::File) => format!("{origin}/stream/{token}/file"),
        };
        tracing::info!(%ip, port, "cast link opened");
        Ok(CastLink { token, url })
    }

    /// Drop a link, ending its responses still streaming; the last link
    /// closes the listener.
    pub(crate) async fn close(&self, cast_token: &str) {
        let mut listener = self.listener.lock().await;
        drop_link(&mut *self.links.links.lock().await, cast_token);
        self.drop_released(&mut listener).await;
    }

    /// Drop every link of `session_token` (the session is being released).
    pub(crate) async fn close_session(&self, session_token: &str) {
        let mut listener = self.listener.lock().await;
        {
            let mut links = self.links.links.lock().await;
            let doomed: Vec<String> = links
                .iter()
                .filter(|(_, l)| l.session_token == session_token)
                .map(|(token, _)| token.clone())
                .collect();
            for token in doomed {
                drop_link(&mut links, &token);
            }
        }
        self.drop_released(&mut listener).await;
    }

    /// Drop every link and close the listener.
    pub(crate) async fn close_all(&self) {
        let mut listener = self.listener.lock().await;
        {
            let mut links = self.links.links.lock().await;
            for (_, link) in links.drain() {
                link.closed.cancel();
            }
        }
        shut(&mut listener);
    }

    /// Drop links whose session is gone, and close the listener when none
    /// are left. Called with the listener lock held.
    async fn drop_released(&self, listener: &mut Option<Listener>) {
        let mut links = self.links.links.lock().await;
        let mut gone = Vec::new();
        for (token, link) in links.iter() {
            if self.base.sessions.get(&link.session_token).await.is_none() {
                gone.push(token.clone());
            }
        }
        for token in gone {
            drop_link(&mut links, &token);
        }
        if links.is_empty() {
            shut(listener);
        }
    }

    /// The listener's address while one is open.
    #[cfg(test)]
    pub(crate) async fn address(&self) -> Option<SocketAddr> {
        let listener = self.listener.lock().await;
        listener.as_ref().map(|l| SocketAddr::new(l.ip, l.port))
    }

    async fn bind(&self, ip: IpAddr) -> Result<Listener, CastError> {
        let socket = TcpListener::bind(SocketAddr::new(ip, 0)).await?;
        let port = socket.local_addr()?.port();
        let state = AppState {
            origin: origin(ip, port),
            scope: Scope::Cast(self.links.clone()),
            ..self.base.clone()
        };
        let app = Router::new()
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
            .route_layer(middleware::from_fn_with_state(
                Gate {
                    links: self.links.clone(),
                    own: ip,
                },
                only_the_receiver,
            ))
            .with_state(state);

        let (tx, rx) = oneshot::channel::<()>();
        tokio::spawn(async move {
            let serve = axum::serve(
                socket,
                app.into_make_service_with_connect_info::<SocketAddr>(),
            )
            .with_graceful_shutdown(async move {
                let _ = rx.await;
            });
            if let Err(e) = serve.await {
                tracing::error!(error = %e, "cast listener terminated");
            }
        });
        Ok(Listener {
            ip,
            port,
            shutdown: tx,
        })
    }
}

fn shut(listener: &mut Option<Listener>) {
    if let Some(open) = listener.take() {
        let _ = open.shutdown.send(());
        tracing::info!(ip = %open.ip, port = open.port, "cast listener closed");
    }
}

#[derive(Clone)]
struct Gate {
    links: CastLinks,
    own: IpAddr,
}

/// 404 for a token that isn't a cast link, 403 for anyone but its receiver.
async fn only_the_receiver(
    State(gate): State<Gate>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path(params): Path<HashMap<String, String>>,
    request: Request,
    next: Next,
) -> Response {
    let Some(token) = params.get("token") else {
        return StatusCode::NOT_FOUND.into_response();
    };
    // What was asked for, without the token: "master.m3u8", "r/<id>", "file".
    let request_range = request
        .headers()
        .get(axum::http::header::RANGE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let asked: String = request
        .uri()
        .path()
        .split('/')
        .skip(3)
        .collect::<Vec<_>>()
        .join("/");
    let started = std::time::Instant::now();
    let arrived_range = request_range.as_deref().unwrap_or("-").to_string();
    tracing::info!(peer = %peer.ip(), %asked, range = %arrived_range, "cast request in");
    let work = async {
        match gate.links.admit(token, peer.ip(), gate.own).await {
            None => (StatusCode::NOT_FOUND, "unknown session").into_response(),
            Some(false) => (StatusCode::FORBIDDEN, "not this link's receiver").into_response(),
            Some(true) => next.run(request).await,
        }
    };
    tokio::pin!(work);
    // A request the provider holds (e.g. one connection per account, with
    // the receiver's earlier download still open) would otherwise leave no
    // trace until it ends.
    let response = tokio::select! {
        response = &mut work => response,
        _ = tokio::time::sleep(SLOW_REQUEST) => {
            tracing::warn!(
                peer = %peer.ip(),
                %asked,
                range = %arrived_range,
                "cast request still waiting on the provider after 3 s"
            );
            work.await
        }
    };
    // How long until the response started (mostly the provider's answer).
    let ms = started.elapsed().as_millis() as u64;
    let range = request_range.as_deref().unwrap_or("-");
    let header = |name: axum::http::header::HeaderName| {
        response
            .headers()
            .get(name)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("-")
            .to_string()
    };
    tracing::info!(
        peer = %peer.ip(),
        %asked,
        range,
        status = response.status().as_u16(),
        ms,
        content_type = %header(axum::http::header::CONTENT_TYPE),
        bytes = %header(axum::http::header::CONTENT_LENGTH),
        "cast request"
    );
    response
}

/// When a cast request that hasn't been answered yet is logged.
const SLOW_REQUEST: std::time::Duration = std::time::Duration::from_secs(3);

fn check_receiver(receiver: IpAddr) -> Result<(), CastError> {
    let receiver = receiver.to_canonical();
    let broadcast = matches!(receiver, IpAddr::V4(v4) if v4 == Ipv4Addr::BROADCAST);
    // A link-local IPv6 address needs its zone, which a URL can't carry
    // to the receiver.
    let zoned = matches!(receiver, IpAddr::V6(v6) if v6.is_unicast_link_local());
    if receiver.is_unspecified() || receiver.is_multicast() || broadcast || zoned {
        return Err(CastError::BadReceiver(receiver));
    }
    Ok(())
}

/// The local address the system would use to reach `receiver`. Connecting
/// a UDP socket picks the route without sending anything.
async fn local_ip_towards(receiver: IpAddr) -> Result<IpAddr, CastError> {
    let receiver = receiver.to_canonical();
    let any = match receiver {
        IpAddr::V4(_) => IpAddr::V4(Ipv4Addr::UNSPECIFIED),
        IpAddr::V6(_) => IpAddr::V6(Ipv6Addr::UNSPECIFIED),
    };
    let socket = UdpSocket::bind(SocketAddr::new(any, 0))
        .await
        .map_err(CastError::NoRoute)?;
    // Port 9 is discard: nothing is sent, and nothing would be kept.
    socket
        .connect(SocketAddr::new(receiver, 9))
        .await
        .map_err(CastError::NoRoute)?;
    Ok(socket.local_addr().map_err(CastError::NoRoute)?.ip())
}

/// This Mac's address on the home network: the interface multicast DNS
/// uses, which is the one TVs are found on.
async fn lan_ip() -> Result<IpAddr, CastError> {
    let local = local_ip_towards(IpAddr::V4(Ipv4Addr::new(224, 0, 0, 251))).await?;
    if local.is_loopback() || local.is_unspecified() {
        return Err(CastError::BadInterface(local));
    }
    Ok(local)
}

fn origin(ip: IpAddr, port: u16) -> String {
    format!("http://{}", SocketAddr::new(ip, port))
}

#[cfg(test)]
mod tests {
    use super::*;

    const MAC: IpAddr = IpAddr::V4(Ipv4Addr::new(192, 168, 1, 10));
    const TV: IpAddr = IpAddr::V4(Ipv4Addr::new(192, 168, 1, 20));
    const PHONE: IpAddr = IpAddr::V4(Ipv4Addr::new(192, 168, 1, 30));

    #[test]
    fn a_known_receiver_link_admits_only_that_receiver() {
        let mut receiver = Receiver::Known(TV);
        assert!(admit(&mut receiver, TV, MAC));
        assert!(!admit(&mut receiver, PHONE, MAC));
        assert!(!admit(&mut receiver, MAC, MAC));
    }

    #[test]
    fn a_first_peer_link_belongs_to_the_first_other_device() {
        let mut receiver = Receiver::FirstPeer(None);
        // The Mac reading its own link doesn't claim it.
        assert!(admit(&mut receiver, MAC, MAC));
        assert!(admit(&mut receiver, IpAddr::V4(Ipv4Addr::LOCALHOST), MAC));
        assert_eq!(receiver, Receiver::FirstPeer(None));

        assert!(admit(&mut receiver, TV, MAC));
        assert_eq!(receiver, Receiver::FirstPeer(Some(TV)));
        assert!(admit(&mut receiver, TV, MAC));
        assert!(!admit(&mut receiver, PHONE, MAC));
        assert!(admit(&mut receiver, MAC, MAC));
    }

    #[test]
    fn a_mapped_ipv4_peer_is_the_same_device() {
        let mut receiver = Receiver::FirstPeer(None);
        let mapped = IpAddr::V6(Ipv4Addr::new(192, 168, 1, 20).to_ipv6_mapped());
        assert!(admit(&mut receiver, mapped, MAC));
        assert!(admit(&mut receiver, TV, MAC));
    }
}
