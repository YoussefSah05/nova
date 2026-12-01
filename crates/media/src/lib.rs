//! FFmpeg subprocess wrapper.
//!
//! Phase 5 surface:
//! - [`probe::probe_stream`] — short ffprobe call that returns a
//!   [`StreamProbe`] used by the HLS proxy to decide passthrough vs remux.
//! - [`remux::RemuxSession`] — long-lived ffmpeg subprocess that turns
//!   arbitrary upstream content into fMP4-HLS in a temp dir. The proxy
//!   serves the resulting manifest/segments verbatim.
//!
//! Phase 6 adds [`audio::extract_audio_16k_mono`] — 16 kHz mono WAV extraction
//! for Whisper. [`thumbnail`] makes seek-bar thumbnails, one keyframe each. The binary is bundled
//! at install time via
//! `scripts/bundle-ffmpeg.sh`; for now we resolve `ffmpeg`/`ffprobe` from
//! `PATH` or standard macOS Homebrew locations (overrideable via
//! `NOVA_FFMPEG_BIN` / `NOVA_FFPROBE_BIN`).
//!
//! [`vod_hls::VodHls`] serves a title as seekable VOD HLS, cutting segments on
//! demand (AirPlay, where a single file can't be seeked ahead).
//!
//! [`pcm`] moves float PCM in and out of ffmpeg for the dubbing pipeline: decode,
//! float WAV, `atempo` and the dub MKV mux.
//!
//! See `docs/reference/ffmpeg.md` for canonical FFmpeg invocations.

pub mod audio;
pub mod pcm;
pub mod probe;
pub mod remux;
pub mod thumbnail;
pub mod vod_hls;

pub use audio::{extract_audio_16k_mono, extract_audio_window, read_wav_16k_mono, AudioError};
pub use probe::{
    probe_stream, url_looks_like_browser_file, url_looks_like_hls_playlist,
    url_looks_like_transport_stream, PlaybackRoute, ProbeError, StreamProbe, StreamProfile,
};
pub use remux::{is_hevc, RemuxError, RemuxSession};
pub use thumbnail::{
    coarse_to_fine, extract_thumbnail, tile_count, tile_time, ThumbnailError, TILE_WIDTH,
};
pub use vod_hls::{VodHls, VodHlsError};

/// Resolve ffmpeg without requiring a GUI launch to inherit the shell PATH.
pub fn ffmpeg_bin() -> String {
    resolve_tool("ffmpeg", "NOVA_FFMPEG_BIN")
}

/// Resolve the ffprobe binary path. Honours `NOVA_FFPROBE_BIN`.
pub fn ffprobe_bin() -> String {
    resolve_tool("ffprobe", "NOVA_FFPROBE_BIN")
}

fn resolve_tool(name: &str, override_key: &str) -> String {
    if let Ok(explicit) = std::env::var(override_key) {
        return explicit; // A broken explicit override must remain diagnosable.
    }
    let directories = std::env::var_os("PATH")
        .map(|path| std::env::split_paths(&path).collect::<Vec<_>>())
        .unwrap_or_default();
    #[cfg(target_os = "macos")]
    let directories = directories
        .into_iter()
        .chain(["/opt/homebrew/bin".into(), "/usr/local/bin".into()])
        .collect();
    find_tool(name, directories).unwrap_or_else(|| name.to_string())
}

fn find_tool(name: &str, directories: Vec<std::path::PathBuf>) -> Option<String> {
    directories
        .into_iter()
        .map(|directory| directory.join(name))
        .find(|path| {
            let Ok(metadata) = path.metadata() else {
                return false;
            };
            if !metadata.is_file() {
                return false;
            }
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                metadata.permissions().mode() & 0o111 != 0
            }
            #[cfg(not(unix))]
            {
                true
            }
        })
        .map(|path| path.to_string_lossy().into_owned())
}

/// CA bundles OpenSSL-linked child tools (Homebrew ffmpeg/ffprobe) can verify
/// HTTPS sources against, in preference order. Homebrew's `ca-certificates`
/// is refreshed by `brew upgrade`; `/etc/ssl/cert.pem` ships with macOS.
#[cfg(target_os = "macos")]
const CA_BUNDLE_CANDIDATES: &[&str] = &[
    "/opt/homebrew/etc/ca-certificates/cert.pem",
    "/usr/local/etc/ca-certificates/cert.pem",
    "/etc/ssl/cert.pem",
];

/// Give spawned ffmpeg/ffprobe a CA bundle when the user has not set one.
///
/// A Homebrew ffmpeg linked against an OpenSSL keg without a `cert.pem`
/// (seen with `openssl@4`) fails every HTTPS input with "certificate verify
/// failed" (exit 251), which silently breaks captions, dubbing and audio
/// probes. Child processes inherit `SSL_CERT_FILE`, so setting it once covers
/// every spawn site. An explicit `SSL_CERT_FILE`/`SSL_CERT_DIR` is respected.
///
/// Call at the very start of `main`, before any thread is spawned
/// (`set_var` is not thread-safe). Returns the bundle it selected, if any.
pub fn ensure_tls_ca_bundle() -> Option<String> {
    if std::env::var_os("SSL_CERT_FILE").is_some() || std::env::var_os("SSL_CERT_DIR").is_some() {
        return None;
    }
    #[cfg(target_os = "macos")]
    {
        let chosen = pick_ca_bundle(CA_BUNDLE_CANDIDATES)?;
        std::env::set_var("SSL_CERT_FILE", &chosen);
        Some(chosen)
    }
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}

/// First candidate that is a non-empty regular file.
#[cfg_attr(not(any(test, target_os = "macos")), allow(dead_code))]
fn pick_ca_bundle(candidates: &[&str]) -> Option<String> {
    candidates
        .iter()
        .find(|path| {
            std::path::Path::new(path)
                .metadata()
                .map(|m| m.is_file() && m.len() > 0)
                .unwrap_or(false)
        })
        .map(|path| path.to_string())
}

#[cfg(test)]
mod tls_tests {
    use super::pick_ca_bundle;

    #[test]
    fn ca_bundle_pick_skips_missing_and_empty_files() {
        let dir = tempfile::tempdir().unwrap();
        let empty = dir.path().join("empty.pem");
        let good = dir.path().join("good.pem");
        std::fs::write(&empty, "").unwrap();
        std::fs::write(&good, "-----BEGIN CERTIFICATE-----\n").unwrap();
        let missing = dir.path().join("missing.pem");
        let (m, e, g) = (
            missing.to_string_lossy().into_owned(),
            empty.to_string_lossy().into_owned(),
            good.to_string_lossy().into_owned(),
        );
        assert_eq!(pick_ca_bundle(&[&m, &e, &g]), Some(g.clone()));
        assert_eq!(pick_ca_bundle(&[&m, &e]), None);
    }
}

#[cfg(all(test, unix))]
mod tool_tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn discovery_skips_non_executable_files_and_respects_directory_order() {
        let root = tempfile::tempdir().unwrap();
        let first = root.path().join("first");
        let fallback = root.path().join("fallback");
        std::fs::create_dir(&first).unwrap();
        std::fs::create_dir(&fallback).unwrap();
        let file = first.join("ffprobe");
        let fallback_file = fallback.join("ffprobe");
        for path in [&file, &fallback_file] {
            std::fs::write(path, "#!/bin/sh\n").unwrap();
        }
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o644)).unwrap();
        std::fs::set_permissions(&fallback_file, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(
            find_tool("ffprobe", vec![first.clone(), fallback.clone()]),
            Some(fallback_file.to_string_lossy().into_owned())
        );
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(
            find_tool("ffprobe", vec![first, fallback]),
            Some(file.to_string_lossy().into_owned())
        );
    }
}
