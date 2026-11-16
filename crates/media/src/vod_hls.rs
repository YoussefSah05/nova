//! A title as seekable VOD HLS, made on demand.
//!
//! Some players can't seek a single-file title ahead: an Apple TV given an
//! MP4 over AirPlay only reads it from the start. HLS is seekable by design:
//! the player fetches the segment at the new position. This module gives a
//! title a playlist covering its whole duration in fixed segments, and makes
//! each segment when it's asked for:
//!
//! - one ffmpeg encodes from a segment onwards (`-ss` to its start, the
//!   output timestamps offset to match, a keyframe forced at every segment
//!   boundary so each segment is exactly [`SEGMENT_SEC`] long);
//! - a segment already made is served from disk, one just ahead of the
//!   encoder is waited for, anything else restarts the encoder there;
//! - the encoder pauses (SIGSTOP) when far ahead of the player and resumes
//!   when it catches up, so a film isn't encoded whole, and segments well
//!   behind the player are deleted.
//!
//! Video is H.264 on VideoToolbox (software fallback allowed), capped at
//! 1080p, so any source plays on any Apple TV; audio is stereo AAC; segments
//! are MPEG-TS, which needs no init segment across encoder restarts.

use std::path::{Path, PathBuf};
use std::time::Duration;

use tempfile::TempDir;
use thiserror::Error;
use tokio::process::{Child, Command};
use tokio::sync::Mutex;
use tokio::time::Instant;

use crate::ffmpeg_bin;

/// Length of every segment but the last.
pub const SEGMENT_SEC: f64 = 4.0;
/// A request this many segments past the encoder's next one restarts it
/// there rather than waiting.
const RESTART_GAP: u32 = 3;
/// Pause the encoder this far ahead of the player…
const AHEAD_PAUSE: u32 = 20;
/// …and resume it when the player is this close.
const AHEAD_RESUME: u32 = 10;
/// Segments further behind the player than this are deleted.
const KEEP_BEHIND: u32 = 10;
/// Longest wait for one segment (a cold provider plus the encode).
const SEGMENT_WAIT: Duration = Duration::from_secs(25);

#[derive(Debug, Error)]
pub enum VodHlsError {
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("the title has no usable duration")]
    NoDuration,
    #[error("segment {0} is past the end of the title")]
    OutOfRange(u32),
    #[error("ffmpeg stopped before segment {0} was ready (exit code {1:?})")]
    EncoderExited(u32, Option<i32>),
    #[error("segment {0} wasn't ready within {1:?}")]
    Timeout(u32, Duration),
}

/// What to do for a segment request.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Plan {
    /// It's on disk.
    Serve,
    /// The running encoder will reach it shortly.
    Wait,
    /// Start the encoder at it.
    Restart,
}

/// `next` is the first segment the running encoder hasn't finished
/// (`None`: no encoder running).
pub(crate) fn plan(n: u32, on_disk: bool, encoder: Option<(u32, u32)>) -> Plan {
    if on_disk {
        return Plan::Serve;
    }
    match encoder {
        Some((start, next)) if n >= start && n <= next + RESTART_GAP => Plan::Wait,
        _ => Plan::Restart,
    }
}

/// Whether the encoder should pause or resume, given the player's segment.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Pace {
    Pause,
    Resume,
    Keep,
}

pub(crate) fn pace(player: u32, next: u32, paused: bool) -> Pace {
    let ahead = next.saturating_sub(player);
    if !paused && ahead > AHEAD_PAUSE {
        Pace::Pause
    } else if paused && ahead < AHEAD_RESUME {
        Pace::Resume
    } else {
        Pace::Keep
    }
}

/// Number of segments for `duration_sec`.
pub fn segment_count(duration_sec: f64) -> u32 {
    (duration_sec / SEGMENT_SEC).ceil().max(1.0) as u32
}

/// Length of segment `n` (the last is the remainder).
pub fn segment_duration(duration_sec: f64, n: u32) -> f64 {
    let start = f64::from(n) * SEGMENT_SEC;
    (duration_sec - start).clamp(0.0, SEGMENT_SEC)
}

/// The VOD playlist for `duration_sec`, naming segment `n` with `uri(n)`.
pub fn playlist(duration_sec: f64, uri: impl Fn(u32) -> String) -> String {
    let count = segment_count(duration_sec);
    let mut out = String::with_capacity(64 + count as usize * 32);
    out.push_str("#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-PLAYLIST-TYPE:VOD\n");
    out.push_str(&format!(
        "#EXT-X-TARGETDURATION:{}\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-INDEPENDENT-SEGMENTS\n",
        SEGMENT_SEC.ceil() as u32
    ));
    for n in 0..count {
        out.push_str(&format!(
            "#EXTINF:{:.3},\n{}\n",
            segment_duration(duration_sec, n),
            uri(n)
        ));
    }
    out.push_str("#EXT-X-ENDLIST\n");
    out
}

/// Output bitrate for H.264 at `height` lines (capped at 1080).
fn video_bitrate(height: Option<i64>) -> &'static str {
    match height.unwrap_or(1080) {
        h if h <= 576 => "3M",
        h if h <= 720 => "5M",
        _ => "8M",
    }
}

struct Encoder {
    child: Child,
    /// The segment it started at.
    start: u32,
    /// The first segment it hasn't finished. Only moves forward, so
    /// segments deleted behind the player don't read as unmade.
    next: u32,
    paused: bool,
}

impl Encoder {
    /// Move `next` past what's on disk now; `None` once it isn't running.
    fn progress(&mut self, vod: &VodHls) -> std::io::Result<Option<(u32, u32)>> {
        if self.child.try_wait()?.is_some() {
            return Ok(None);
        }
        self.next = vod.next_missing(self.next);
        Ok(Some((self.start, self.next)))
    }
}

/// A title served as on-demand VOD HLS. Dropping it stops the encoder and
/// removes its segments.
pub struct VodHls {
    source: String,
    duration_sec: f64,
    height: Option<i64>,
    /// Which audio stream to encode (`0:a:N`).
    audio_track: u32,
    dir: TempDir,
    encoder: Mutex<Option<Encoder>>,
}

impl VodHls {
    /// `source` is what ffmpeg reads (a URL or a path). Nothing runs until
    /// the first segment is asked for.
    pub fn new(
        source: String,
        duration_sec: f64,
        height: Option<i64>,
    ) -> Result<Self, VodHlsError> {
        if !duration_sec.is_finite() || duration_sec <= 0.0 {
            return Err(VodHlsError::NoDuration);
        }
        let dir = tempfile::Builder::new().prefix("nova-vodhls-").tempdir()?;
        Ok(Self {
            source,
            duration_sec,
            height,
            audio_track: 0,
            dir,
            encoder: Mutex::new(None),
        })
    }

    /// Encode audio stream `n` of the source (the first by default); a
    /// source without it plays without sound rather than failing.
    pub fn with_audio_track(mut self, n: u32) -> Self {
        self.audio_track = n;
        self
    }

    pub fn duration_sec(&self) -> f64 {
        self.duration_sec
    }

    /// Peak bits per second of a segment, for a master playlist.
    pub fn bandwidth(&self) -> u32 {
        let video = match video_bitrate(self.height) {
            "3M" => 3_000_000,
            "5M" => 5_000_000,
            _ => 8_000_000,
        };
        video + 192_000
    }

    pub fn playlist(&self, uri: impl Fn(u32) -> String) -> String {
        playlist(self.duration_sec, uri)
    }

    fn path(&self, n: u32) -> PathBuf {
        segment_path(self.dir.path(), n)
    }

    /// The first segment from `start` that isn't on disk.
    fn next_missing(&self, start: u32) -> u32 {
        let count = segment_count(self.duration_sec);
        (start..count)
            .find(|&n| !self.path(n).exists())
            .unwrap_or(count)
    }

    /// Segment `n`'s file, made if needed.
    pub async fn segment(&self, n: u32) -> Result<PathBuf, VodHlsError> {
        if n >= segment_count(self.duration_sec) {
            return Err(VodHlsError::OutOfRange(n));
        }
        let path = self.path(n);
        {
            let mut encoder = self.encoder.lock().await;
            // Finished (end of title) or failed counts as not running.
            let running = match encoder.as_mut() {
                Some(e) => e.progress(self)?,
                None => None,
            };
            match plan(n, path.exists(), running) {
                Plan::Serve => {}
                Plan::Wait => {
                    if let Some(e) = encoder.as_mut() {
                        if e.paused {
                            signal(&e.child, Signal::Resume);
                            e.paused = false;
                        }
                    }
                }
                Plan::Restart => {
                    if let Some(mut old) = encoder.take() {
                        if old.paused {
                            signal(&old.child, Signal::Resume);
                        }
                        let _ = old.child.start_kill();
                        let _ = old.child.wait().await;
                    }
                    tracing::info!(segment = n, "vod-hls: encoder starting");
                    *encoder = Some(Encoder {
                        child: self.spawn(n)?,
                        start: n,
                        next: n,
                        paused: false,
                    });
                }
            }
        }

        let started = Instant::now();
        while !path.exists() {
            {
                let mut encoder = self.encoder.lock().await;
                if let Some(e) = encoder.as_mut() {
                    if let Some(status) = e.child.try_wait()? {
                        // It may have written the segment just before ending.
                        if !path.exists() {
                            return Err(VodHlsError::EncoderExited(n, status.code()));
                        }
                    }
                }
            }
            if started.elapsed() >= SEGMENT_WAIT {
                return Err(VodHlsError::Timeout(n, SEGMENT_WAIT));
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        self.after_serving(n).await;
        Ok(path)
    }

    /// Keep the encoder paced to the player and the disk bounded.
    async fn after_serving(&self, n: u32) {
        let mut encoder = self.encoder.lock().await;
        if let Some(e) = encoder.as_mut() {
            if let (true, Ok(Some((_, next)))) = (n >= e.start, e.progress(self)) {
                match pace(n, next, e.paused) {
                    Pace::Pause => {
                        signal(&e.child, Signal::Pause);
                        e.paused = true;
                    }
                    Pace::Resume => {
                        signal(&e.child, Signal::Resume);
                        e.paused = false;
                    }
                    Pace::Keep => {}
                }
            }
        }
        drop(encoder);
        let keep_from = n.saturating_sub(KEEP_BEHIND);
        let Ok(mut entries) = tokio::fs::read_dir(self.dir.path()).await else {
            return;
        };
        while let Ok(Some(entry)) = entries.next_entry().await {
            let name = entry.file_name();
            if segment_number(&name.to_string_lossy()).is_some_and(|i| i < keep_from) {
                let _ = tokio::fs::remove_file(entry.path()).await;
            }
        }
    }

    fn spawn(&self, n: u32) -> Result<Child, VodHlsError> {
        let start_sec = f64::from(n) * SEGMENT_SEC;
        let start = format!("{start_sec:.3}");
        let force = format!("expr:gte(t,n_forced*{SEGMENT_SEC})");
        let remote = self.source.starts_with("http://") || self.source.starts_with("https://");
        let mut cmd = Command::new(ffmpeg_bin());
        cmd.kill_on_drop(true)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            // Diagnostics can name the provider URL (credentials).
            .stderr(std::process::Stdio::null())
            .args(["-hide_banner", "-loglevel", "error", "-nostdin"]);
        if remote {
            // IPTV CDNs flap; a paused encoder's connection may also drop.
            cmd.args([
                "-reconnect",
                "1",
                "-reconnect_on_network_error",
                "1",
                "-reconnect_delay_max",
                "5",
            ]);
        }
        cmd.args(["-ss", &start, "-i", &self.source])
            .args([
                "-map",
                "0:v:0",
                "-map",
                &format!("0:a:{}?", self.audio_track),
            ])
            .args(["-sn", "-dn"])
            .args([
                "-c:v",
                "h264_videotoolbox",
                "-allow_sw",
                "1",
                "-b:v",
                video_bitrate(self.height),
                "-profile:v",
                "high",
                "-vf",
                "scale=-2:'min(1080,ih)',format=yuv420p",
                "-force_key_frames",
                &force,
            ])
            .args(["-c:a", "aac", "-ac", "2", "-ar", "48000", "-b:a", "192k"])
            .args(["-output_ts_offset", &start])
            .args([
                "-f",
                "hls",
                "-hls_time",
                &format!("{SEGMENT_SEC}"),
                "-hls_list_size",
                "0",
                "-hls_segment_type",
                "mpegts",
                // Written as .tmp and renamed: a segment on disk is whole.
                "-hls_flags",
                "temp_file",
                "-start_number",
                &n.to_string(),
                "-hls_segment_filename",
            ])
            .arg(self.dir.path().join("seg_%05d.ts"))
            .arg(self.dir.path().join(format!("encoder_{n}.m3u8")));
        Ok(cmd.spawn()?)
    }
}

fn segment_path(dir: &Path, n: u32) -> PathBuf {
    dir.join(format!("seg_{n:05}.ts"))
}

/// The number in a finished segment's file name (`seg_00042.ts`).
fn segment_number(name: &str) -> Option<u32> {
    name.strip_prefix("seg_")?.strip_suffix(".ts")?.parse().ok()
}

enum Signal {
    Pause,
    Resume,
}

fn signal(child: &Child, signal: Signal) {
    #[cfg(unix)]
    if let Some(pid) = child.id() {
        let sig = match signal {
            Signal::Pause => libc::SIGSTOP,
            Signal::Resume => libc::SIGCONT,
        };
        // SAFETY: sending a signal to our own child process by pid.
        unsafe {
            libc::kill(pid as libc::pid_t, sig);
        }
    }
    #[cfg(not(unix))]
    let _ = (child, signal);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_playlist_covers_the_title_in_exact_segments() {
        let list = playlist(10.5, |n| format!("vod/{n}.ts"));
        assert!(list.starts_with("#EXTM3U\n"));
        assert!(list.contains("#EXT-X-PLAYLIST-TYPE:VOD\n"));
        assert!(list.contains("#EXT-X-TARGETDURATION:4\n"));
        assert!(list.ends_with("#EXT-X-ENDLIST\n"));
        assert_eq!(list.matches("#EXTINF:4.000,").count(), 2);
        assert!(list.contains("#EXTINF:2.500,\nvod/2.ts\n"));
        assert_eq!(segment_count(10.5), 3);
        assert_eq!(segment_count(8.0), 2);
        assert_eq!(segment_count(0.2), 1);
    }

    #[test]
    fn requests_are_served_waited_for_or_restart_the_encoder() {
        assert_eq!(plan(7, true, None), Plan::Serve);
        // Running from 5, next to finish is 8.
        assert_eq!(plan(8, false, Some((5, 8))), Plan::Wait);
        assert_eq!(plan(11, false, Some((5, 8))), Plan::Wait);
        // A jump ahead, or behind its start.
        assert_eq!(plan(12, false, Some((5, 8))), Plan::Restart);
        assert_eq!(plan(3, false, Some((5, 8))), Plan::Restart);
        // Nothing running.
        assert_eq!(plan(0, false, None), Plan::Restart);
    }

    #[test]
    fn the_encoder_keeps_a_bounded_lead() {
        assert_eq!(pace(10, 31, false), Pace::Pause);
        assert_eq!(pace(10, 30, false), Pace::Keep);
        assert_eq!(pace(25, 31, true), Pace::Resume);
        assert_eq!(pace(15, 31, true), Pace::Keep);
    }

    #[test]
    fn bitrate_follows_the_picture_size() {
        assert_eq!(video_bitrate(Some(480)), "3M");
        assert_eq!(video_bitrate(Some(720)), "5M");
        assert_eq!(video_bitrate(Some(2160)), "8M");
        assert_eq!(video_bitrate(None), "8M");
    }

    #[test]
    fn a_title_needs_a_duration() {
        assert!(matches!(
            VodHls::new("x".into(), f64::NAN, None),
            Err(VodHlsError::NoDuration)
        ));
        assert!(matches!(
            VodHls::new("x".into(), 0.0, None),
            Err(VodHlsError::NoDuration)
        ));
    }

    /// Make a 30 s test film (keyframes every 10 s, AC-3 audio) with ffmpeg.
    async fn test_film(dir: &Path) -> Option<PathBuf> {
        let path = dir.join("film.mp4");
        let status = Command::new(ffmpeg_bin())
            .args(["-v", "error", "-y", "-f", "lavfi", "-i"])
            .arg("testsrc2=size=640x360:rate=24")
            .args(["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000"])
            .args([
                "-t",
                "30",
                "-c:v",
                "libx264",
                "-g",
                "240",
                "-keyint_min",
                "240",
            ])
            .args(["-sc_threshold", "0", "-c:a", "ac3"])
            .arg(&path)
            .status()
            .await
            .ok()?;
        status.success().then_some(path)
    }

    async fn probe_times(path: &Path) -> (f64, f64) {
        let out = Command::new(crate::ffprobe_bin())
            .args(["-v", "error", "-show_entries", "format=start_time,duration"])
            .args(["-of", "csv=p=0"])
            .arg(path)
            .output()
            .await
            .unwrap();
        let text = String::from_utf8_lossy(&out.stdout);
        let mut parts = text.trim().split(',').map(|v| v.parse::<f64>().unwrap());
        (parts.next().unwrap(), parts.next().unwrap())
    }

    #[tokio::test]
    async fn segments_are_made_on_demand_with_continuous_timestamps() {
        let work = tempfile::tempdir().unwrap();
        let Some(film) = test_film(work.path()).await else {
            eprintln!("ffmpeg with libx264 isn't available; skipping");
            return;
        };
        let vod = VodHls::new(film.to_string_lossy().into_owned(), 30.0, Some(360)).unwrap();

        // From the start, then the next one (waited for, same encoder).
        let first = vod.segment(0).await.unwrap();
        let second = vod.segment(1).await.unwrap();
        // A jump ahead restarts the encoder there.
        let far = vod.segment(6).await.unwrap();
        let after_far = vod.segment(7).await.unwrap();

        let (s0, d0) = probe_times(&first).await;
        let (s1, d1) = probe_times(&second).await;
        let (s6, d6) = probe_times(&far).await;
        let (s7, _) = probe_times(&after_far).await;
        for d in [d0, d1, d6] {
            assert!((d - SEGMENT_SEC).abs() < 0.1, "segment length {d}");
        }
        // Each segment starts SEGMENT_SEC after the previous, across the
        // restart too (the muxer adds the same small offset to every run).
        assert!((s1 - s0 - SEGMENT_SEC).abs() < 0.1, "{s0} → {s1}");
        assert!((s6 - s0 - 6.0 * SEGMENT_SEC).abs() < 0.1, "{s0} → {s6}");
        assert!((s7 - s6 - SEGMENT_SEC).abs() < 0.1, "{s6} → {s7}");

        assert!(matches!(
            vod.segment(8).await,
            Err(VodHlsError::OutOfRange(8))
        ));
    }

    #[test]
    fn only_finished_segments_are_numbered() {
        assert_eq!(segment_number("seg_00042.ts"), Some(42));
        assert_eq!(segment_number("seg_00042.ts.tmp"), None);
        assert_eq!(segment_number("encoder_6.m3u8"), None);
    }

    #[tokio::test]
    async fn segments_far_behind_the_player_are_deleted() {
        let vod = VodHls::new("unused".into(), 400.0, None).unwrap();
        for n in [0, 5, 39, 40, 41] {
            std::fs::write(vod.path(n), b"x").unwrap();
        }
        vod.after_serving(50).await;
        assert!(!vod.path(0).exists() && !vod.path(5).exists() && !vod.path(39).exists());
        assert!(vod.path(40).exists() && vod.path(41).exists());
    }
}
