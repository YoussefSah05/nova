//! Now Playing and remote commands while AirPlay plays (macOS).
//!
//! The Apple TV remote, the Mac's media keys and Control Center send play,
//! pause, skip and seek through `MPRemoteCommandCenter`; Apple's guidance is
//! that the app publishes what plays with `MPNowPlayingInfoCenter` and
//! handles those commands itself. Without handlers the presses go nowhere.
//! Handlers are registered only while AirPlay plays and removed after, so
//! local playback keeps its own behaviour.
//!
//! MediaPlayer is called through the Objective-C runtime (no extra binding
//! crate); the framework is linked here for its string constants.

use std::ptr::NonNull;

use block2::RcBlock;
use objc2::msg_send;
use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject, Bool};
use objc2_foundation::NSString;

#[link(name = "MediaPlayer", kind = "framework")]
extern "C" {
    static MPMediaItemPropertyTitle: &'static NSString;
    static MPMediaItemPropertyPlaybackDuration: &'static NSString;
    static MPNowPlayingInfoPropertyElapsedPlaybackTime: &'static NSString;
    static MPNowPlayingInfoPropertyPlaybackRate: &'static NSString;
}

/// A command from the remote, the media keys or Control Center.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum RemoteAction {
    Play,
    Pause,
    Toggle,
    /// Relative seek, in seconds (negative goes back).
    Skip(f64),
    /// Absolute position, in seconds.
    Seek(f64),
}

/// What is playing, for Now Playing.
pub struct NowPlaying<'a> {
    pub title: &'a str,
    pub elapsed_sec: f64,
    pub duration_sec: Option<f64>,
    pub playing: bool,
}

const SKIP_SECONDS: f64 = 10.0;
/// `MPRemoteCommandHandlerStatus`.
const HANDLED: isize = 0;
const FAILED: isize = 200;
/// `MPNowPlayingPlaybackState`.
const STATE_PLAYING: usize = 1;
const STATE_PAUSED: usize = 2;
const STATE_STOPPED: usize = 4;

/// Registered handlers; dropping it removes them and clears Now Playing.
pub struct RemoteCommands {
    targets: Vec<(Retained<AnyObject>, Retained<AnyObject>)>,
}

impl RemoteCommands {
    /// Route the remote commands to `act`. Runs on the main thread, where
    /// MediaPlayer delivers the commands too.
    pub fn register(act: impl Fn(RemoteAction) + Clone + 'static) -> Option<Self> {
        let center = class(c"MPRemoteCommandCenter")?;
        // SAFETY: public MediaPlayer API on the main thread.
        let center: Retained<AnyObject> = unsafe { msg_send![center, sharedCommandCenter] };
        let mut targets = Vec::new();

        let mut add = |selector: &str, handler: Box<dyn Fn(NonNull<AnyObject>) -> isize>| {
            // SAFETY: each selector names an `MPRemoteCommand` property of the
            // shared center; `addTargetWithHandler:` takes a block returning
            // `MPRemoteCommandHandlerStatus` and returns a removal token.
            unsafe {
                let command: Option<Retained<AnyObject>> = match selector {
                    "play" => msg_send![&*center, playCommand],
                    "pause" => msg_send![&*center, pauseCommand],
                    "toggle" => msg_send![&*center, togglePlayPauseCommand],
                    "forward" => msg_send![&*center, skipForwardCommand],
                    "backward" => msg_send![&*center, skipBackwardCommand],
                    "position" => msg_send![&*center, changePlaybackPositionCommand],
                    _ => None,
                };
                let Some(command) = command else { return };
                if selector == "forward" || selector == "backward" {
                    if let Some(intervals) = number_array(SKIP_SECONDS) {
                        let _: () = msg_send![&*command, setPreferredIntervals: &*intervals];
                    }
                }
                let _: () = msg_send![&*command, setEnabled: Bool::YES];
                let block = RcBlock::new(move |event: NonNull<AnyObject>| handler(event));
                let token: Option<Retained<AnyObject>> =
                    msg_send![&*command, addTargetWithHandler: &*block];
                if let Some(token) = token {
                    targets.push((command, token));
                }
            }
        };

        let simple = |action: RemoteAction| {
            let act = act.clone();
            Box::new(move |_event: NonNull<AnyObject>| {
                act(action);
                HANDLED
            }) as Box<dyn Fn(NonNull<AnyObject>) -> isize>
        };
        add("play", simple(RemoteAction::Play));
        add("pause", simple(RemoteAction::Pause));
        add("toggle", simple(RemoteAction::Toggle));
        add("forward", simple(RemoteAction::Skip(SKIP_SECONDS)));
        add("backward", simple(RemoteAction::Skip(-SKIP_SECONDS)));
        let seek = act.clone();
        add(
            "position",
            Box::new(move |event: NonNull<AnyObject>| {
                // SAFETY: the event of `changePlaybackPositionCommand` is an
                // `MPChangePlaybackPositionCommandEvent`.
                let position: f64 = unsafe { msg_send![event.as_ref(), positionTime] };
                if position.is_finite() && position >= 0.0 {
                    seek(RemoteAction::Seek(position));
                    HANDLED
                } else {
                    FAILED
                }
            }),
        );
        tracing::info!(commands = targets.len(), "airplay: remote commands on");
        Some(Self { targets })
    }

    /// Publish what plays (the TV and Control Center show it).
    pub fn update(&self, now: &NowPlaying<'_>) {
        let Some(center) = now_playing_center() else {
            return;
        };
        let Some(info) = dictionary() else {
            return;
        };
        // SAFETY: the keys are MediaPlayer's own constants; values are
        // NSString / NSNumber as the API documents.
        unsafe {
            set(
                &info,
                MPMediaItemPropertyTitle,
                &*NSString::from_str(now.title),
            );
            if let Some(n) = number(now.elapsed_sec) {
                set(&info, MPNowPlayingInfoPropertyElapsedPlaybackTime, &*n);
            }
            if let Some(n) = number(if now.playing { 1.0 } else { 0.0 }) {
                set(&info, MPNowPlayingInfoPropertyPlaybackRate, &*n);
            }
            if let Some(n) = now.duration_sec.and_then(number) {
                set(&info, MPMediaItemPropertyPlaybackDuration, &*n);
            }
            let _: () = msg_send![&*center, setNowPlayingInfo: &*info];
            let state = if now.playing {
                STATE_PLAYING
            } else {
                STATE_PAUSED
            };
            let _: () = msg_send![&*center, setPlaybackState: state];
        }
    }
}

impl Drop for RemoteCommands {
    fn drop(&mut self) {
        // SAFETY: removing the targets this value added, on the main thread.
        unsafe {
            for (command, token) in self.targets.drain(..) {
                let _: () = msg_send![&*command, removeTarget: &*token];
                let _: () = msg_send![&*command, setEnabled: Bool::NO];
            }
            if let Some(center) = now_playing_center() {
                let none: Option<&AnyObject> = None;
                let _: () = msg_send![&*center, setNowPlayingInfo: none];
                let _: () = msg_send![&*center, setPlaybackState: STATE_STOPPED];
            }
        }
        tracing::info!("airplay: remote commands off");
    }
}

fn class(name: &std::ffi::CStr) -> Option<&'static AnyClass> {
    let class = AnyClass::get(name);
    if class.is_none() {
        tracing::warn!(class = ?name, "airplay: MediaPlayer class missing");
    }
    class
}

fn now_playing_center() -> Option<Retained<AnyObject>> {
    let class = class(c"MPNowPlayingInfoCenter")?;
    // SAFETY: public MediaPlayer API.
    unsafe { msg_send![class, defaultCenter] }
}

fn dictionary() -> Option<Retained<AnyObject>> {
    let class = AnyClass::get(c"NSMutableDictionary")?;
    // SAFETY: standard Foundation constructor.
    unsafe { msg_send![class, dictionary] }
}

fn number(value: f64) -> Option<Retained<AnyObject>> {
    let class = AnyClass::get(c"NSNumber")?;
    // SAFETY: standard Foundation constructor.
    unsafe { msg_send![class, numberWithDouble: value] }
}

fn number_array(value: f64) -> Option<Retained<AnyObject>> {
    let class = AnyClass::get(c"NSArray")?;
    let n = number(value)?;
    // SAFETY: standard Foundation constructor with a live object.
    unsafe { msg_send![class, arrayWithObject: &*n] }
}

/// SAFETY: `info` is an NSMutableDictionary; `key` and `value` are live.
unsafe fn set<V: objc2::Message>(info: &AnyObject, key: &NSString, value: &V) {
    let _: () = msg_send![info, setObject: value, forKey: key];
}
