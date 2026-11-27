//! Debug-only visual QA harness: script the interface and save what WebKit drew.
//!
//! Set `NOVA_UI_SNAPSHOT_DIR` to an absolute directory before launching a debug
//! build. Each `*.js` file dropped there is handled in name order:
//!
//! 1. Optional header lines `// size: 1440x900` (window size in points) and
//!    `// wait: 1500` (milliseconds to settle after the script, default 1200).
//! 2. The script runs in the main webview.
//! 3. The webview's own rendering is saved as `<name>.png` and the request is
//!    renamed `<name>.js.done` (or `<name>.err` explains a failure).
//!
//! The snapshot comes from `-[WKWebView takeSnapshotWithConfiguration:…]`, so it
//! needs no screen-recording permission and contains only Nova's web content:
//! the native video layer underneath is not part of it. Release builds do not
//! contain this module.

#![cfg(all(target_os = "macos", debug_assertions))]

use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::time::Duration;

use block2::RcBlock;
use objc2::msg_send;
use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject, Bool};
use objc2_foundation::NSString;
use tauri::{LogicalSize, Runtime, WebviewWindow};

const DEFAULT_WAIT: Duration = Duration::from_millis(1200);
const SNAPSHOT_TIMEOUT: Duration = Duration::from_secs(15);
/// `NSBitmapImageFileTypePNG`.
const PNG_FILE_TYPE: usize = 4;

/// Start the request loop when `NOVA_UI_SNAPSHOT_DIR` names an absolute directory.
pub fn spawn_from_env<R: Runtime>(window: WebviewWindow<R>) {
    let Some(dir) = std::env::var_os("NOVA_UI_SNAPSHOT_DIR").map(PathBuf::from) else {
        return;
    };
    if !dir.is_absolute() || std::fs::create_dir_all(&dir).is_err() {
        tracing::warn!(dir = %dir.display(), "UI snapshot directory unusable");
        return;
    }
    keep_rendering_when_covered(&window);
    tracing::info!(dir = %dir.display(), "UI snapshot harness watching");
    let spawned = std::thread::Builder::new()
        .name("ui-snapshot".into())
        .spawn(move || loop {
            for request in pending(&dir) {
                let stem = request.with_extension("");
                if let Err(why) = handle(&window, &request, &stem) {
                    let _ = std::fs::write(stem.with_extension("err"), why);
                }
                let mut done = request.clone().into_os_string();
                done.push(".done");
                let _ = std::fs::rename(&request, done);
            }
            std::thread::sleep(Duration::from_millis(200));
        });
    if let Err(error) = spawned {
        tracing::warn!(%error, "could not start the UI snapshot harness");
    }
}

/// WebKit stops painting a window that other windows cover, so a snapshot would
/// return the last frame painted. Turn its occlusion detection off for this
/// harness (`_setWindowOcclusionDetectionEnabled:`, checked before use).
fn keep_rendering_when_covered<R: Runtime>(window: &WebviewWindow<R>) {
    let _ = window.with_webview(|webview| {
        let wk = webview.inner().cast::<AnyObject>();
        if wk.is_null() {
            return;
        }
        // SAFETY: main thread, live WKWebView; the selector is checked first.
        unsafe {
            let wk = &*wk;
            let selector = objc2::sel!(_setWindowOcclusionDetectionEnabled:);
            let responds: Bool = msg_send![wk, respondsToSelector: selector];
            if responds.as_bool() {
                let _: () = msg_send![wk, _setWindowOcclusionDetectionEnabled: Bool::NO];
            } else {
                tracing::warn!(
                    "occlusion detection switch unavailable; snapshots need a visible window"
                );
            }
        }
    });
}

fn pending(dir: &Path) -> Vec<PathBuf> {
    let mut found: Vec<PathBuf> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "js"))
        .collect();
    found.sort();
    found
}

fn handle<R: Runtime>(
    window: &WebviewWindow<R>,
    request: &Path,
    stem: &Path,
) -> Result<(), String> {
    let script = std::fs::read_to_string(request).map_err(|e| format!("read: {e}"))?;
    let mut wait = DEFAULT_WAIT;
    for line in script.lines().take_while(|line| line.starts_with("//")) {
        let directive = line.trim_start_matches('/').trim();
        if let Some(size) = directive.strip_prefix("size:") {
            let (w, h) = size
                .trim()
                .split_once('x')
                .and_then(|(w, h)| Some((w.parse::<f64>().ok()?, h.parse::<f64>().ok()?)))
                .ok_or("size must look like 1440x900")?;
            window
                .set_size(LogicalSize::new(w, h))
                .map_err(|e| format!("resize: {e}"))?;
        } else if let Some(ms) = directive.strip_prefix("wait:") {
            let ms = ms
                .trim()
                .parse::<u64>()
                .map_err(|_| "wait must be milliseconds")?;
            wait = Duration::from_millis(ms);
        }
    }
    window.eval(&script).map_err(|e| format!("eval: {e}"))?;
    std::thread::sleep(wait);
    snapshot(window, &stem.with_extension("png"))
}

fn snapshot<R: Runtime>(window: &WebviewWindow<R>, png: &Path) -> Result<(), String> {
    let (tx, rx) = mpsc::channel::<Result<(), String>>();
    let target = png.to_path_buf();
    window
        .with_webview(move |webview| {
            let wk = webview.inner().cast::<AnyObject>();
            if wk.is_null() {
                let _ = tx.send(Err("no webview".into()));
                return;
            }
            let block = RcBlock::new(move |image: *mut AnyObject, _error: *mut AnyObject| {
                // SAFETY: WebKit calls this on the main thread with a live
                // (autoreleased) NSImage or nil; it is used only within the call.
                let result = match unsafe { image.as_ref() } {
                    Some(image) => unsafe { write_png(image, &target) },
                    None => Err("WebKit returned no snapshot".into()),
                };
                let _ = tx.send(result);
            });
            // SAFETY: `with_webview` runs on the main thread with a live
            // WKWebView; a nil configuration snapshots the visible bounds.
            unsafe {
                let _: () = msg_send![
                    &*wk,
                    takeSnapshotWithConfiguration: std::ptr::null_mut::<AnyObject>(),
                    completionHandler: &*block
                ];
            }
        })
        .map_err(|e| format!("webview: {e}"))?;
    rx.recv_timeout(SNAPSHOT_TIMEOUT)
        .map_err(|_| "snapshot timed out".to_string())?
}

/// NSImage → TIFF → NSBitmapImageRep → PNG file.
unsafe fn write_png(image: &AnyObject, path: &Path) -> Result<(), String> {
    let tiff: Option<Retained<AnyObject>> = msg_send![image, TIFFRepresentation];
    let tiff = tiff.ok_or("no TIFF representation")?;
    let rep_class = AnyClass::get(c"NSBitmapImageRep").ok_or("NSBitmapImageRep missing")?;
    let rep: Option<Retained<AnyObject>> = msg_send![rep_class, imageRepWithData: &*tiff];
    let rep = rep.ok_or("no bitmap representation")?;
    let dict_class = AnyClass::get(c"NSDictionary").ok_or("NSDictionary missing")?;
    let properties: Retained<AnyObject> = msg_send![dict_class, dictionary];
    let data: Option<Retained<AnyObject>> =
        msg_send![&*rep, representationUsingType: PNG_FILE_TYPE, properties: &*properties];
    let data = data.ok_or("PNG encoding failed")?;
    let path = NSString::from_str(&path.to_string_lossy());
    let written: Bool = msg_send![&*data, writeToFile: &*path, atomically: Bool::YES];
    if written.as_bool() {
        Ok(())
    } else {
        Err("could not write PNG".into())
    }
}
