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

struct Link {
    session_token: String,
    receiver: IpAddr,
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

    async fn receiver(&self, cast_token: &str) -> Option<IpAddr> {
        self.links.lock().await.get(cast_token).map(|l| l.receiver)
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

    /// [`Self::open`] with the local address already chosen.
    pub(crate) async fn open_on(
        &self,
        session_token: &str,
        receiver: IpAddr,
        local: IpAddr,
    ) -> Result<CastLink, CastError> {
        check_receiver(receiver)?;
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
            let route = session.lock().await.route;
            playback_kind_for_route(route)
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
        let url = match kind {
            PlaybackKind::Hls => format!("{origin}/stream/{token}/master.m3u8"),
            PlaybackKind::File => format!("{origin}/stream/{token}/file"),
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
            .route_layer(middleware::from_fn_with_state(
                self.links.clone(),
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

/// 404 for a token that isn't a cast link, 403 for anyone but its receiver.
async fn only_the_receiver(
    State(links): State<CastLinks>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path(params): Path<HashMap<String, String>>,
    request: Request,
    next: Next,
) -> Response {
    let Some(token) = params.get("token") else {
        return StatusCode::NOT_FOUND.into_response();
    };
    match links.receiver(token).await {
        None => (StatusCode::NOT_FOUND, "unknown session").into_response(),
        Some(receiver) if receiver.to_canonical() != peer.ip().to_canonical() => {
            (StatusCode::FORBIDDEN, "not this link's receiver").into_response()
        }
        Some(_) => next.run(request).await,
    }
}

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

fn origin(ip: IpAddr, port: u16) -> String {
    format!("http://{}", SocketAddr::new(ip, port))
}
