//! macOS integration for the Nova 2 interface.
//!
//! - **Window geometry:** the safe area and the camera housing ("notch") of the
//!   screen a fullscreen window is on, sent as `window:geometry` whenever the
//!   window resizes, moves screen or changes fullscreen state. The frontend
//!   turns it into `--safe-top`, `--notch-left` and `--notch-right` so nothing
//!   interactive sits under the camera.
//! - **Low Power Mode:** sent as `system:low-power` when it changes; decorative
//!   effects stop while it is on.
//! - **Native menu bar:** the standard app, edit and window menus plus Nova's
//!   View and File commands, delivered to the frontend as `menu:command`.
//!
//! `window_environment` returns the current geometry and power state, for the
//! first paint before any event arrives.

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Runtime, WebviewWindow};

use crate::ipc::ApiError;

/// Where the interface must not put content, in window points.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct WindowGeometry {
    /// Height of the band at the top that the camera housing interrupts.
    pub safe_top: f64,
    /// Width of the usable area left of the camera housing (0 = no housing).
    pub notch_left: f64,
    /// Width of the usable area right of the camera housing (0 = no housing).
    pub notch_right: f64,
    pub fullscreen: bool,
}

/// What the frontend needs before its first paint.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct WindowEnvironment {
    pub geometry: WindowGeometry,
    pub low_power: bool,
}

/// The geometry for a window on a screen with the given safe-area top inset
/// and auxiliary areas either side of the camera. Only a fullscreen window
/// that macOS lets reach into the camera band (`reaches_band`) is affected:
/// windowed ones sit below the menu bar, and by default macOS keeps
/// fullscreen content below the camera too.
pub fn geometry_from(
    screen_width: f64,
    safe_top: f64,
    left_width: f64,
    right_width: f64,
    fullscreen: bool,
    reaches_band: bool,
) -> WindowGeometry {
    let has_housing = fullscreen
        && reaches_band
        && safe_top > 0.0
        && left_width > 0.0
        && right_width > 0.0
        && left_width + right_width < screen_width;
    if !has_housing {
        return WindowGeometry {
            safe_top: 0.0,
            notch_left: 0.0,
            notch_right: 0.0,
            fullscreen,
        };
    }
    WindowGeometry {
        safe_top,
        notch_left: left_width,
        notch_right: right_width,
        fullscreen,
    }
}

#[cfg(target_os = "macos")]
fn read_geometry<R: Runtime>(window: &WebviewWindow<R>) -> WindowGeometry {
    use objc2::msg_send;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, Bool};
    use objc2_foundation::{NSEdgeInsets, NSRect};

    let fullscreen = window.is_fullscreen().unwrap_or(false);
    let flat = geometry_from(0.0, 0.0, 0.0, 0.0, fullscreen, false);
    let Ok(ns_window) = window.ns_window() else {
        return flat;
    };
    if ns_window.is_null() {
        return flat;
    }
    // SAFETY: called on the main thread (window events, setup, commands that
    // hop to it) with the live NSWindow Tauri owns; each selector newer than
    // macOS 12 is checked before it is sent.
    unsafe {
        let ns_window = &*ns_window.cast::<AnyObject>();
        let screen: Option<Retained<AnyObject>> = msg_send![ns_window, screen];
        let Some(screen) = screen else {
            return flat;
        };
        let responds: Bool = msg_send![&*screen, respondsToSelector: objc2::sel!(safeAreaInsets)];
        if !responds.as_bool() {
            return flat;
        }
        let insets: NSEdgeInsets = msg_send![&*screen, safeAreaInsets];
        let frame: NSRect = msg_send![&*screen, frame];
        let left: NSRect = msg_send![&*screen, auxiliaryTopLeftArea];
        let right: NSRect = msg_send![&*screen, auxiliaryTopRightArea];
        let window_frame: NSRect = msg_send![ns_window, frame];
        let screen_top = frame.origin.y + frame.size.height;
        let window_top = window_frame.origin.y + window_frame.size.height;
        geometry_from(
            frame.size.width,
            insets.top,
            left.size.width,
            right.size.width,
            fullscreen,
            window_top > screen_top - insets.top + 0.5,
        )
    }
}

#[cfg(not(target_os = "macos"))]
fn read_geometry<R: Runtime>(window: &WebviewWindow<R>) -> WindowGeometry {
    geometry_from(
        0.0,
        0.0,
        0.0,
        0.0,
        window.is_fullscreen().unwrap_or(false),
        false,
    )
}

#[cfg(target_os = "macos")]
fn low_power_enabled() -> bool {
    use objc2::msg_send;
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    let Some(class) = AnyClass::get(c"NSProcessInfo") else {
        return false;
    };
    // SAFETY: NSProcessInfo is thread-safe; `isLowPowerModeEnabled` exists on
    // macOS 12+ and is checked before use.
    unsafe {
        let info: *mut AnyObject = msg_send![class, processInfo];
        let Some(info) = info.as_ref() else {
            return false;
        };
        let responds: Bool =
            msg_send![info, respondsToSelector: objc2::sel!(isLowPowerModeEnabled)];
        if !responds.as_bool() {
            return false;
        }
        let on: Bool = msg_send![info, isLowPowerModeEnabled];
        on.as_bool()
    }
}

#[cfg(not(target_os = "macos"))]
fn low_power_enabled() -> bool {
    false
}

/// Start sending geometry and power changes for `window`. Call once from setup.
pub fn install<R: Runtime>(window: &WebviewWindow<R>) {
    let watched = window.clone();
    let last = std::sync::Mutex::new(read_geometry(window));
    window.on_window_event(move |event| {
        use tauri::WindowEvent;
        if matches!(
            event,
            WindowEvent::Resized(_)
                | WindowEvent::Moved(_)
                | WindowEvent::ScaleFactorChanged { .. }
        ) {
            let now = read_geometry(&watched);
            let changed = last
                .lock()
                .map(|mut last| std::mem::replace(&mut *last, now) != now)
                .unwrap_or(true);
            if changed {
                if let Err(error) = watched.emit("window:geometry", now) {
                    tracing::debug!(%error, "could not send window geometry");
                }
            }
        }
    });

    // Low Power Mode has no window event; a cheap check every few seconds.
    let app = window.app_handle().clone();
    let spawned = std::thread::Builder::new()
        .name("low-power-watch".into())
        .spawn(move || {
            let mut last = low_power_enabled();
            loop {
                std::thread::sleep(std::time::Duration::from_secs(5));
                let now = low_power_enabled();
                if now != last {
                    last = now;
                    tracing::info!(low_power = now, "Low Power Mode changed");
                    let _ = app.emit("system:low-power", now);
                }
            }
        });
    if let Err(error) = spawned {
        tracing::warn!(%error, "could not watch Low Power Mode");
    }
}

/// The current window geometry and power state.
#[tauri::command]
pub async fn window_environment<R: Runtime>(
    window: WebviewWindow<R>,
) -> Result<WindowEnvironment, ApiError> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let target = window.clone();
    window
        .run_on_main_thread(move || {
            let _ = tx.send(read_geometry(&target));
        })
        .map_err(|e| ApiError::Internal(e.to_string()))?;
    let geometry = rx
        .await
        .map_err(|_| ApiError::Internal("main thread did not answer".into()))?;
    Ok(WindowEnvironment {
        geometry,
        low_power: low_power_enabled(),
    })
}

/// Menu command identifiers sent as `menu:command`.
pub mod menu_ids {
    pub const SECTIONS: [(&str, &str, &str); 5] = [
        ("nav:home", "Discover", "CmdOrCtrl+1"),
        ("nav:live", "Live TV", "CmdOrCtrl+2"),
        ("nav:movies", "Movies", "CmdOrCtrl+3"),
        ("nav:series", "TV Series", "CmdOrCtrl+4"),
        ("nav:library", "My Universe", "CmdOrCtrl+5"),
    ];
    pub const SEARCH: &str = "search";
    pub const SETTINGS: &str = "settings";
    pub const ADD_PLAYLIST: &str = "add-playlist";
    pub const BACK: &str = "nav:back";
}

/// Build Nova's menu bar: the standard macOS menus plus File and View
/// commands. Unknown or predefined items are handled by the system.
pub fn build_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<tauri::menu::Menu<R>> {
    use tauri::menu::{
        AboutMetadata, MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder,
    };

    let settings = MenuItemBuilder::with_id(menu_ids::SETTINGS, "Settings…")
        .accelerator("CmdOrCtrl+,")
        .build(app)?;
    let app_menu = SubmenuBuilder::new(app, "Nova")
        .item(&PredefinedMenuItem::about(
            app,
            Some("About Nova"),
            Some(AboutMetadata::default()),
        )?)
        .separator()
        .item(&settings)
        .separator()
        .item(&PredefinedMenuItem::services(app, None)?)
        .separator()
        .item(&PredefinedMenuItem::hide(app, None)?)
        .item(&PredefinedMenuItem::hide_others(app, None)?)
        .item(&PredefinedMenuItem::show_all(app, None)?)
        .separator()
        .item(&PredefinedMenuItem::quit(app, None)?)
        .build()?;

    let file = SubmenuBuilder::new(app, "File")
        .item(
            &MenuItemBuilder::with_id(menu_ids::ADD_PLAYLIST, "Add Playlist…")
                .accelerator("CmdOrCtrl+N")
                .build(app)?,
        )
        .separator()
        .item(&PredefinedMenuItem::close_window(app, None)?)
        .build()?;

    let edit = SubmenuBuilder::new(app, "Edit")
        .item(&PredefinedMenuItem::undo(app, None)?)
        .item(&PredefinedMenuItem::redo(app, None)?)
        .separator()
        .item(&PredefinedMenuItem::cut(app, None)?)
        .item(&PredefinedMenuItem::copy(app, None)?)
        .item(&PredefinedMenuItem::paste(app, None)?)
        .item(&PredefinedMenuItem::select_all(app, None)?)
        .build()?;

    let mut view = SubmenuBuilder::new(app, "View");
    for (id, label, accelerator) in menu_ids::SECTIONS {
        view = view.item(
            &MenuItemBuilder::with_id(id, label)
                .accelerator(accelerator)
                .build(app)?,
        );
    }
    let view = view
        .separator()
        .item(
            &MenuItemBuilder::with_id(menu_ids::SEARCH, "Search…")
                .accelerator("CmdOrCtrl+K")
                .build(app)?,
        )
        .item(
            &MenuItemBuilder::with_id(menu_ids::BACK, "Back")
                .accelerator("CmdOrCtrl+[")
                .build(app)?,
        )
        .separator()
        .item(&PredefinedMenuItem::fullscreen(app, None)?)
        .build()?;

    let window = SubmenuBuilder::new(app, "Window")
        .item(&PredefinedMenuItem::minimize(app, None)?)
        .item(&PredefinedMenuItem::maximize(app, Some("Zoom"))?)
        .build()?;

    MenuBuilder::new(app)
        .items(&[&app_menu, &file, &edit, &view, &window])
        .build()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windowed_window_has_no_notch_band() {
        let g = geometry_from(1512.0, 38.0, 660.0, 660.0, false, false);
        assert_eq!(
            g,
            WindowGeometry {
                safe_top: 0.0,
                notch_left: 0.0,
                notch_right: 0.0,
                fullscreen: false
            }
        );
    }

    #[test]
    fn fullscreen_on_a_notched_display_reports_the_housing() {
        let g = geometry_from(1512.0, 38.0, 660.0, 660.0, true, true);
        assert_eq!(g.safe_top, 38.0);
        assert_eq!(g.notch_left, 660.0);
        assert_eq!(g.notch_right, 660.0);
    }

    #[test]
    fn fullscreen_kept_below_the_camera_is_flat() {
        let g = geometry_from(1512.0, 38.0, 660.0, 660.0, true, false);
        assert_eq!(g.safe_top, 0.0);
        assert_eq!(g.notch_left, 0.0);
        assert!(g.fullscreen);
    }

    #[test]
    fn fullscreen_on_an_external_display_is_flat() {
        let g = geometry_from(2560.0, 0.0, 0.0, 0.0, true, true);
        assert_eq!(g.safe_top, 0.0);
        assert_eq!(g.notch_left, 0.0);
    }

    #[test]
    fn auxiliary_areas_that_cover_the_screen_are_not_a_housing() {
        let g = geometry_from(1512.0, 38.0, 756.0, 756.0, true, true);
        assert_eq!(g.notch_left, 0.0);
    }
}
