//! AirPlay engine — parallel AVFoundation playback for external (AirPlay) routes.
//!
//! libmpv decodes frames into a `CAOpenGLLayer` and has no AVFoundation route,
//! so the local engine can never AirPlay. True AirPlay *video* (stream goes to
//! the Apple TV; the Mac shows a "Playing on Apple TV" placeholder) is an
//! `AVPlayer.allowsExternalPlayback` feature. This module owns a second,
//! AVFoundation-based engine that takes over only while an AirPlay device is
//! selected.
//!
//! Key points:
//! - The Apple TV (not libmpv) decodes and fetches the stream itself, so
//!   `AVPlayer` gets a cast link on the proxy's LAN listener (a loopback URL
//!   means nothing to the TV). The link belongs to the first device that
//!   opens it, since macOS doesn't say which Apple TV was picked.
//! - `AVRoutePickerView` is the only Apple-sanctioned route picker, and it
//!   has no API to open it from code. It is bound to our `AVPlayer` and kept
//!   hidden; the player's own AirPlay button opens it by placing it, fully
//!   transparent, over the button and clicking its inner button. A native view
//!   always draws above the web page, so a visible one would show twice (over
//!   the HTML icon) and through every menu. Once the system list closes it is
//!   hidden again. If the inner button isn't found (AppKit changed), the
//!   picker is left visible over the button for a direct click.
//! - All AVFoundation objects are touched **only on the main thread**. The
//!   engine stores raw pointers and marshals every operation through
//!   `AppHandle::run_on_main_thread`. The main thread also delivers the
//!   page's input, so the status tick is kept cheap: plain property reads
//!   every 250 ms, Now Playing republished only when something the system
//!   can't extrapolate changed, and the full diagnosis only when the route or
//!   item state changes. Every command also publishes a fresh status at once,
//!   so the screen never waits for the next tick.
//! - Play/pause is an explicit state, never a toggle: `timeControlStatus`
//!   can lag during external playback, and a toggle read from it can go the
//!   wrong way. Each command logs when the TV confirms it (or that it
//!   didn't, after 3 s), so every control can be checked from the log.
//!
//! Handoff is orchestrated by the frontend (which already owns the mpv token,
//! current media identity, and position): on `airplay:picker-closed` it calls
//! `airplay_engage`, watches `airplay:status.engaged`, and pauses/resumes the
//! mpv session accordingly.

use std::sync::Mutex;

use serde::Serialize;

/// Snapshot of the AirPlay engine, emitted as `airplay:status` and returned by
/// the engage/status commands. Mirrors the fields the frontend needs to drive
/// the TV remote screen and decide when to hand mpv off / back.
#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AirPlayStatus {
    /// A non-local route (AirPlay device) is reachable — show the button.
    pub available: bool,
    /// `AVPlayer` is currently playing on the external device.
    pub engaged: bool,
    /// An item is loaded in the AVPlayer (engage attempted / in progress).
    pub active: bool,
    /// The item plays on this Mac, not on a device: no AirPlay route took it
    /// (the picker was dismissed, or the Mac itself was picked).
    pub playing_locally: bool,
    /// Waiting for data before it can play (starting, or rebuffering).
    pub buffering: bool,
    /// A seek was asked for and the TV isn't playing from there yet (it may
    /// be fetching the new position). `position_sec` is the target meanwhile.
    pub seeking: bool,
    pub position_sec: f64,
    pub duration_sec: Option<f64>,
    pub paused: bool,
    pub volume: f64,
    pub muted: bool,
    pub error: Option<String>,
}

/// What Now Playing last published.
#[derive(Debug, Clone, PartialEq)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) struct NowPlayingMark {
    pub title: String,
    pub paused: bool,
    pub duration_sec: Option<f64>,
    pub position_sec: f64,
}

/// Whether Now Playing needs publishing again. The system advances the
/// elapsed time from the rate itself (WWDC19 "Reaching the Big Screen with
/// AirPlay 2": update playback state on significant changes), so only a
/// changed title, state or duration, or a jump (seek), needs a new one.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn now_playing_due(
    last: Option<&NowPlayingMark>,
    next: &NowPlayingMark,
    elapsed_sec: f64,
) -> bool {
    let Some(last) = last else {
        return true;
    };
    if last.title != next.title
        || last.paused != next.paused
        || last.duration_sec != next.duration_sec
    {
        return true;
    }
    let expected = if last.paused {
        last.position_sec
    } else {
        last.position_sec + elapsed_sec
    };
    (next.position_sec - expected).abs() > 2.0
}

/// How long the TV gets to show a play or pause before it's logged as not
/// confirmed.
pub(crate) const CONFIRM_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(3);

#[derive(Debug, PartialEq)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) enum Confirmation {
    Waiting,
    Confirmed,
    TimedOut,
}

/// Whether a play (`want_paused` false) or pause the player was told has
/// shown up. Waiting to play counts as playing: the rate is set and the TV
/// is fetching.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn confirmation(
    want_paused: bool,
    status: &AirPlayStatus,
    elapsed: std::time::Duration,
) -> Confirmation {
    if status.paused == want_paused {
        Confirmation::Confirmed
    } else if elapsed >= CONFIRM_TIMEOUT {
        Confirmation::TimedOut
    } else {
        Confirmation::Waiting
    }
}

/// Whether the player's time shows a seek to `target` happened: within 2 s
/// of it, or (playing) past it by no more than the time since the seek.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn seek_arrived(target: f64, player_sec: f64, elapsed_sec: f64, paused: bool) -> bool {
    const SLACK_SEC: f64 = 2.0;
    let ahead = if paused { 0.0 } else { elapsed_sec };
    player_sec >= target - SLACK_SEC && player_sec <= target + ahead + SLACK_SEC
}

/// AirPlay engine handle stored in `AppState`. Platform-neutral surface; the
/// real AVFoundation work lives in the macOS `imp` module. On other platforms
/// every method is a no-op and `available()` is always false.
#[derive(Default)]
pub struct AirPlayEngine {
    #[cfg(target_os = "macos")]
    inner: Mutex<Option<imp::AirPlayInner>>,
    /// The title on AirPlay, for Now Playing (the TV and Control Center).
    #[cfg(target_os = "macos")]
    title: Mutex<String>,
    /// The last status published, for readers off the main thread (the
    /// watch-progress writer).
    latest: std::sync::Mutex<AirPlayStatus>,
    #[cfg(not(target_os = "macos"))]
    _unused: Mutex<()>,
}

impl AirPlayEngine {
    pub fn new() -> std::sync::Arc<Self> {
        std::sync::Arc::new(Self::default())
    }

    /// The last status published (default before the first).
    pub fn latest_status(&self) -> AirPlayStatus {
        self.latest
            .lock()
            .map(|status| status.clone())
            .unwrap_or_default()
    }
}

#[cfg(target_os = "macos")]
mod imp {
    use super::{
        confirmation, now_playing_due, seek_arrived, AirPlayStatus, Confirmation, NowPlayingMark,
    };
    use std::cell::RefCell;
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    use block2::RcBlock;
    use objc2::runtime::Bool;

    use nova_mpv_player::VideoRect;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject, ProtocolObject};
    use objc2::{define_class, msg_send, AnyThread, DefinedClass, MainThreadMarker};
    use objc2_app_kit::{NSColor, NSView, NSWindow};
    use objc2_av_foundation::{
        AVMediaCharacteristicLegible, AVPlayer, AVPlayerItem, AVPlayerItemStatus,
        AVPlayerTimeControlStatus, AVRouteDetector,
    };
    use objc2_av_kit::{
        AVRoutePickerView, AVRoutePickerViewButtonState, AVRoutePickerViewDelegate,
    };
    use objc2_core_media::CMTime;
    use objc2_foundation::{NSObject, NSObjectProtocol, NSString, NSURL};
    use objc2_foundation::{NSPoint, NSRect, NSSize};
    use tauri::{AppHandle, Emitter};

    use super::AirPlayEngine;
    use crate::airplay_remote::{NowPlaying, RemoteAction, RemoteCommands};

    /// CMTime timescale used when seeking; 600 is the AVFoundation convention
    /// (divisible by common frame rates).
    const TIMESCALE: i32 = 600;

    /// Raw pointers to the AVFoundation objects. They are created once on the
    /// main thread in [`install`] and live for the app's lifetime (we leak the
    /// `Retained` values intentionally, mirroring the proxy handle leak in
    /// `lib.rs`). Stored as `usize` so the enclosing `Mutex<Option<…>>` is
    /// trivially `Send + Sync`; every dereference happens on the main thread.
    pub struct AirPlayInner {
        /// Replaced when the TV is released (see [`Self::clear`]).
        player: std::cell::Cell<usize>, // *const AVPlayer
        detector: usize, // *const AVRouteDetector
        picker: usize,   // *const AVRoutePickerView
        /// The NSView the picker is a subview of — used to flip CSS rects.
        host_view: usize, // *const NSView
        /// Remote-command handlers, registered while AirPlay plays.
        remote: RefCell<Option<RemoteCommands>>,
        /// A play or pause waiting for the TV to show it.
        pending: RefCell<Option<(bool, Instant)>>,
        /// The seek in flight: its number, target and start. While it runs
        /// the status reports the target, not the old position.
        seek: RefCell<SeekState>,
        /// What was last logged and published, to skip repeats.
        published: RefCell<Published>,
        /// Whether the TV should show the title's captions, and the item it
        /// was last applied to.
        captions: RefCell<CaptionChoice>,
    }

    #[derive(Default)]
    struct CaptionChoice {
        /// The subtitle rendition to show, by its place in the master.
        want: Option<usize>,
        /// `(item, choice)` last applied; a new item applies again.
        applied: Option<(usize, Option<usize>)>,
    }

    #[derive(Default)]
    struct SeekState {
        generation: u64,
        target: Option<(f64, Instant)>,
    }

    #[derive(Default)]
    struct Published {
        diagnosis_key: String,
        now_playing: Option<(NowPlayingMark, Instant)>,
        available: Option<bool>,
    }

    /// A seek the TV hasn't finished after this long is given up on (the
    /// status shows the real position again).
    /// A far seek on a film waits for the proxy to cut the first segment
    /// there from the provider (about 5 s seen on a real provider).
    const SEEK_GIVE_UP: Duration = Duration::from_secs(15);

    // SAFETY: the pointers are only dereferenced inside `run_on_main_thread`
    // closures (i.e. on the main thread). The struct itself carries no thread
    // affinity beyond that discipline.
    unsafe impl Send for AirPlayInner {}

    impl AirPlayInner {
        fn player(&self) -> &AVPlayer {
            // SAFETY: `player` was set from a leaked `Retained<AVPlayer>` in
            // `install`; valid for the app lifetime. Called on the main thread.
            unsafe { &*(self.player.get() as *const AVPlayer) }
        }
        fn detector(&self) -> &AVRouteDetector {
            // SAFETY: see `player`.
            unsafe { &*(self.detector as *const AVRouteDetector) }
        }
        fn picker(&self) -> &AVRoutePickerView {
            // SAFETY: see `player`.
            unsafe { &*(self.picker as *const AVRoutePickerView) }
        }
        fn host_view(&self) -> &NSView {
            // SAFETY: see `player`.
            unsafe { &*(self.host_view as *const NSView) }
        }

        /// Load `url` into the player at `position_sec`, muted, and start
        /// playing when `autoplay`. Muted so that if no external route is
        /// actually selected we don't double up audio with the still-playing
        /// mpv session; the frontend unmutes once `engaged` is confirmed.
        /// Without `autoplay` the item is prepared while the device list is
        /// open, so a picked TV takes it over as soon as it connects.
        fn load(&self, url: &str, position_sec: f64, autoplay: bool, mtm: MainThreadMarker) {
            // A new item gets the caption choice applied again (its address
            // may be the last one's).
            self.captions.borrow_mut().applied = None;
            self.allow_external();
            // SAFETY: standard AVFoundation calls on the main thread; all
            // arguments outlive the calls.
            unsafe {
                let ns = NSString::from_str(url);
                let Some(nsurl) = NSURL::URLWithString(&ns) else {
                    return;
                };
                let item = AVPlayerItem::playerItemWithURL(&nsurl, mtm);
                let player = self.player();
                player.setMuted(true);
                player.replaceCurrentItemWithPlayerItem(Some(&item));
                if position_sec > 0.0 {
                    player.seekToTime(CMTime::with_seconds(position_sec, TIMESCALE));
                }
                if autoplay {
                    player.play();
                }
            }
        }

        /// Play or pause, as asked; the TV's confirmation is logged.
        fn set_paused(&self, paused: bool) {
            // SAFETY: main-thread AVPlayer calls.
            unsafe {
                if paused {
                    self.player().pause();
                } else {
                    self.player().play();
                }
            }
            *self.pending.borrow_mut() = Some((paused, Instant::now()));
        }

        /// Seek to `position_sec`. The status reports the target until
        /// AVFoundation says the seek finished; a newer seek supersedes it.
        fn seek_to(&self, position_sec: f64, engine: &Arc<AirPlayEngine>, app: &AppHandle) {
            let target = position_sec.max(0.0);
            let generation = {
                let mut seek = self.seek.borrow_mut();
                seek.generation += 1;
                seek.target = Some((target, Instant::now()));
                seek.generation
            };
            let engine = engine.clone();
            let app = app.clone();
            // The handler may run on any queue, even inside this call, so it
            // only queues the follow-up on the main thread from a task.
            let done = RcBlock::new(move |finished: Bool| {
                let engine = engine.clone();
                let app = app.clone();
                let finished = finished.as_bool();
                tauri::async_runtime::spawn(async move {
                    let app2 = app.clone();
                    let _ = app.run_on_main_thread(move || {
                        let Ok(guard) = engine.inner.lock() else {
                            return;
                        };
                        if let Some(inner) = guard.as_ref() {
                            inner.finish_seek(generation, finished, &engine, &app2);
                        }
                    });
                });
            });
            // SAFETY: main-thread seek; the block is 'static and Send-safe
            // (it only holds Arc/AppHandle clones).
            unsafe {
                self.player()
                    .seekToTime_completionHandler(CMTime::with_seconds(target, TIMESCALE), &done);
            }
        }

        fn finish_seek(
            &self,
            generation: u64,
            finished: bool,
            engine: &Arc<AirPlayEngine>,
            app: &AppHandle,
        ) {
            {
                let mut seek = self.seek.borrow_mut();
                if seek.generation != generation {
                    return; // A newer seek owns the status.
                }
                if let Some((target, since)) = seek.target.take() {
                    let ms = since.elapsed().as_millis() as u64;
                    if finished {
                        tracing::info!(target, ms, "airplay: seek confirmed");
                    } else {
                        tracing::warn!(target, ms, "airplay: seek interrupted");
                    }
                }
            }
            self.publish(engine, app);
        }

        /// Stop the TV and end its AirPlay session. An emptied player keeps
        /// the TV's route (the TV stays on Nova's AirPlay screen, and the
        /// player goes back to it when the list opens), so the player that
        /// had the TV is released and a fresh one takes its place: the next
        /// title is sent once a TV is picked again.
        fn clear(&self) {
            // Its remote commands hold the old player.
            self.remote.borrow_mut().take();
            *self.captions.borrow_mut() = CaptionChoice::default();
            *self.pending.borrow_mut() = None;
            self.seek.borrow_mut().target = None;
            // SAFETY: main-thread AVPlayer teardown; `clear` runs on the main
            // thread (see `disengage` and `release_for_exit`).
            unsafe {
                let old = self.player();
                old.pause();
                old.replaceCurrentItemWithPlayerItem(None);
                old.setAllowsExternalPlayback(false);
                if let Some(mtm) = MainThreadMarker::new() {
                    let fresh = new_player(mtm);
                    self.picker().setPlayer(Some(&fresh));
                    let old_ptr = self.player.replace(Retained::as_ptr(&fresh) as usize);
                    std::mem::forget(fresh);
                    // The reference `install` (or the last `clear`) leaked.
                    drop(Retained::from_raw(old_ptr as *mut AVPlayer));
                }
            }
            tracing::info!("airplay: TV released");
        }

        /// Let the player use the chosen AirPlay route again.
        fn allow_external(&self) {
            // SAFETY: main-thread AVPlayer setter.
            unsafe {
                let player = self.player();
                if !player.allowsExternalPlayback() {
                    player.setAllowsExternalPlayback(true);
                }
            }
        }

        /// Show the title's captions on the TV, or none. Applied now if the
        /// item is ready, else by the status tick once it is.
        fn set_captions(&self, track: Option<usize>) {
            self.captions.borrow_mut().want = track;
            self.apply_captions();
        }

        /// Make the TV fetch the shown captions again (their style changed):
        /// clear the selection now, and the next status tick selects it
        /// again, so the TV drops what it loaded ahead.
        fn reload_captions(&self) {
            // SAFETY: main-thread reads and a media selection on the current
            // item, which outlives the calls.
            unsafe {
                let Some(item) = self.player().currentItem() else {
                    return;
                };
                if item.status() != AVPlayerItemStatus::ReadyToPlay
                    || self.captions.borrow().want.is_none()
                {
                    return;
                }
                let Some(legible) = AVMediaCharacteristicLegible else {
                    return;
                };
                #[allow(deprecated)]
                let Some(group) = item
                    .asset()
                    .mediaSelectionGroupForMediaCharacteristic(legible)
                else {
                    return;
                };
                item.selectMediaOption_inMediaSelectionGroup(None, &group);
                self.captions.borrow_mut().applied = Some((Retained::as_ptr(&item) as usize, None));
                tracing::info!("airplay: captions reloaded");
            }
        }

        /// Select the item's subtitle rendition (or none) when it differs
        /// from what was applied to this item.
        fn apply_captions(&self) {
            // SAFETY: main-thread reads and a media selection on the current
            // item, which outlives the calls.
            unsafe {
                let Some(item) = self.player().currentItem() else {
                    return;
                };
                if item.status() != AVPlayerItemStatus::ReadyToPlay {
                    return;
                }
                let key = Retained::as_ptr(&item) as usize;
                let want = self.captions.borrow().want;
                if self.captions.borrow().applied == Some((key, want)) {
                    return;
                }
                let Some(legible) = AVMediaCharacteristicLegible else {
                    return;
                };
                // The item is ready, so its asset's selection groups are
                // loaded and the synchronous read doesn't block.
                #[allow(deprecated)]
                let group = item
                    .asset()
                    .mediaSelectionGroupForMediaCharacteristic(legible);
                let option = group.as_ref().zip(want).and_then(|(group, i)| {
                    let options = group.options();
                    (i < options.count()).then(|| options.objectAtIndex(i))
                });
                let Some(group) = &group else {
                    // Not loaded yet, or a stream without captions (live):
                    // looked at again on the next tick.
                    return;
                };
                item.selectMediaOption_inMediaSelectionGroup(option.as_deref(), group);
                tracing::info!(
                    track = ?want,
                    name = %option.as_ref().map(|o| o.displayName().to_string()).unwrap_or_default(),
                    "airplay: captions {}",
                    if option.is_some() { "shown" } else { "hidden" }
                );
                self.captions.borrow_mut().applied = Some((key, want));
            }
        }

        fn set_muted(&self, muted: bool) {
            // SAFETY: main-thread setter.
            unsafe { self.player().setMuted(muted) }
        }

        /// Open the system AirPlay list from the button at `rect` (CSS px,
        /// window-relative). False when the picker's button wasn't found; the
        /// picker is then left visible over `rect` to be clicked directly.
        fn open_picker(&self, rect: VideoRect) -> bool {
            self.allow_external();
            let picker = self.picker();
            let view: &NSView = picker;
            let host = self.host_view();
            let frame = css_rect_to_view_frame(rect, host.bounds(), host.isFlipped());
            view.setFrame(frame);
            // The list anchors to the picker, which stays invisible: the
            // player's button is the only one on screen.
            view.setAlphaValue(0.0);
            picker.setHidden(false);
            match inner_button(view) {
                Some(button) => {
                    // SAFETY: `performClick:` is NSControl API; `button` is
                    // an NSButton in the live picker, on the main thread.
                    unsafe {
                        let _: () =
                            msg_send![&*button, performClick: std::ptr::null::<AnyObject>()];
                    }
                    true
                }
                None => {
                    tracing::warn!(
                        tree = %describe_views(view),
                        "AirPlay picker has no inner button; showing it instead"
                    );
                    view.setAlphaValue(1.0);
                    false
                }
            }
        }

        fn close_picker(&self) {
            hide_picker(self.picker());
        }

        /// What AVFoundation says about the route and item, for the log:
        /// route, playback state and why it waits, item status, its error
        /// and the last error-log entry. No URLs (they carry link tokens).
        fn diagnose(&self) -> String {
            // SAFETY: main-thread reads; the dynamic selectors are public
            // AVPlayer/AVPlayerItem API.
            unsafe {
                let player = self.player();
                let tcs = match player.timeControlStatus() {
                    AVPlayerTimeControlStatus::Paused => "paused",
                    AVPlayerTimeControlStatus::Playing => "playing",
                    _ => "waiting",
                };
                let waiting: Option<Retained<NSString>> = msg_send![player, reasonForWaitingToPlay];
                let mut note = format!(
                    "external={} player={tcs}",
                    player.isExternalPlaybackActive()
                );
                if let Some(reason) = waiting {
                    note.push_str(&format!(" waiting_for={reason}"));
                }
                match player.currentItem() {
                    None => note.push_str(" item=none"),
                    Some(item) => {
                        let status = match item.status() {
                            AVPlayerItemStatus::ReadyToPlay => "ready",
                            AVPlayerItemStatus::Failed => "failed",
                            _ => "unknown",
                        };
                        note.push_str(&format!(" item={status}"));
                        if let Some(error) = item_error(&item) {
                            note.push_str(&format!(" error=\"{error}\""));
                        }
                        if let Some(entry) = last_error_log(&item) {
                            note.push_str(&format!(" last_log_error=\"{entry}\""));
                        }
                    }
                }
                nova_core::redact_urls(&note)
            }
        }

        /// Remote commands and Now Playing follow the route: on while AirPlay
        /// plays, off otherwise.
        fn sync_remote(&self, status: &AirPlayStatus, title: &str) {
            let mut remote = self.remote.borrow_mut();
            if !status.engaged {
                remote.take();
                return;
            }
            if remote.is_none() {
                let player = self.player.get();
                *remote = RemoteCommands::register(move |action| {
                    // SAFETY: MediaPlayer delivers commands on the main
                    // thread; the commands are dropped before this player
                    // is released (`clear`).
                    let player = unsafe { &*(player as *const AVPlayer) };
                    act_on(player, action);
                });
            }
            let Some(remote) = remote.as_ref() else {
                return;
            };
            let mark = NowPlayingMark {
                title: title.to_string(),
                paused: status.paused,
                duration_sec: status.duration_sec,
                position_sec: status.position_sec,
            };
            let mut published = self.published.borrow_mut();
            let due = match published.now_playing.as_ref() {
                None => true,
                Some((last, at)) => now_playing_due(Some(last), &mark, at.elapsed().as_secs_f64()),
            };
            if due {
                remote.update(&NowPlaying {
                    title,
                    elapsed_sec: status.position_sec,
                    duration_sec: status.duration_sec,
                    playing: !status.paused,
                });
                published.now_playing = Some((mark, Instant::now()));
            }
        }

        /// The cheap part of the state that decides whether to log a new
        /// diagnosis: route, playback state and item status.
        fn diagnosis_key(&self) -> String {
            // SAFETY: main-thread property reads.
            unsafe {
                let player = self.player();
                let item = player.currentItem().map(|i| i.status().0).unwrap_or(-1);
                format!(
                    "{}|{}|{}",
                    player.isExternalPlaybackActive(),
                    player.timeControlStatus().0,
                    item
                )
            }
        }

        /// Read the state and send it to the page: logs changes, confirms
        /// pending commands, keeps Now Playing in step. Main thread only.
        fn publish(&self, engine: &Arc<AirPlayEngine>, app: &AppHandle) {
            self.apply_captions();
            let status = self.snapshot();
            let title = engine.title.lock().map(|t| t.clone()).unwrap_or_default();
            self.sync_remote(&status, &title);

            if status.active || status.engaged {
                let key = self.diagnosis_key();
                let changed = {
                    let mut published = self.published.borrow_mut();
                    let changed = published.diagnosis_key != key;
                    if changed {
                        published.diagnosis_key = key;
                    }
                    changed
                };
                if changed {
                    tracing::info!("airplay: {}", self.diagnose());
                }
            }

            let pending = *self.pending.borrow();
            if let Some((want_paused, since)) = pending {
                let ms = since.elapsed().as_millis() as u64;
                let what = if want_paused { "pause" } else { "play" };
                match confirmation(want_paused, &status, since.elapsed()) {
                    Confirmation::Waiting => {}
                    Confirmation::Confirmed => {
                        tracing::info!(ms, "airplay: {what} confirmed");
                        self.pending.borrow_mut().take();
                    }
                    Confirmation::TimedOut => {
                        tracing::warn!(ms, "airplay: {what} not confirmed by the player");
                        self.pending.borrow_mut().take();
                    }
                }
            }

            if let Ok(mut latest) = engine.latest.lock() {
                *latest = status.clone();
            }

            // Idle with nothing reachable: only a change is worth sending.
            if !status.active {
                let mut published = self.published.borrow_mut();
                if published.available == Some(status.available) {
                    return;
                }
                published.available = Some(status.available);
            } else {
                self.published.borrow_mut().available = Some(status.available);
            }
            let _ = app.emit("airplay:status", status);
        }

        fn snapshot(&self) -> AirPlayStatus {
            // SAFETY: main-thread reads of AVPlayer/AVPlayerItem state.
            unsafe {
                let player = self.player();
                let available = self.detector().multipleRoutesDetected();
                let engaged = player.isExternalPlaybackActive();
                let muted = player.isMuted();
                let volume = player.volume() as f64;
                let item = player.currentItem();
                let active = item.is_some();
                let tcs = player.timeControlStatus();
                let paused = tcs == AVPlayerTimeControlStatus::Paused;

                let buffering = tcs == AVPlayerTimeControlStatus::WaitingToPlayAtSpecifiedRate;
                let playing_locally = !engaged
                    && tcs == AVPlayerTimeControlStatus::Playing
                    && item
                        .as_deref()
                        .is_some_and(|item| item.status() == AVPlayerItemStatus::ReadyToPlay);

                // During AirPlay the seek completion handler may never run
                // (seen on an Apple TV: only a seek before playback started
                // got one), so a seek also counts as done once the player's
                // own time is there.
                let player_sec = finite_seconds(player.currentTime().seconds());
                let position_sec = {
                    let mut seek = self.seek.borrow_mut();
                    match seek.target {
                        Some((target, since)) => {
                            let elapsed = since.elapsed();
                            if seek_arrived(target, player_sec, elapsed.as_secs_f64(), paused) {
                                tracing::info!(
                                    target,
                                    at = player_sec,
                                    ms = elapsed.as_millis() as u64,
                                    "airplay: seek confirmed (player time)"
                                );
                                seek.target = None;
                                player_sec
                            } else if elapsed > SEEK_GIVE_UP {
                                tracing::warn!(
                                    target,
                                    at = player_sec,
                                    "airplay: seek not finished, showing the player's time"
                                );
                                seek.target = None;
                                player_sec
                            } else {
                                target
                            }
                        }
                        None => player_sec,
                    }
                };
                let seeking = self.seek.borrow().target.is_some();
                let (duration_sec, error) = match item.as_deref() {
                    Some(item) => {
                        let dur = finite_seconds(item.duration().seconds());
                        let dur = if dur > 0.0 { Some(dur) } else { None };
                        let err = if item.status() == AVPlayerItemStatus::Failed {
                            Some(match item_error(item) {
                                Some(reason) => {
                                    format!("AirPlay couldn't play this title: {reason}")
                                }
                                None => "AirPlay couldn't play this title".to_string(),
                            })
                        } else {
                            None
                        };
                        (dur, err)
                    }
                    None => (None, None),
                };

                AirPlayStatus {
                    available,
                    engaged,
                    active,
                    playing_locally,
                    buffering,
                    seeking,
                    position_sec,
                    duration_sec,
                    paused,
                    volume,
                    muted,
                    error,
                }
            }
        }
    }

    fn finite_seconds(v: f64) -> f64 {
        if v.is_finite() && v > 0.0 {
            v
        } else {
            0.0
        }
    }

    /// Convert a CSS-pixel rect (window-relative, y-down from the top-left) into
    /// an NSView frame in the host view's coordinate space. When the host view
    /// is flipped (WKWebView is), CSS y maps directly; otherwise invert.
    /// Apply a remote command to the AirPlay player (main thread).
    fn act_on(player: &AVPlayer, action: RemoteAction) {
        tracing::info!(?action, "airplay: remote command");
        // SAFETY: main-thread AVPlayer calls.
        unsafe {
            match action {
                RemoteAction::Play => player.play(),
                RemoteAction::Pause => player.pause(),
                RemoteAction::Toggle => {
                    if player.timeControlStatus() == AVPlayerTimeControlStatus::Paused {
                        player.play();
                    } else {
                        player.pause();
                    }
                }
                RemoteAction::Skip(delta) => {
                    let at = finite_seconds(player.currentTime().seconds());
                    player.seekToTime(CMTime::with_seconds((at + delta).max(0.0), TIMESCALE));
                }
                RemoteAction::Seek(position) => {
                    player.seekToTime(CMTime::with_seconds(position.max(0.0), TIMESCALE));
                }
            }
        }
    }

    /// The item's error, with the underlying reason when there is one.
    unsafe fn item_error(item: &AVPlayerItem) -> Option<String> {
        let error: Option<Retained<AnyObject>> = msg_send![item, error];
        let error = error?;
        let description: Retained<NSString> = msg_send![&*error, localizedDescription];
        let mut text = description.to_string();
        let reason: Option<Retained<NSString>> = msg_send![&*error, localizedFailureReason];
        if let Some(reason) = reason {
            text.push_str(&format!(" ({reason})"));
        }
        let code: isize = msg_send![&*error, code];
        text.push_str(&format!(" [code {code}]"));
        Some(text)
    }

    /// The last entry of the item's error log: HTTP status, domain, comment.
    unsafe fn last_error_log(item: &AVPlayerItem) -> Option<String> {
        let log: Option<Retained<AnyObject>> = msg_send![item, errorLog];
        let log = log?;
        let events: Retained<AnyObject> = msg_send![&*log, events];
        let count: usize = msg_send![&*events, count];
        if count == 0 {
            return None;
        }
        let last: Retained<AnyObject> = msg_send![&*events, lastObject];
        let status: isize = msg_send![&*last, errorStatusCode];
        let domain: Retained<NSString> = msg_send![&*last, errorDomain];
        let comment: Option<Retained<NSString>> = msg_send![&*last, errorComment];
        Some(match comment {
            Some(comment) => format!("{domain} {status}: {comment}"),
            None => format!("{domain} {status}"),
        })
    }

    fn hide_picker(picker: &AVRoutePickerView) {
        picker.setHidden(true);
        let view: &NSView = picker;
        view.setAlphaValue(0.0);
    }

    /// The picker's button (an `NSButton` somewhere among its subviews).
    fn inner_button(view: &NSView) -> Option<Retained<NSView>> {
        let class = AnyClass::get(c"NSButton")?;
        for sub in view.subviews().iter() {
            if sub.isKindOfClass(class) {
                return Some(sub);
            }
            if let Some(found) = inner_button(&sub) {
                return Some(found);
            }
        }
        None
    }

    /// Class names of a view tree, for the log when the button is missing.
    fn describe_views(view: &NSView) -> String {
        let children: Vec<String> = view.subviews().iter().map(|s| describe_views(&s)).collect();
        let name = view.class().name().to_string_lossy().into_owned();
        if children.is_empty() {
            name
        } else {
            format!("{name}[{}]", children.join(", "))
        }
    }

    fn css_rect_to_view_frame(rect: VideoRect, parent: NSRect, flipped: bool) -> NSRect {
        let origin_y = if flipped {
            rect.y
        } else {
            parent.size.height - rect.y - rect.height
        };
        NSRect::new(
            NSPoint::new(rect.x, origin_y),
            NSSize::new(rect.width, rect.height),
        )
    }

    // -- Route picker delegate ------------------------------------------------
    //
    // We can't observe "device selected" directly. `didEndPresentingRoutes`
    // fires when the user finishes interacting with the system picker; the
    // frontend treats it as "attempt to engage" and confirms via the polled
    // `engaged` flag (reverting if external playback never activated).

    struct DelegateIvars {
        app: AppHandle,
    }

    define_class!(
        #[unsafe(super(NSObject))]
        #[name = "NovaRoutePickerDelegate"]
        #[ivars = DelegateIvars]
        struct RoutePickerDelegate;

        unsafe impl NSObjectProtocol for RoutePickerDelegate {}

        unsafe impl AVRoutePickerViewDelegate for RoutePickerDelegate {
            #[unsafe(method(routePickerViewDidEndPresentingRoutes:))]
            fn did_end_presenting_routes(&self, picker: &AVRoutePickerView) {
                hide_picker(picker);
                let _ = self.ivars().app.emit("airplay:picker-closed", ());
            }
        }
    );

    impl RoutePickerDelegate {
        fn new(app: AppHandle) -> Retained<Self> {
            let this = Self::alloc().set_ivars(DelegateIvars { app });
            // SAFETY: standard NSObject init.
            unsafe { msg_send![super(this), init] }
        }
    }

    /// Install the route picker into the window's webview. The `with_webview`
    /// callback runs on the main thread and hands us the live `WKWebView`
    /// pointer, which is an `NSView` subclass we use as the overlay host.
    pub fn install_picker<R: tauri::Runtime>(
        window: &tauri::WebviewWindow<R>,
        engine: &Arc<AirPlayEngine>,
        app: &AppHandle,
    ) {
        let engine = engine.clone();
        let app = app.clone();
        let _ = window.with_webview(move |webview| {
            // SAFETY: Tauri runs this on the main thread and hands us a live
            // WKWebView pointer; WKWebView is an NSView subclass.
            unsafe {
                let wk_ptr = webview.inner();
                if wk_ptr.is_null() {
                    tracing::warn!("AirPlay: null webview pointer; skipping install");
                    return;
                }
                // Prefer the window's contentView as the overlay host: it is a
                // sibling *above* the WKWebView, which renders reliably on top
                // of out-of-process web content (subviews of the WKWebView
                // itself can be hidden by its remote compositing).
                let window_ptr = webview.ns_window();
                if !window_ptr.is_null() {
                    let ns_window: &NSWindow = &*window_ptr.cast::<NSWindow>();
                    if let Some(content) = ns_window.contentView() {
                        install(&engine, &content, &app);
                        return;
                    }
                }
                let host: &NSView = &*wk_ptr.cast::<NSView>();
                install(&engine, host, &app);
            }
        });
    }

    /// Create the AVFoundation objects, bind the route picker to the player,
    /// add it as an overlay subview, and start the status poll loop. Runs on
    /// the main thread (Tauri's `with_webview` callback guarantees this).
    pub fn install(engine: &Arc<AirPlayEngine>, host_view: &NSView, app: &AppHandle) {
        let Some(mtm) = MainThreadMarker::new() else {
            tracing::warn!("AirPlay install not on main thread; skipping");
            return;
        };

        // SAFETY: all calls below run on the main thread with valid args.
        unsafe {
            let player = new_player(mtm);
            player.setAllowsExternalPlayback(true);

            let detector = AVRouteDetector::new();
            detector.setRouteDetectionEnabled(true);

            let picker = AVRoutePickerView::new(mtm);
            picker.setPlayer(Some(&player));
            picker.setPrioritizesVideoDevices(true);
            // White glyph so it reads on the dark control bar; system blue when
            // a route is active.
            let white = NSColor::whiteColor();
            picker.setRoutePickerButtonColor_forState(
                Some(&white),
                AVRoutePickerViewButtonState::Normal,
            );
            picker.setHidden(true);
            let delegate = RoutePickerDelegate::new(app.clone());
            picker.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));

            let picker_view: &NSView = &picker;
            host_view.addSubview(picker_view);

            // Leak the Retained values: these objects live for the app's
            // lifetime. The picker is also retained by its superview and the
            // delegate by the picker, but we forget explicit handles so the
            // raw pointers we store below stay valid.
            let player_ptr = Retained::as_ptr(&player) as usize;
            let detector_ptr = Retained::as_ptr(&detector) as usize;
            let picker_ptr = Retained::as_ptr(&picker) as usize;
            std::mem::forget(player);
            std::mem::forget(detector);
            std::mem::forget(picker);
            std::mem::forget(delegate);

            if let Ok(mut guard) = engine.inner.lock() {
                *guard = Some(AirPlayInner {
                    player: std::cell::Cell::new(player_ptr),
                    detector: detector_ptr,
                    picker: picker_ptr,
                    host_view: host_view as *const NSView as usize,
                    remote: RefCell::new(None),
                    pending: RefCell::new(None),
                    seek: RefCell::new(SeekState::default()),
                    published: RefCell::new(Published::default()),
                    captions: RefCell::new(CaptionChoice::default()),
                });
            }
        }

        spawn_status_loop(engine.clone(), app.clone());
    }

    /// A player for the TV: it plays there while a route is chosen.
    fn new_player(mtm: MainThreadMarker) -> Retained<AVPlayer> {
        // SAFETY: main-thread AVPlayer setup.
        unsafe {
            let player = AVPlayer::new(mtm);
            player.setUsesExternalPlaybackWhileExternalScreenIsActive(true);
            player
        }
    }

    /// Publish `airplay:status` every 250 ms. Each tick is a few property
    /// reads on the main thread (see `publish`); an idle app with no route
    /// sends nothing.
    fn spawn_status_loop(engine: Arc<AirPlayEngine>, app: AppHandle) {
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_millis(250)).await;
                let engine = engine.clone();
                let app2 = app.clone();
                let res = app.run_on_main_thread(move || {
                    let Ok(guard) = engine.inner.lock() else {
                        return;
                    };
                    if let Some(inner) = guard.as_ref() {
                        inner.publish(&engine, &app2);
                    }
                });
                if res.is_err() {
                    // App is shutting down (main thread gone) — stop polling.
                    break;
                }
            }
        });
    }

    // -- Operations dispatched from commands ----------------------------------

    fn with_main<F>(engine: &Arc<AirPlayEngine>, app: &AppHandle, f: F)
    where
        F: FnOnce(&AirPlayInner) + Send + 'static,
    {
        let engine = engine.clone();
        let _ = app.run_on_main_thread(move || {
            if let Ok(guard) = engine.inner.lock() {
                if let Some(inner) = guard.as_ref() {
                    f(inner);
                }
            }
        });
    }

    /// Open the AirPlay list from the button at `rect`; `airplay:picker-
    /// unavailable` tells the player when it needs a direct click instead.
    pub fn open_picker(engine: &Arc<AirPlayEngine>, app: &AppHandle, rect: VideoRect) {
        let app2 = app.clone();
        with_main(engine, app, move |inner| {
            if !inner.open_picker(rect) {
                let _ = app2.emit("airplay:picker-unavailable", ());
            }
        });
    }

    pub fn close_picker(engine: &Arc<AirPlayEngine>, app: &AppHandle) {
        with_main(engine, app, |inner| inner.close_picker());
    }

    pub fn engage(
        engine: &Arc<AirPlayEngine>,
        app: &AppHandle,
        url: String,
        position_sec: f64,
        title: String,
        autoplay: bool,
    ) {
        if let Ok(mut current) = engine.title.lock() {
            *current = title;
        }
        with_main(engine, app, move |inner| {
            if let Some(mtm) = MainThreadMarker::new() {
                inner.load(&url, position_sec, autoplay, mtm);
            }
        });
    }

    /// Play or pause, then publish the new state at once.
    pub fn set_paused(engine: &Arc<AirPlayEngine>, app: &AppHandle, paused: bool) {
        let (engine2, app2) = (engine.clone(), app.clone());
        with_main(engine, app, move |inner| {
            inner.set_paused(paused);
            inner.publish(&engine2, &app2);
        });
    }

    pub fn disengage(engine: &Arc<AirPlayEngine>, app: &AppHandle) {
        with_main(engine, app, |inner| inner.clear());
    }

    /// Stop the TV while the app quits. On the main thread (the app's exit
    /// event) it runs at once: a queued call would never run.
    pub fn release_for_exit(engine: &Arc<AirPlayEngine>, app: &AppHandle) {
        if MainThreadMarker::new().is_none() {
            return disengage(engine, app);
        }
        if let Ok(guard) = engine.inner.lock() {
            if let Some(inner) = guard.as_ref() {
                inner.clear();
            }
        }
    }

    /// Seek, then publish the target at once.
    pub fn seek_absolute(engine: &Arc<AirPlayEngine>, app: &AppHandle, position_sec: f64) {
        let (engine2, app2) = (engine.clone(), app.clone());
        with_main(engine, app, move |inner| {
            inner.seek_to(position_sec, &engine2, &app2);
            inner.publish(&engine2, &app2);
        });
    }

    /// Show the title's captions on the TV, or hide them.
    pub fn set_captions(engine: &Arc<AirPlayEngine>, app: &AppHandle, track: Option<usize>) {
        with_main(engine, app, move |inner| inner.set_captions(track));
    }

    pub fn reload_captions(engine: &Arc<AirPlayEngine>, app: &AppHandle) {
        with_main(engine, app, |inner| inner.reload_captions());
    }

    pub fn set_muted(engine: &Arc<AirPlayEngine>, app: &AppHandle, muted: bool) {
        let (engine2, app2) = (engine.clone(), app.clone());
        with_main(engine, app, move |inner| {
            inner.set_muted(muted);
            inner.publish(&engine2, &app2);
        });
    }

    /// Whether an AirPlay engine was installed (always true on macOS once
    /// `install` ran; the helper exists so the non-macOS stub can return false).
    pub fn is_installed(engine: &Arc<AirPlayEngine>) -> bool {
        engine.inner.lock().map(|g| g.is_some()).unwrap_or(false)
    }
}

// -- Cross-platform façade ---------------------------------------------------
//
// Commands call these regardless of platform. On macOS they forward to `imp`;
// elsewhere they are no-ops.

use std::sync::Arc;

#[cfg(target_os = "macos")]
pub use imp::install_picker;

impl AirPlayEngine {
    pub fn open_picker(
        self: &Arc<Self>,
        _app: &tauri::AppHandle,
        _rect: nova_mpv_player::VideoRect,
    ) {
        #[cfg(target_os = "macos")]
        imp::open_picker(self, _app, _rect);
    }

    pub fn close_picker(self: &Arc<Self>, _app: &tauri::AppHandle) {
        #[cfg(target_os = "macos")]
        imp::close_picker(self, _app);
    }

    pub fn engage(
        self: &Arc<Self>,
        _app: &tauri::AppHandle,
        _url: String,
        _position_sec: f64,
        _title: String,
        _autoplay: bool,
    ) {
        #[cfg(target_os = "macos")]
        imp::engage(self, _app, _url, _position_sec, _title, _autoplay);
    }

    pub fn set_paused(self: &Arc<Self>, _app: &tauri::AppHandle, _paused: bool) {
        #[cfg(target_os = "macos")]
        imp::set_paused(self, _app, _paused);
    }

    pub fn disengage(self: &Arc<Self>, _app: &tauri::AppHandle) {
        #[cfg(target_os = "macos")]
        imp::disengage(self, _app);
    }

    /// Stop the TV as the app quits (call from the exit event).
    pub fn release_for_exit(self: &Arc<Self>, _app: &tauri::AppHandle) {
        #[cfg(target_os = "macos")]
        imp::release_for_exit(self, _app);
    }

    pub fn seek_absolute(self: &Arc<Self>, _app: &tauri::AppHandle, _position_sec: f64) {
        #[cfg(target_os = "macos")]
        imp::seek_absolute(self, _app, _position_sec);
    }

    pub fn set_muted(self: &Arc<Self>, _app: &tauri::AppHandle, _muted: bool) {
        #[cfg(target_os = "macos")]
        imp::set_muted(self, _app, _muted);
    }

    /// Show the title's captions on the TV (its subtitle rendition), or none.
    pub fn set_captions(self: &Arc<Self>, _app: &tauri::AppHandle, _track: Option<usize>) {
        #[cfg(target_os = "macos")]
        imp::set_captions(self, _app, _track);
    }

    /// Make the TV fetch its captions again, as after a style change.
    pub fn reload_captions(self: &Arc<Self>, _app: &tauri::AppHandle) {
        #[cfg(target_os = "macos")]
        imp::reload_captions(self, _app);
    }

    pub fn is_installed(self: &Arc<Self>) -> bool {
        #[cfg(target_os = "macos")]
        {
            imp::is_installed(self)
        }
        #[cfg(not(target_os = "macos"))]
        {
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn mark(paused: bool, position_sec: f64) -> NowPlayingMark {
        NowPlayingMark {
            title: "Fixture film".into(),
            paused,
            duration_sec: Some(600.0),
            position_sec,
        }
    }

    #[test]
    fn now_playing_is_published_only_on_real_changes() {
        // First publish.
        assert!(now_playing_due(None, &mark(false, 10.0), 0.0));
        // Playing on: the system extrapolates, nothing to send.
        assert!(!now_playing_due(
            Some(&mark(false, 10.0)),
            &mark(false, 11.0),
            1.0
        ));
        // Paused, resumed, or a seek: send.
        assert!(now_playing_due(
            Some(&mark(false, 10.0)),
            &mark(true, 10.2),
            0.2
        ));
        assert!(now_playing_due(
            Some(&mark(false, 10.0)),
            &mark(false, 70.0),
            1.0
        ));
        // Paused and still: nothing.
        assert!(!now_playing_due(
            Some(&mark(true, 10.0)),
            &mark(true, 10.0),
            5.0
        ));
        // A new title.
        let mut next = mark(false, 0.0);
        next.title = "Next episode".into();
        assert!(now_playing_due(Some(&mark(false, 0.0)), &next, 0.0));
    }

    #[test]
    fn a_seek_counts_as_done_when_the_player_time_is_there() {
        // Still at the old place: not yet.
        assert!(!seek_arrived(300.0, 40.0, 1.0, false));
        // Landed on a keyframe just before the target.
        assert!(seek_arrived(300.0, 298.6, 0.5, false));
        // Landed and played on for 4 s.
        assert!(seek_arrived(300.0, 304.0, 4.0, false));
        // Paused: no playing on.
        assert!(!seek_arrived(300.0, 304.0, 4.0, true));
        // Back 10 s from 125: arrives at 115.
        assert!(seek_arrived(115.0, 115.3, 0.4, false));
        assert!(!seek_arrived(115.0, 125.5, 0.4, false));
    }

    #[test]
    fn play_and_pause_are_confirmed_or_timed_out() {
        let paused = AirPlayStatus {
            paused: true,
            ..Default::default()
        };
        let playing = AirPlayStatus::default();
        let waiting = AirPlayStatus {
            buffering: true,
            ..Default::default()
        };
        let soon = Duration::from_millis(200);
        assert_eq!(confirmation(true, &paused, soon), Confirmation::Confirmed);
        assert_eq!(confirmation(false, &playing, soon), Confirmation::Confirmed);
        // Waiting to play counts as playing.
        assert_eq!(confirmation(false, &waiting, soon), Confirmation::Confirmed);
        assert_eq!(confirmation(true, &playing, soon), Confirmation::Waiting);
        assert_eq!(
            confirmation(true, &playing, CONFIRM_TIMEOUT),
            Confirmation::TimedOut
        );
    }
}
