//! Google Cast in the app: device discovery while the player asks for it,
//! and the one cast that is playing.
//!
//! The TV plays a cast link (`nova-hls-proxy`) to the proxy session; this
//! module relays the device's state to the player (`cast:status`), polls the
//! position every second and writes watch progress for buffered titles. The
//! commands that start and stop a cast live in `commands::cast`.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use nova_cast::{
    hevc_support, CastClient, CastDevice, CastEvent, DeviceEvent, Discovery, IdleReason,
    LoadRequest, MediaStatus, PlayerState, Support,
};
use nova_hls_proxy::{PlaybackKind, PlaybackRoute};
use nova_storage::WatchHistoryRepository;
use serde::Serialize;
use sqlx::SqlitePool;
use tauri::{AppHandle, Emitter};
use tokio::sync::Mutex;
use tokio::task::JoinHandle;

/// How often the TV's position is asked for while casting.
const POLL_INTERVAL: Duration = Duration::from_secs(1);
/// How often watch progress is written while a buffered title plays.
const PROGRESS_INTERVAL: Duration = Duration::from_secs(10);
/// How long stopping waits for the TV to quit its player.
const STOP_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct CastDeviceInfo {
    pub id: String,
    pub name: String,
    pub model: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq, Default)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "lowercase")]
pub enum CastState {
    #[default]
    Loading,
    Playing,
    Paused,
    Buffering,
    Idle,
}

/// What the player shows while casting (`cast:status`).
#[derive(Debug, Clone, Serialize, PartialEq, Default)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct CastStatus {
    pub device_name: String,
    pub connected: bool,
    pub state: CastState,
    pub position_sec: f64,
    pub duration_sec: Option<f64>,
    pub volume: f64,
    pub muted: bool,
    /// The title played to its end on the TV.
    pub finished: bool,
    pub error: Option<String>,
}

/// Where watch progress goes while a buffered title plays on the TV.
pub struct ProgressTarget {
    pub pool: Arc<SqlitePool>,
    pub media_kind: String,
    pub media_id: i64,
}

/// The cast that is playing.
pub struct ActiveCast {
    pub client: Arc<CastClient>,
    pub proxy_token: String,
    status: Arc<std::sync::Mutex<CastStatus>>,
    /// Buffered titles only.
    progress: Option<Arc<ProgressTarget>>,
    tasks: Vec<JoinHandle<()>>,
}

impl Drop for ActiveCast {
    fn drop(&mut self) {
        for task in &self.tasks {
            task.abort();
        }
    }
}

impl ActiveCast {
    pub fn status(&self) -> CastStatus {
        lock(&self.status).clone()
    }

    /// End the cast: stop relaying first (so the closing connection isn't
    /// reported as lost), write the last progress, then quit the TV's
    /// player (bounded) and close the connection.
    pub async fn end(mut self) {
        for task in self.tasks.drain(..) {
            task.abort();
        }
        if let Some(target) = &self.progress {
            record(target, &self.status()).await;
        }
        let _ = tokio::time::timeout(STOP_TIMEOUT, self.client.stop_app()).await;
        self.client.disconnect().await;
    }
}

fn lock<T>(mutex: &std::sync::Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[derive(Default)]
pub struct CastManager {
    devices: Arc<Mutex<HashMap<String, CastDevice>>>,
    discovery: Mutex<Option<JoinHandle<()>>>,
    active: Mutex<Option<ActiveCast>>,
}

impl CastManager {
    pub fn new() -> Self {
        Self::default()
    }

    /// Start or stop looking for devices. The list goes out as
    /// `cast:devices` whenever it changes.
    pub async fn set_discovery(&self, app: &AppHandle, active: bool) {
        let mut discovery = self.discovery.lock().await;
        if !active {
            if let Some(task) = discovery.take() {
                task.abort();
            }
            self.devices.lock().await.clear();
            let _ = app.emit("cast:devices", Vec::<CastDeviceInfo>::new());
            return;
        }
        if discovery.as_ref().is_some_and(|task| !task.is_finished()) {
            let _ = app.emit("cast:devices", self.device_list().await);
            return;
        }
        let devices = self.devices.clone();
        let app = app.clone();
        *discovery = Some(tokio::spawn(async move {
            let mut browse = match Discovery::browse() {
                Ok(browse) => browse,
                Err(e) => {
                    tracing::warn!(error = %e, "cast discovery failed to start");
                    return;
                }
            };
            while let Some(event) = browse.next().await {
                let list = {
                    let mut devices = devices.lock().await;
                    match event {
                        DeviceEvent::Found(device) => {
                            devices.insert(device.id.clone(), device);
                        }
                        DeviceEvent::Lost(id) => {
                            devices.remove(&id);
                        }
                    }
                    listed(&devices)
                };
                let _ = app.emit("cast:devices", list);
            }
        }));
    }

    pub async fn device_list(&self) -> Vec<CastDeviceInfo> {
        listed(&*self.devices.lock().await)
    }

    pub async fn device(&self, id: &str) -> Option<CastDevice> {
        self.devices.lock().await.get(id).cloned()
    }

    /// The cast that is playing, taken over by the caller (to stop it).
    pub async fn take(&self) -> Option<ActiveCast> {
        self.active.lock().await.take()
    }

    /// The cast playing `proxy_token`, taken over by the caller; a newer
    /// cast is left alone.
    pub async fn take_if(&self, proxy_token: &str) -> Option<ActiveCast> {
        let mut active = self.active.lock().await;
        if active
            .as_ref()
            .is_some_and(|a| a.proxy_token == proxy_token)
        {
            active.take()
        } else {
            None
        }
    }

    /// Stop looking for devices without telling a page (it's gone).
    pub async fn stop_discovery(&self) {
        if let Some(task) = self.discovery.lock().await.take() {
            task.abort();
        }
        self.devices.lock().await.clear();
    }

    pub async fn with_active<T>(&self, f: impl FnOnce(&ActiveCast) -> T) -> Option<T> {
        self.active.lock().await.as_ref().map(f)
    }

    /// Make `client` the cast that is playing: relay its state, poll its
    /// position, write progress. Returns what it replaced.
    #[allow(clippy::too_many_arguments)]
    pub async fn start(
        &self,
        app: &AppHandle,
        client: CastClient,
        proxy_token: String,
        device_name: String,
        live: bool,
        first: Option<MediaStatus>,
        progress: Option<ProgressTarget>,
    ) -> Option<ActiveCast> {
        let client = Arc::new(client);
        let mut initial = CastStatus {
            device_name: device_name.clone(),
            connected: true,
            volume: 1.0,
            ..CastStatus::default()
        };
        if let Some(first) = &first {
            initial = apply_media(initial, Some(first), &device_name);
        }
        let status = Arc::new(std::sync::Mutex::new(initial.clone()));
        let _ = app.emit("cast:status", initial);
        let progress = progress.filter(|_| !live).map(Arc::new);

        let relay = {
            let mut events = client.subscribe();
            let closed = client.is_closed();
            let status = status.clone();
            let app = app.clone();
            let progress = progress.clone();
            tokio::spawn(async move {
                if closed {
                    let next = apply_closed(lock(&status).clone(), &device_name);
                    *lock(&status) = next.clone();
                    let _ = app.emit("cast:status", next);
                    return;
                }
                loop {
                    let event = match events.recv().await {
                        Ok(event) => event,
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(_) => break,
                    };
                    let ended = matches!(event, CastEvent::Closed(_));
                    let next = {
                        let current = lock(&status).clone();
                        let next = match event {
                            CastEvent::Media(media) => {
                                apply_media(current, media.as_ref(), &device_name)
                            }
                            CastEvent::Receiver(receiver) => {
                                let mut next = current;
                                if let Some(volume) = receiver.volume {
                                    next.volume = volume.level.unwrap_or(next.volume);
                                    next.muted = volume.muted.unwrap_or(next.muted);
                                }
                                next
                            }
                            CastEvent::Closed(_) => apply_closed(current, &device_name),
                        };
                        *lock(&status) = next.clone();
                        next
                    };
                    let connected = next.connected;
                    // The cast ended on the TV (finished, failed, stopped):
                    // its progress is written now, before anything tears it
                    // down.
                    if !connected {
                        if let Some(target) = &progress {
                            record(target, &next).await;
                        }
                    }
                    let _ = app.emit("cast:status", next);
                    if ended || !connected {
                        break;
                    }
                }
            })
        };
        let poll = {
            let client = client.clone();
            tokio::spawn(async move {
                let mut ticks = tokio::time::interval(POLL_INTERVAL);
                loop {
                    ticks.tick().await;
                    if client.is_closed() {
                        break;
                    }
                    // The reply arrives as a media event, which the relay
                    // passes on.
                    let _ = client.media_status().await;
                }
            })
        };
        let mut tasks = vec![relay, poll];
        if let Some(target) = progress.clone() {
            let status = status.clone();
            tasks.push(tokio::spawn(async move {
                write_progress(target, status).await;
            }));
        }

        self.active.lock().await.replace(ActiveCast {
            client,
            proxy_token,
            status,
            progress,
            tasks,
        })
    }
}

fn listed(devices: &HashMap<String, CastDevice>) -> Vec<CastDeviceInfo> {
    let mut list: Vec<CastDeviceInfo> = devices
        .values()
        .map(|d| CastDeviceInfo {
            id: d.id.clone(),
            name: d.name.clone(),
            model: d.model.clone(),
        })
        .collect();
    list.sort_by_key(|d| d.name.to_lowercase());
    list
}

/// Write the cast's progress (completed once the TV finished it).
async fn record(target: &ProgressTarget, status: &CastStatus) {
    if status.position_sec <= 0.0 && !status.finished {
        return;
    }
    let written = WatchHistoryRepository::new(&target.pool)
        .record_progress(
            &target.media_kind,
            target.media_id,
            status.position_sec,
            status.duration_sec,
            status.finished,
            None,
        )
        .await;
    if let Err(e) = written {
        tracing::warn!(error = %e, "cast progress not written");
    }
}

/// Write watch progress every few seconds while the title plays on the TV.
/// The end of the cast is written by whoever ends it (relay or `end`).
async fn write_progress(target: Arc<ProgressTarget>, status: Arc<std::sync::Mutex<CastStatus>>) {
    let mut ticks = tokio::time::interval(PROGRESS_INTERVAL);
    ticks.tick().await;
    let mut last = -1.0;
    loop {
        ticks.tick().await;
        let now = lock(&status).clone();
        if !now.connected {
            break;
        }
        if now.position_sec > 0.0 && (now.position_sec - last).abs() >= 1.0 {
            last = now.position_sec;
            record(&target, &now).await;
        }
    }
}

/// The status after a media update from the TV.
pub fn apply_media(
    mut status: CastStatus,
    media: Option<&MediaStatus>,
    device: &str,
) -> CastStatus {
    let Some(media) = media else {
        // The TV's player is gone (stopped from the TV, or another app took
        // the screen). Only statuses after the load are relayed, so this
        // isn't the app still starting.
        status.connected = false;
        status.state = CastState::Idle;
        return status;
    };
    // An idle status often has no time (0): keep the last position.
    if media.player_state != PlayerState::Idle {
        status.position_sec = media.current_time.max(0.0);
    }
    if let Some(duration) = media
        .media
        .as_ref()
        .and_then(|m| m.duration)
        .filter(|d| d.is_finite() && *d > 0.0)
    {
        status.duration_sec = Some(duration);
    }
    if let Some(volume) = &media.volume {
        status.volume = volume.level.unwrap_or(status.volume);
        status.muted = volume.muted.unwrap_or(status.muted);
    }
    status.state = match media.player_state {
        PlayerState::Playing => CastState::Playing,
        PlayerState::Paused => CastState::Paused,
        PlayerState::Buffering => CastState::Buffering,
        PlayerState::Idle => CastState::Idle,
        PlayerState::Unknown => status.state,
    };
    if media.player_state == PlayerState::Idle {
        match media.idle_reason {
            Some(IdleReason::Finished) => {
                status.finished = true;
                status.connected = false;
                if let Some(duration) = status.duration_sec {
                    status.position_sec = duration;
                }
            }
            Some(IdleReason::Error) => {
                status.connected = false;
                status.error = Some(format!("{device} couldn't play this stream"));
            }
            Some(IdleReason::Cancelled) | Some(IdleReason::Interrupted) => {
                status.connected = false;
            }
            // Idle with no reason: the TV hasn't started yet.
            Some(IdleReason::Unknown) | None => status.state = CastState::Loading,
        }
    }
    status
}

fn apply_closed(mut status: CastStatus, device: &str) -> CastStatus {
    if status.connected {
        status.error = Some(format!("Lost the connection to {device}"));
    }
    status.connected = false;
    status
}

/// An HEVC source goes to a device not known to decode it as H.264.
pub fn needs_transcode(
    video_codec: Option<&str>,
    model: Option<&str>,
    route: PlaybackRoute,
) -> bool {
    let hevc = video_codec.is_some_and(|codec| {
        let codec = codec.to_ascii_lowercase();
        codec.contains("hevc") || codec.contains("265")
    });
    hevc && route != PlaybackRoute::TranscodeHls && hevc_support(model) != Support::Yes
}

/// What the TV is asked to play for a proxy session.
#[allow(clippy::too_many_arguments)]
pub fn load_request(
    kind: PlaybackKind,
    route: PlaybackRoute,
    url: String,
    container: Option<&str>,
    live: bool,
    title: String,
    subtitle: Option<String>,
    start_at: Option<f64>,
) -> LoadRequest {
    let content_type = match kind {
        PlaybackKind::Hls => "application/x-mpegurl",
        PlaybackKind::File => {
            let container = container.unwrap_or_default().to_ascii_lowercase();
            if container.contains("mpegts") {
                "video/mp2t"
            } else if container.contains("webm") {
                "video/webm"
            } else if container.contains("matroska") {
                "video/x-matroska"
            } else {
                "video/mp4"
            }
        }
    };
    // Nova's remux and transcode write fragmented MP4 segments; a passed
    // through playlist keeps the receiver's default (MPEG-TS).
    let fmp4 = matches!(route, PlaybackRoute::RemuxHls | PlaybackRoute::TranscodeHls);
    LoadRequest {
        url,
        content_type: content_type.to_string(),
        live,
        title,
        subtitle,
        image: None,
        start_at: if live {
            None
        } else {
            start_at.filter(|at| *at > 0.0)
        },
        hls_segment_format: fmp4.then(|| "fmp4".to_string()),
        tracks: Vec::new(),
        active_track: None,
    }
}

/// A cast error as the player says it.
pub fn describe_error(error: &nova_cast::CastError, device: &str) -> String {
    use nova_cast::CastError as E;
    match error {
        E::LoadFailed { .. } => format!("{device} couldn't play this stream"),
        E::LaunchFailed => format!("{device} didn't open its player"),
        E::Refused { .. } => format!("{device} refused the request"),
        E::Timeout | E::Io(_) | E::Tls(_) | E::Closed => format!("Couldn't reach {device}"),
        _ => format!("Casting to {device} failed"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use nova_cast::messages::MediaInfo;

    fn media(state: PlayerState, reason: Option<IdleReason>, at: f64) -> MediaStatus {
        MediaStatus {
            media_session_id: 1,
            player_state: state,
            current_time: at,
            idle_reason: reason,
            media: Some(MediaInfo {
                duration: Some(3600.0),
            }),
            volume: None,
        }
    }

    fn connected() -> CastStatus {
        CastStatus {
            device_name: "TV".into(),
            connected: true,
            ..CastStatus::default()
        }
    }

    #[test]
    fn the_tv_state_maps_to_what_the_player_shows() {
        let playing = apply_media(
            connected(),
            Some(&media(PlayerState::Playing, None, 42.0)),
            "TV",
        );
        assert_eq!(playing.state, CastState::Playing);
        assert_eq!(playing.position_sec, 42.0);
        assert_eq!(playing.duration_sec, Some(3600.0));
        assert!(playing.connected);

        let starting = apply_media(
            connected(),
            Some(&media(PlayerState::Idle, None, 0.0)),
            "TV",
        );
        assert_eq!(starting.state, CastState::Loading);
        assert!(starting.connected);

        let done = apply_media(
            playing.clone(),
            Some(&media(
                PlayerState::Idle,
                Some(IdleReason::Finished),
                3600.0,
            )),
            "TV",
        );
        assert!(done.finished && !done.connected);

        let failed = apply_media(
            playing.clone(),
            Some(&media(PlayerState::Idle, Some(IdleReason::Error), 0.0)),
            "TV",
        );
        assert_eq!(
            failed.error.as_deref(),
            Some("TV couldn't play this stream")
        );

        assert_eq!(done.position_sec, 3600.0);
        // An idle status without a time keeps where the TV was.
        let stopped = apply_media(
            playing.clone(),
            Some(&media(PlayerState::Idle, Some(IdleReason::Cancelled), 0.0)),
            "TV",
        );
        assert_eq!(stopped.position_sec, 42.0);
        assert!(!stopped.connected);

        let gone = apply_media(playing.clone(), None, "TV");
        assert!(!gone.connected);

        let lost = apply_closed(playing, "TV");
        assert_eq!(lost.error.as_deref(), Some("Lost the connection to TV"));
    }

    #[test]
    fn hevc_is_transcoded_unless_the_device_is_known_to_decode_it() {
        let passthrough = PlaybackRoute::HlsPassthrough;
        assert!(needs_transcode(
            Some("hevc"),
            Some("Chromecast"),
            passthrough
        ));
        assert!(needs_transcode(Some("HEVC"), None, PlaybackRoute::RemuxHls));
        assert!(!needs_transcode(
            Some("hevc"),
            Some("Chromecast Ultra"),
            passthrough
        ));
        assert!(!needs_transcode(
            Some("h264"),
            Some("Chromecast"),
            passthrough
        ));
        assert!(!needs_transcode(None, Some("Chromecast"), passthrough));
        assert!(!needs_transcode(
            Some("hevc"),
            None,
            PlaybackRoute::TranscodeHls
        ));
    }

    #[test]
    fn the_load_matches_the_session() {
        let url = "http://192.168.1.2:5000/stream/c/master.m3u8".to_string();
        let remux = load_request(
            PlaybackKind::Hls,
            PlaybackRoute::RemuxHls,
            url.clone(),
            None,
            false,
            "Film".into(),
            None,
            Some(120.0),
        );
        assert_eq!(remux.content_type, "application/x-mpegurl");
        assert_eq!(remux.hls_segment_format.as_deref(), Some("fmp4"));
        assert_eq!(remux.start_at, Some(120.0));

        let live = load_request(
            PlaybackKind::Hls,
            PlaybackRoute::HlsPassthrough,
            url,
            None,
            true,
            "News".into(),
            None,
            Some(120.0),
        );
        assert!(live.live && live.start_at.is_none() && live.hls_segment_format.is_none());

        let file = load_request(
            PlaybackKind::File,
            PlaybackRoute::FilePassthrough,
            "http://192.168.1.2:5000/stream/c/file".into(),
            Some("mov,mp4,m4a,3gp,3g2,mj2"),
            false,
            "Film".into(),
            None,
            Some(0.0),
        );
        assert_eq!(file.content_type, "video/mp4");
        assert!(file.start_at.is_none());
    }
}
