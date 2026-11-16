//! One connection to a Cast device.
//!
//! - TLS to port 8009. Devices present self-signed certificates, so the
//!   certificate isn't checked against any authority (the handshake
//!   signature still is). Device authentication is optional for senders and
//!   isn't done.
//! - A reader, a writer and a heartbeat task. The heartbeat PINGs every
//!   5 s and the reader answers the device's PINGs; 15 s without a frame
//!   closes the connection.
//! - Requests carry a `requestId` and wait for the reply with that id (or
//!   time out). Everything else the device says arrives as [`CastEvent`]s.

use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::CryptoProvider;
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{ClientConfig, DigitallySignedStruct, SignatureScheme};
use serde_json::{json, Value};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;
use tokio::sync::{broadcast, mpsc, oneshot, watch};
use tokio::task::JoinHandle;
use tokio::time::timeout;
use tokio_rustls::TlsConnector;

use crate::messages::{AppSession, LoadRequest, MediaStatus, ReceiverStatus};

use crate::proto::{read_frame, write_frame, CastMessage};
use crate::CastError;

pub const NS_CONNECTION: &str = "urn:x-cast:com.google.cast.tp.connection";
pub const NS_HEARTBEAT: &str = "urn:x-cast:com.google.cast.tp.heartbeat";
pub const NS_RECEIVER: &str = "urn:x-cast:com.google.cast.receiver";
pub const NS_MEDIA: &str = "urn:x-cast:com.google.cast.media";

/// Google's Default Media Receiver: plays HLS, MP4 and WebVTT tracks.
pub const DEFAULT_MEDIA_RECEIVER: &str = "CC1AD845";

const SENDER: &str = "sender-0";
const RECEIVER: &str = "receiver-0";

#[derive(Debug, Clone, Copy)]
pub struct Timing {
    pub connect: Duration,
    pub heartbeat: Duration,
    /// How long without any frame before the connection counts as closed.
    pub silence: Duration,
    /// How long a request waits for its reply (twice this for launch and
    /// load, which start an app or a stream).
    pub request: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            connect: Duration::from_secs(5),
            heartbeat: Duration::from_secs(5),
            silence: Duration::from_secs(15),
            request: Duration::from_secs(10),
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum CastEvent {
    /// The media session's state; `None` when nothing is loaded.
    Media(Option<MediaStatus>),
    Receiver(ReceiverStatus),
    /// The connection is gone, with a reason for logs.
    Closed(String),
}

struct Shared {
    out: mpsc::Sender<CastMessage>,
    pending: Mutex<HashMap<u32, oneshot::Sender<Value>>>,
    events: broadcast::Sender<CastEvent>,
    next_id: AtomicU32,
    app: Mutex<Option<AppSession>>,
    media_session: Mutex<Option<i64>>,
    closed: Mutex<Option<String>>,
    /// Flips to true on close: the reader and writer stop, which drops the
    /// stream.
    stop: watch::Sender<bool>,
}

/// Resolves once the close signal is set (or its sender is gone).
async fn stopped(stop: &mut watch::Receiver<bool>) {
    while !*stop.borrow_and_update() {
        if stop.changed().await.is_err() {
            return;
        }
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl Shared {
    fn close(&self, reason: &str) {
        {
            let mut closed = lock(&self.closed);
            if closed.is_some() {
                return;
            }
            *closed = Some(reason.to_string());
        }
        // Waiting requests see their reply channel drop and fail as closed.
        lock(&self.pending).clear();
        self.stop.send_replace(true);
        tracing::info!(reason, "cast connection closed");
        let _ = self.events.send(CastEvent::Closed(reason.to_string()));
    }

    fn is_closed(&self) -> bool {
        lock(&self.closed).is_some()
    }

    async fn send(
        &self,
        destination: &str,
        namespace: &str,
        payload: Value,
    ) -> Result<(), CastError> {
        if self.is_closed() {
            return Err(CastError::Closed);
        }
        let message = CastMessage::json(SENDER, destination, namespace, &payload);
        self.out.send(message).await.map_err(|_| CastError::Closed)
    }

    /// Queue a message without waiting for room: the reader uses it, so a
    /// stuck writer can't stall the silence check.
    fn try_send(&self, destination: &str, namespace: &str, payload: Value) {
        if self.is_closed() {
            return;
        }
        let message = CastMessage::json(SENDER, destination, namespace, &payload);
        let _ = self.out.try_send(message);
    }

    async fn handle(&self, message: CastMessage) {
        let Some(payload) = message.payload() else {
            return;
        };
        let kind = payload["type"].as_str().unwrap_or_default();
        match (message.namespace.as_str(), kind) {
            (NS_HEARTBEAT, "PING") => {
                self.try_send(&message.source_id, NS_HEARTBEAT, json!({ "type": "PONG" }));
                return;
            }
            (NS_CONNECTION, "CLOSE") => {
                if message.source_id == RECEIVER {
                    self.close("the device closed the connection");
                } else {
                    let ours = lock(&self.app)
                        .as_ref()
                        .is_some_and(|app| app.transport_id == message.source_id);
                    if ours {
                        *lock(&self.app) = None;
                        *lock(&self.media_session) = None;
                        let _ = self.events.send(CastEvent::Media(None));
                    }
                }
                return;
            }
            (NS_MEDIA, "MEDIA_STATUS") => {
                let status = first_media_status(&payload);
                *lock(&self.media_session) = status.as_ref().map(|s| s.media_session_id);
                let _ = self.events.send(CastEvent::Media(status));
            }
            (NS_RECEIVER, "RECEIVER_STATUS") => {
                // A status that doesn't list applications says nothing about
                // ours; only a list without it means it's gone.
                let Some(status) = parse_receiver_status(&payload) else {
                    return self.answer(&message, payload);
                };
                let gone = {
                    let mut app = lock(&self.app);
                    let gone = app.as_ref().is_some_and(|ours| {
                        status.app(DEFAULT_MEDIA_RECEIVER).as_ref() != Some(ours)
                    });
                    if gone {
                        *app = None;
                    }
                    gone
                };
                if gone {
                    // Another app took the screen, or ours was stopped.
                    *lock(&self.media_session) = None;
                    let _ = self.events.send(CastEvent::Media(None));
                }
                let _ = self.events.send(CastEvent::Receiver(status));
            }
            _ => {}
        }
        self.answer(&message, payload);
    }

    /// Hand a reply to the request waiting for it. Only messages addressed
    /// to this sender count: a broadcast (`*`) can carry another sender's
    /// request id.
    fn answer(&self, message: &CastMessage, payload: Value) {
        if message.destination_id != SENDER {
            return;
        }
        let id = payload["requestId"].as_u64().unwrap_or(0);
        if id != 0 {
            let waiter = u32::try_from(id)
                .ok()
                .and_then(|id| lock(&self.pending).remove(&id));
            if let Some(waiter) = waiter {
                let _ = waiter.send(payload);
            }
        }
    }
}

/// The receiver status in `payload`, or `None` when it has no application
/// list. Entries that don't parse are skipped rather than emptying the list.
fn parse_receiver_status(payload: &Value) -> Option<ReceiverStatus> {
    let status = &payload["status"];
    let applications = status
        .get("applications")?
        .as_array()?
        .iter()
        .filter_map(|app| serde_json::from_value(app.clone()).ok())
        .collect();
    Some(ReceiverStatus {
        applications,
        volume: serde_json::from_value(status["volume"].clone()).ok(),
    })
}

fn first_media_status(payload: &Value) -> Option<MediaStatus> {
    let first = payload["status"].as_array()?.first()?.clone();
    serde_json::from_value(first).ok()
}

/// A reply that is an error, as a typed error.
fn reply_error(payload: &Value) -> Option<CastError> {
    let kind = payload["type"].as_str()?.to_string();
    let reason = payload["reason"]
        .as_str()
        .map(str::to_string)
        .or_else(|| payload["detailedErrorCode"].as_i64().map(|c| c.to_string()));
    match kind.as_str() {
        "LOAD_FAILED" | "LOAD_CANCELLED" => Some(CastError::LoadFailed { kind, reason }),
        "INVALID_REQUEST" | "INVALID_PLAYER_STATE" | "LAUNCH_ERROR" | "ERROR" => {
            Some(CastError::Refused { kind, reason })
        }
        _ => None,
    }
}

/// Removes a request's waiter however the request ends, including when the
/// caller drops it.
struct Pending<'a> {
    shared: &'a Shared,
    id: u32,
}

impl Drop for Pending<'_> {
    fn drop(&mut self) {
        lock(&self.shared.pending).remove(&self.id);
    }
}

/// A connection to one Cast device. Dropping it closes the connection.
pub struct CastClient {
    shared: Arc<Shared>,
    timing: Timing,
    tasks: Vec<JoinHandle<()>>,
}

impl Drop for CastClient {
    fn drop(&mut self) {
        for task in &self.tasks {
            task.abort();
        }
    }
}

impl CastClient {
    pub async fn connect(ip: IpAddr, port: u16) -> Result<Self, CastError> {
        Self::connect_with(ip, port, Timing::default()).await
    }

    pub async fn connect_with(ip: IpAddr, port: u16, timing: Timing) -> Result<Self, CastError> {
        let tcp = timeout(timing.connect, TcpStream::connect((ip, port)))
            .await
            .map_err(|_| CastError::Timeout)??;
        tcp.set_nodelay(true)?;
        let connector = TlsConnector::from(Arc::new(tls_config()?));
        let tls = timeout(
            timing.connect,
            connector.connect(ServerName::IpAddress(ip.into()), tcp),
        )
        .await
        .map_err(|_| CastError::Timeout)??;
        Self::over(tls, timing).await
    }

    /// The client on an already-open stream (TLS in the app; an in-memory
    /// pipe in tests).
    pub async fn over<S>(stream: S, timing: Timing) -> Result<Self, CastError>
    where
        S: AsyncRead + AsyncWrite + Send + 'static,
    {
        let (mut reader, mut writer) = tokio::io::split(stream);
        let (out, mut outgoing) = mpsc::channel::<CastMessage>(64);
        let (events, _) = broadcast::channel(64);
        let (stop, _) = watch::channel(false);
        let shared = Arc::new(Shared {
            out,
            pending: Mutex::new(HashMap::new()),
            events,
            next_id: AtomicU32::new(1),
            app: Mutex::new(None),
            media_session: Mutex::new(None),
            closed: Mutex::new(None),
            stop,
        });

        let writing = {
            let shared = shared.clone();
            let mut stop = shared.stop.subscribe();
            tokio::spawn(async move {
                loop {
                    let message = tokio::select! {
                        message = outgoing.recv() => message,
                        _ = stopped(&mut stop) => {
                            // Flush what was queued before the close (a
                            // goodbye CLOSE), then let the stream drop.
                            while let Ok(message) = outgoing.try_recv() {
                                let flush = write_frame(&mut writer, &message);
                                if !matches!(timeout(timing.connect, flush).await, Ok(Ok(()))) {
                                    break;
                                }
                            }
                            None
                        }
                    };
                    let Some(message) = message else { break };
                    match timeout(timing.silence, write_frame(&mut writer, &message)).await {
                        Ok(Ok(())) => {}
                        Ok(Err(e)) => {
                            shared.close(&format!("write failed: {e}"));
                            break;
                        }
                        Err(_) => {
                            shared.close("the device stopped taking data");
                            break;
                        }
                    }
                }
            })
        };
        let reading = {
            let shared = shared.clone();
            let mut stop = shared.stop.subscribe();
            tokio::spawn(async move {
                loop {
                    let frame = tokio::select! {
                        frame = timeout(timing.silence, read_frame(&mut reader)) => frame,
                        _ = stopped(&mut stop) => break,
                    };
                    match frame {
                        Err(_) => {
                            shared.close("the device stopped answering");
                            break;
                        }
                        Ok(Err(e)) => {
                            shared.close(&format!("read failed: {e}"));
                            break;
                        }
                        Ok(Ok(message)) => shared.handle(message).await,
                    }
                }
            })
        };
        let beating = {
            let shared = shared.clone();
            tokio::spawn(async move {
                let mut ticks = tokio::time::interval(timing.heartbeat);
                ticks.tick().await;
                loop {
                    ticks.tick().await;
                    let ping = json!({ "type": "PING" });
                    if shared.send(RECEIVER, NS_HEARTBEAT, ping).await.is_err() {
                        break;
                    }
                }
            })
        };

        let client = Self {
            shared,
            timing,
            tasks: vec![writing, reading, beating],
        };
        client
            .shared
            .send(RECEIVER, NS_CONNECTION, json!({ "type": "CONNECT" }))
            .await?;
        Ok(client)
    }

    /// Events from here on. A connection that closed before subscribing
    /// sends no `Closed`, so check [`Self::is_closed`] after subscribing.
    pub fn subscribe(&self) -> broadcast::Receiver<CastEvent> {
        self.shared.events.subscribe()
    }

    pub fn is_closed(&self) -> bool {
        self.shared.is_closed()
    }

    /// The Default Media Receiver session this client launched or joined.
    pub fn app(&self) -> Option<AppSession> {
        lock(&self.shared.app).clone()
    }

    async fn request(
        &self,
        destination: &str,
        namespace: &str,
        mut payload: Value,
        wait: Duration,
    ) -> Result<Value, CastError> {
        let id = self.shared.next_id.fetch_add(1, Ordering::Relaxed);
        payload["requestId"] = json!(id);
        let (tx, rx) = oneshot::channel();
        lock(&self.shared.pending).insert(id, tx);
        let _pending = Pending {
            shared: &self.shared,
            id,
        };
        self.shared.send(destination, namespace, payload).await?;
        let reply = match timeout(wait, rx).await {
            Err(_) => return Err(CastError::Timeout),
            Ok(Err(_)) => return Err(CastError::Closed),
            Ok(Ok(reply)) => reply,
        };
        match reply_error(&reply) {
            Some(error) => Err(error),
            None => Ok(reply),
        }
    }

    /// Start (or join) the Default Media Receiver and connect to it.
    pub async fn launch(&self) -> Result<AppSession, CastError> {
        let mut events = self.subscribe();
        let wait = self.timing.request * 2;
        let launch = json!({ "type": "LAUNCH", "appId": DEFAULT_MEDIA_RECEIVER });
        let reply = self.request(RECEIVER, NS_RECEIVER, launch, wait).await?;
        let status = parse_receiver_status(&reply).unwrap_or_default();
        let app = match status.app(DEFAULT_MEDIA_RECEIVER) {
            Some(app) => app,
            // Some devices answer before the app is up, then report it.
            None => timeout(wait, async {
                loop {
                    match events.recv().await {
                        Ok(CastEvent::Receiver(status)) => {
                            if let Some(app) = status.app(DEFAULT_MEDIA_RECEIVER) {
                                return Some(app);
                            }
                        }
                        Ok(CastEvent::Closed(_)) | Err(broadcast::error::RecvError::Closed) => {
                            return None
                        }
                        _ => {}
                    }
                }
            })
            .await
            .ok()
            .flatten()
            .ok_or(CastError::LaunchFailed)?,
        };
        // Ours from here, so a status that drops it is noticed even while
        // the CONNECT is on its way.
        *lock(&self.shared.app) = Some(app.clone());
        let connect = json!({ "type": "CONNECT" });
        if let Err(e) = self
            .shared
            .send(&app.transport_id, NS_CONNECTION, connect)
            .await
        {
            *lock(&self.shared.app) = None;
            return Err(e);
        }
        Ok(app)
    }

    fn transport(&self) -> Result<String, CastError> {
        lock(&self.shared.app)
            .as_ref()
            .map(|app| app.transport_id.clone())
            .ok_or(CastError::NoMedia)
    }

    pub async fn load(&self, request: &LoadRequest) -> Result<MediaStatus, CastError> {
        let transport = self.transport()?;
        let wait = self.timing.request * 2;
        let reply = self
            .request(&transport, NS_MEDIA, request.payload(), wait)
            .await?;
        first_media_status(&reply).ok_or(CastError::LoadFailed {
            kind: "NO_STATUS".to_string(),
            reason: None,
        })
    }

    async fn media_command(&self, mut payload: Value) -> Result<Option<MediaStatus>, CastError> {
        let transport = self.transport()?;
        let session = (*lock(&self.shared.media_session)).ok_or(CastError::NoMedia)?;
        payload["mediaSessionId"] = json!(session);
        let reply = self
            .request(&transport, NS_MEDIA, payload, self.timing.request)
            .await?;
        Ok(first_media_status(&reply))
    }

    pub async fn play(&self) -> Result<Option<MediaStatus>, CastError> {
        self.media_command(json!({ "type": "PLAY" })).await
    }

    pub async fn pause(&self) -> Result<Option<MediaStatus>, CastError> {
        self.media_command(json!({ "type": "PAUSE" })).await
    }

    pub async fn seek(&self, seconds: f64) -> Result<Option<MediaStatus>, CastError> {
        let seconds = seconds.max(0.0);
        self.media_command(json!({ "type": "SEEK", "currentTime": seconds }))
            .await
    }

    /// Stop the stream; the app stays up for the next load.
    pub async fn stop_media(&self) -> Result<Option<MediaStatus>, CastError> {
        self.media_command(json!({ "type": "STOP" })).await
    }

    /// The media session's state, asked for now.
    pub async fn media_status(&self) -> Result<Option<MediaStatus>, CastError> {
        let transport = self.transport()?;
        let reply = self
            .request(
                &transport,
                NS_MEDIA,
                json!({ "type": "GET_STATUS" }),
                self.timing.request,
            )
            .await?;
        Ok(first_media_status(&reply))
    }

    /// The device volume, 0.0–1.0.
    pub async fn set_volume(&self, level: f64) -> Result<(), CastError> {
        if !level.is_finite() {
            return Err(CastError::Refused {
                kind: "INVALID_VOLUME".to_string(),
                reason: None,
            });
        }
        let level = level.clamp(0.0, 1.0);
        let volume = json!({ "type": "SET_VOLUME", "volume": { "level": level } });
        self.request(RECEIVER, NS_RECEIVER, volume, self.timing.request)
            .await
            .map(|_| ())
    }

    pub async fn set_muted(&self, muted: bool) -> Result<(), CastError> {
        let volume = json!({ "type": "SET_VOLUME", "volume": { "muted": muted } });
        self.request(RECEIVER, NS_RECEIVER, volume, self.timing.request)
            .await
            .map(|_| ())
    }

    /// Say goodbye to the app and the device, then close. Dropping the
    /// client without this just drops the connection, which devices also
    /// handle.
    pub async fn disconnect(&self) {
        let close = json!({ "type": "CLOSE" });
        if let Some(app) = self.app() {
            let _ = self
                .shared
                .send(&app.transport_id, NS_CONNECTION, close.clone())
                .await;
        }
        let _ = self.shared.send(RECEIVER, NS_CONNECTION, close).await;
        self.shared.close("disconnected");
    }

    /// Quit the media app on the device (back to its home screen).
    pub async fn stop_app(&self) -> Result<(), CastError> {
        let Some(app) = lock(&self.shared.app).take() else {
            return Ok(());
        };
        *lock(&self.shared.media_session) = None;
        let stop = json!({ "type": "STOP", "sessionId": app.session_id });
        self.request(RECEIVER, NS_RECEIVER, stop, self.timing.request)
            .await
            .map(|_| ())
    }
}

fn tls_config() -> Result<ClientConfig, CastError> {
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    Ok(ClientConfig::builder_with_provider(provider.clone())
        .with_safe_default_protocol_versions()?
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(DeviceCertificate(provider)))
        .with_no_client_auth())
}

/// Accepts the device's self-signed certificate; still checks that the
/// handshake is signed by it.
#[derive(Debug)]
struct DeviceCertificate(Arc<CryptoProvider>);

impl ServerCertVerifier for DeviceCertificate {
    fn verify_server_cert(
        &self,
        _end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(
            message,
            cert,
            dss,
            &self.0.signature_verification_algorithms,
        )
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(
            message,
            cert,
            dss,
            &self.0.signature_verification_algorithms,
        )
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.0.signature_verification_algorithms.supported_schemes()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::messages::{PlayerState, TextTrack};

    const TRANSPORT: &str = "web-1";

    fn timing() -> Timing {
        Timing {
            connect: Duration::from_secs(1),
            heartbeat: Duration::from_secs(30),
            silence: Duration::from_secs(30),
            request: Duration::from_millis(500),
        }
    }

    fn from(source: &str, namespace: &str, payload: Value) -> CastMessage {
        CastMessage::json(source, SENDER, namespace, &payload)
    }

    /// A receiver that behaves like the Default Media Receiver, except that
    /// it fails URLs containing "broken" and never answers GET_STATUS.
    fn receiver(message: &CastMessage, payload: &Value) -> Vec<CastMessage> {
        let id = payload["requestId"].clone();
        match (message.namespace.as_str(), payload["type"].as_str()) {
            (NS_RECEIVER, Some("LAUNCH")) => vec![from(
                RECEIVER,
                NS_RECEIVER,
                json!({
                    "type": "RECEIVER_STATUS", "requestId": id,
                    "status": { "applications": [{
                        "appId": DEFAULT_MEDIA_RECEIVER, "sessionId": "s-1",
                        "transportId": TRANSPORT, "displayName": "Default Media Receiver"
                    }], "volume": { "level": 0.5, "muted": false } }
                }),
            )],
            (NS_MEDIA, Some("LOAD")) => {
                if payload["media"]["contentId"]
                    .as_str()
                    .is_some_and(|u| u.contains("broken"))
                {
                    return vec![from(
                        TRANSPORT,
                        NS_MEDIA,
                        json!({ "type": "LOAD_FAILED", "requestId": id }),
                    )];
                }
                let at = payload["currentTime"].as_f64().unwrap_or(0.0);
                vec![from(
                    TRANSPORT,
                    NS_MEDIA,
                    json!({ "type": "MEDIA_STATUS", "requestId": id, "status": [{
                        "mediaSessionId": 7, "playerState": "BUFFERING", "currentTime": at
                    }] }),
                )]
            }
            (NS_MEDIA, Some(kind @ ("PLAY" | "PAUSE"))) => {
                let state = if kind == "PLAY" { "PLAYING" } else { "PAUSED" };
                vec![from(
                    TRANSPORT,
                    NS_MEDIA,
                    json!({ "type": "MEDIA_STATUS", "requestId": id, "status": [{
                        "mediaSessionId": payload["mediaSessionId"], "playerState": state,
                        "currentTime": 12.0
                    }] }),
                )]
            }
            (NS_HEARTBEAT, Some("PING")) => {
                vec![from(RECEIVER, NS_HEARTBEAT, json!({ "type": "PONG" }))]
            }
            _ => Vec::new(),
        }
    }

    type Handler = dyn Fn(&CastMessage, &Value) -> Vec<CastMessage> + Send + Sync;

    /// A client wired to a fake device; the second value receives every
    /// message the client sent.
    async fn fake(
        handler: Arc<Handler>,
        timing: Timing,
    ) -> (CastClient, mpsc::UnboundedReceiver<CastMessage>) {
        let (ours, theirs) = tokio::io::duplex(1 << 16);
        let (seen_tx, seen) = mpsc::unbounded_channel();
        tokio::spawn(async move {
            let (mut reader, mut writer) = tokio::io::split(theirs);
            while let Ok(message) = read_frame(&mut reader).await {
                let payload = message.payload().unwrap_or(Value::Null);
                let _ = seen_tx.send(message.clone());
                for reply in handler(&message, &payload) {
                    if write_frame(&mut writer, &reply).await.is_err() {
                        return;
                    }
                }
            }
        });
        (CastClient::over(ours, timing).await.unwrap(), seen)
    }

    fn drain(seen: &mut mpsc::UnboundedReceiver<CastMessage>) -> Vec<(String, Value)> {
        let mut out = Vec::new();
        while let Ok(m) = seen.try_recv() {
            out.push((m.destination_id.clone(), m.payload().unwrap_or(Value::Null)));
        }
        out
    }

    #[tokio::test]
    async fn launches_connects_to_the_app_and_loads_with_tracks() {
        let (client, mut seen) = fake(Arc::new(receiver), timing()).await;
        let app = client.launch().await.unwrap();
        assert_eq!(app.transport_id, TRANSPORT);

        let status = client
            .load(&LoadRequest {
                url: "http://192.168.1.2:5000/stream/t/master.m3u8".into(),
                content_type: "application/x-mpegurl".into(),
                live: false,
                title: "Film".into(),
                start_at: Some(42.0),
                hls_segment_format: Some("fmp4".into()),
                tracks: vec![TextTrack {
                    id: 1,
                    url: "http://192.168.1.2:5000/captions/t/en.vtt".into(),
                    name: "English".into(),
                    language: "en".into(),
                }],
                active_track: Some(1),
                ..Default::default()
            })
            .await
            .unwrap();
        assert_eq!(status.media_session_id, 7);
        assert_eq!(status.current_time, 42.0);

        let paused = client.pause().await.unwrap().unwrap();
        assert_eq!(paused.player_state, PlayerState::Paused);

        let sent = drain(&mut seen);
        assert_eq!(
            sent[0],
            (RECEIVER.to_string(), json!({ "type": "CONNECT" }))
        );
        let at = |kind: &str| sent.iter().position(|(_, p)| p["type"] == kind).unwrap();
        // The app is connected to before anything is loaded on it.
        let connect_app = sent
            .iter()
            .position(|(to, p)| to == TRANSPORT && p["type"] == "CONNECT")
            .unwrap();
        assert!(at("LAUNCH") < connect_app && connect_app < at("LOAD"));
        let (to, load) = &sent[at("LOAD")];
        assert_eq!(to, TRANSPORT);
        assert_eq!(load["media"]["streamType"], "BUFFERED");
        assert_eq!(load["media"]["hlsSegmentFormat"], "fmp4");
        assert_eq!(load["currentTime"], 42.0);
        assert_eq!(load["media"]["tracks"][0]["trackContentType"], "text/vtt");
        assert_eq!(load["media"]["tracks"][0]["subtype"], "SUBTITLES");
        assert_eq!(load["activeTrackIds"], json!([1]));
        assert_eq!(sent[at("PAUSE")].1["mediaSessionId"], 7);
    }

    #[test]
    fn the_tls_setup_builds() {
        assert!(tls_config().is_ok());
    }

    #[tokio::test]
    async fn a_failed_load_is_a_typed_error() {
        let (client, _seen) = fake(Arc::new(receiver), timing()).await;
        client.launch().await.unwrap();
        let failed = client
            .load(&LoadRequest {
                url: "http://192.168.1.2/broken.m3u8".into(),
                ..Default::default()
            })
            .await;
        assert!(
            matches!(failed, Err(CastError::LoadFailed { ref kind, .. }) if kind == "LOAD_FAILED")
        );
    }

    #[tokio::test]
    async fn media_calls_need_an_app_and_a_loaded_stream() {
        let (client, _seen) = fake(Arc::new(receiver), timing()).await;
        assert!(matches!(client.play().await, Err(CastError::NoMedia)));
        client.launch().await.unwrap();
        assert!(matches!(client.play().await, Err(CastError::NoMedia)));
    }

    #[tokio::test]
    async fn an_unanswered_request_times_out() {
        let (client, _seen) = fake(Arc::new(receiver), timing()).await;
        client.launch().await.unwrap();
        assert!(matches!(
            client.media_status().await,
            Err(CastError::Timeout)
        ));
        assert!(!client.is_closed());
    }

    #[tokio::test]
    async fn the_device_ping_is_answered() {
        let pinging = |message: &CastMessage, payload: &Value| {
            if message.namespace == NS_CONNECTION && payload["type"] == "CONNECT" {
                vec![from(RECEIVER, NS_HEARTBEAT, json!({ "type": "PING" }))]
            } else {
                Vec::new()
            }
        };
        let (_client, mut seen) = fake(Arc::new(pinging), timing()).await;
        let pong = timeout(Duration::from_secs(1), async {
            loop {
                let m = seen.recv().await.unwrap();
                if m.namespace == NS_HEARTBEAT {
                    return m;
                }
            }
        })
        .await
        .unwrap();
        assert_eq!(pong.destination_id, RECEIVER);
        assert_eq!(pong.payload().unwrap()["type"], "PONG");
    }

    #[tokio::test]
    async fn the_heartbeat_keeps_an_answering_device_connected() {
        let quick = Timing {
            heartbeat: Duration::from_millis(30),
            silence: Duration::from_millis(150),
            ..timing()
        };
        let (client, mut seen) = fake(Arc::new(receiver), quick).await;
        tokio::time::sleep(Duration::from_millis(400)).await;
        assert!(!client.is_closed());
        let pings = drain(&mut seen)
            .iter()
            .filter(|(to, p)| to == RECEIVER && p["type"] == "PING")
            .count();
        assert!(pings >= 3, "{pings} pings");
    }

    #[tokio::test]
    async fn a_silent_device_closes_the_connection() {
        let silent = |_: &CastMessage, _: &Value| Vec::new();
        let quick = Timing {
            silence: Duration::from_millis(100),
            ..timing()
        };
        let (client, _seen) = fake(Arc::new(silent), quick).await;
        let mut events = client.subscribe();
        let event = timeout(Duration::from_secs(1), events.recv())
            .await
            .unwrap()
            .unwrap();
        assert!(matches!(event, CastEvent::Closed(_)));
        assert!(matches!(client.launch().await, Err(CastError::Closed)));
    }

    #[tokio::test]
    async fn the_app_closing_or_being_replaced_clears_the_session() {
        let (client, _seen) = fake(Arc::new(receiver), timing()).await;
        client.launch().await.unwrap();
        let mut events = client.subscribe();
        // Another sender launches its own app: the device reports a status
        // without ours.
        client
            .shared
            .handle(from(
                RECEIVER,
                NS_RECEIVER,
                json!({ "type": "RECEIVER_STATUS", "requestId": 0, "status": {
                    "applications": [{ "appId": "OTHER", "sessionId": "s-9", "transportId": "web-9" }]
                } }),
            ))
            .await;
        assert_eq!(events.recv().await.unwrap(), CastEvent::Media(None));
        assert!(client.app().is_none());
    }

    #[tokio::test]
    async fn a_status_without_an_application_list_keeps_the_session() {
        let (client, _seen) = fake(Arc::new(receiver), timing()).await;
        client.launch().await.unwrap();
        for status in [
            json!({ "volume": { "level": 0.2 } }),
            json!({ "applications": [{ "bad": 1 }, {
            "appId": DEFAULT_MEDIA_RECEIVER, "sessionId": "s-1", "transportId": TRANSPORT
        }] }),
        ] {
            client
                .shared
                .handle(from(
                    RECEIVER,
                    NS_RECEIVER,
                    json!({ "type": "RECEIVER_STATUS", "requestId": 0, "status": status }),
                ))
                .await;
            assert!(client.app().is_some());
        }
    }

    #[tokio::test]
    async fn a_dropped_request_leaves_no_waiter_behind() {
        let (client, _seen) = fake(Arc::new(receiver), timing()).await;
        client.launch().await.unwrap();
        // GET_STATUS is never answered; give up on it from outside.
        let _ = timeout(Duration::from_millis(50), client.media_status()).await;
        assert!(lock(&client.shared.pending).is_empty());
    }

    #[tokio::test]
    async fn a_broadcast_never_answers_our_requests() {
        let (client, _seen) = fake(Arc::new(receiver), timing()).await;
        let (tx, rx) = oneshot::channel();
        lock(&client.shared.pending).insert(99, tx);
        let mut broadcast = from(
            RECEIVER,
            NS_RECEIVER,
            json!({ "type": "RECEIVER_STATUS", "requestId": 99, "status": {} }),
        );
        broadcast.destination_id = "*".to_string();
        client.shared.handle(broadcast).await;
        assert!(lock(&client.shared.pending).contains_key(&99));
        drop(rx);
    }

    #[tokio::test]
    async fn disconnect_says_goodbye_and_closes_the_stream() {
        let (client, mut seen) = fake(Arc::new(receiver), timing()).await;
        client.launch().await.unwrap();
        client.disconnect().await;
        assert!(client.is_closed());
        // The fake's reader ends when the stream closes: everything sent is
        // in `seen`, and the channel then closes.
        let mut sent = Vec::new();
        while let Ok(Some(m)) = timeout(Duration::from_secs(1), seen.recv()).await {
            sent.push((
                m.destination_id.clone(),
                m.payload().unwrap()["type"].clone(),
            ));
        }
        assert!(sent.contains(&(TRANSPORT.to_string(), json!("CLOSE"))));
        assert!(sent.contains(&(RECEIVER.to_string(), json!("CLOSE"))));
        assert!(seen.recv().await.is_none(), "the stream stayed open");
        assert!(client.set_volume(f64::NAN).await.is_err());
    }
}
