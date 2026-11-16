//! Long-lived ffmpeg subprocess that turns arbitrary upstream content into
//! fMP4-HLS on disk. The HLS proxy serves the resulting manifest and segments
//! verbatim - this module owns nothing HTTP-shaped.
//!
//! Lifecycle: a [`RemuxSession`] is created per `(media_kind, media_id)`, kept
//! alive while the user is watching, and dropped (which kills the child and
//! removes the temp dir) when the player closes or the app exits.
//!
//! Phase 5 picks a conservative recipe - copy video, transcode audio to AAC,
//! fMP4 segments with `independent_segments+delete_segments` so seek/scrub
//! works and disk usage stays bounded. The recipe can be specialised per
//! [`crate::probe::PlaybackRoute`] when we need fuller transcoding.

use std::path::PathBuf;
use std::time::Duration;

use tempfile::TempDir;
use thiserror::Error;
use tokio::fs;
use tokio::process::{Child, Command};
use tokio::time::Instant;

use crate::ffmpeg_bin;
use crate::probe::PlaybackRoute;

#[derive(Debug, Error)]
pub enum RemuxError {
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("ffmpeg failed to produce master.m3u8 within {0:?}")]
    StartupTimeout(Duration),
    #[error("ffmpeg exited before becoming ready: status {0:?}")]
    EarlyExit(Option<i32>),
}

/// A running ffmpeg remux session.
///
/// The child is `kill_on_drop(true)`, so when this value is dropped the
/// process is reaped and the temp dir is removed. The HLS proxy holds these
/// in a `DashMap` keyed by `(media_kind, media_id)` for the player's lifetime.
pub struct RemuxSession {
    child: Child,
    /// The audio tap (see [`Self::start`]), killed with the session.
    tap: Option<Child>,
    dir: TempDir,
}

impl RemuxSession {
    /// Start an ffmpeg remux for `upstream_url` using a recipe matched to
    /// `class`. Returns once `master.m3u8` exists on disk (i.e. the player
    /// can fetch the manifest immediately).
    ///
    /// With `tappable`, the session gets a folder for an audio tap, started
    /// later by [`Self::start_audio_tap`] (when captions are wanted).
    pub async fn start(
        upstream_url: &str,
        route: PlaybackRoute,
        startup_timeout: Duration,
        video_codec: Option<&str>,
        tappable: bool,
    ) -> Result<Self, RemuxError> {
        let dir = tempfile::Builder::new().prefix("nova-remux-").tempdir()?;
        let dir_path = dir.path().to_path_buf();
        let master_path = dir_path.join("master.m3u8");
        if tappable {
            fs::create_dir(dir_path.join(ASR_DIR)).await?;
        }

        let mut cmd = Command::new(ffmpeg_bin());
        cmd.kill_on_drop(true)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::piped())
            .args([
                "-hide_banner",
                "-loglevel",
                "warning",
                "-analyzeduration",
                "1000000",
                "-probesize",
                "1000000",
                "-fflags",
                "nobuffer",
                "-flags",
                "low_delay",
                // Reconnect aggressively - IPTV CDNs flap.
                "-reconnect",
                "1",
                "-reconnect_streamed",
                "1",
                "-reconnect_delay_max",
                "5",
                "-i",
                upstream_url,
            ]);

        // Video: copy if possible, transcode only when the codec is exotic.
        match route {
            PlaybackRoute::TranscodeHls => {
                cmd.args([
                    "-c:v",
                    "libx264",
                    "-preset",
                    "ultrafast",
                    "-crf",
                    "23",
                    "-pix_fmt",
                    "yuv420p",
                ]);
            }
            _ => {
                cmd.args(["-c:v", "copy"]);
                // Apple players (AVFoundation, AirPlay receivers) play HEVC
                // in fMP4 only when it's tagged `hvc1`; ffmpeg writes `hev1`.
                if video_codec.is_some_and(is_hevc) {
                    cmd.args(["-tag:v", "hvc1"]);
                }
            }
        }

        // Audio: always transcode to stereo AAC. Cheap on Apple Silicon and
        // sidesteps WebKit's missing AC-3/EAC-3/DTS support.
        cmd.args([
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-ac",
            "2",
            "-f",
            "hls",
            "-hls_time",
            "1",
            "-hls_list_size",
            "0",
            "-hls_segment_type",
            "fmp4",
            "-hls_flags",
            "independent_segments+delete_segments+temp_file",
            "-hls_base_url",
            "local/",
            "-hls_segment_filename",
        ])
        .arg(dir_path.join("seg_%05d.m4s"))
        .arg(&master_path);

        let child = spawn_remux(cmd)?;
        let mut session = Self {
            child,
            tap: None,
            dir,
        };
        session.await_ready(&master_path, startup_timeout).await?;
        Ok(session)
    }

    /// Start the audio tap of a tappable session, once: a second ffmpeg
    /// reads the remux's own output and writes its audio as 16 kHz mono WAV
    /// chunks under [`ASR_DIR`], listed in [`CHUNK_LIST`] as each one closes
    /// (see [`read_chunk_list`]), on the output's media timeline. Captions
    /// so hear exactly what a receiver plays, without another upstream
    /// connection; a tap that fails (a channel without sound) fails alone.
    /// Whether the tap runs.
    pub async fn start_audio_tap(&mut self) -> bool {
        if self.tap.is_some() {
            return true;
        }
        if self.asr_dir().is_none() {
            return false;
        }
        match start_tap(self.dir.path()).await {
            Ok(child) => {
                tracing::info!("remux: audio tap started");
                self.tap = Some(child);
                true
            }
            Err(e) => {
                tracing::warn!(error = %e, "remux: audio tap failed to start");
                false
            }
        }
    }

    /// Block until `master.m3u8` exists (i.e. ffmpeg wrote the manifest
    /// header). Polls with a short backoff; the first segment is the
    /// long pole on remote sources. If ffmpeg dies before the manifest
    /// appears we detect it through `try_wait` and surface [`RemuxError::EarlyExit`].
    async fn await_ready(
        &mut self,
        master_path: &PathBuf,
        deadline: Duration,
    ) -> Result<(), RemuxError> {
        let started = Instant::now();
        loop {
            if fs::metadata(master_path).await.is_ok() {
                return Ok(());
            }
            if let Some(status) = self.child.try_wait()? {
                return Err(RemuxError::EarlyExit(status.code()));
            }
            if started.elapsed() >= deadline {
                return Err(RemuxError::StartupTimeout(deadline));
            }
            tokio::time::sleep(Duration::from_millis(80)).await;
        }
    }

    /// Path to the directory ffmpeg writes into. The proxy serves files
    /// from this directory directly.
    pub fn dir(&self) -> &std::path::Path {
        self.dir.path()
    }

    /// Where the audio tap writes its chunks, if it was started with one.
    pub fn asr_dir(&self) -> Option<PathBuf> {
        let dir = self.dir.path().join(ASR_DIR);
        dir.is_dir().then_some(dir)
    }
}

/// Start the audio tap on the remux output in `dir`: its playlist names
/// segments under `local/` (the proxy's path), so `local` points back at
/// the folder. `-copyts` keeps the output's media timeline (measured: the
/// first chunk's audio starts at the HLS audio's first timestamp).
async fn start_tap(dir: &std::path::Path) -> Result<Child, std::io::Error> {
    #[cfg(unix)]
    if !dir.join("local").exists() {
        std::os::unix::fs::symlink(".", dir.join("local"))?;
    }
    let asr = dir.join(ASR_DIR);
    let mut cmd = Command::new(ffmpeg_bin());
    cmd.kill_on_drop(true)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .args([
            "-hide_banner",
            "-loglevel",
            "warning",
            "-copyts",
            "-live_start_index",
            "0",
            "-i",
        ])
        .arg(dir.join("master.m3u8"))
        .args([
            "-map",
            "0:a:0",
            "-vn",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-c:a",
            "pcm_s16le",
            "-f",
            "segment",
            "-segment_time",
            &CHUNK_SEC.to_string(),
            "-segment_list_type",
            "csv",
            "-segment_list",
        ])
        .arg(asr.join(CHUNK_LIST))
        .arg(asr.join("chunk_%05d.wav"));
    spawn_remux(cmd)
}

/// The audio tap's folder inside the remux directory.
pub const ASR_DIR: &str = "asr";
/// The tap's list of closed chunks: `file,start,end` per line.
pub const CHUNK_LIST: &str = "chunks.csv";
/// Length of one tap chunk in seconds.
pub const CHUNK_SEC: u32 = 5;

/// One closed audio chunk of the tap, on the HLS output's timeline.
///
/// `end_sec` is exact. `start_sec` isn't always: the first chunk is listed
/// from 0 even when the stream's audio starts later (measured: listed 0.0,
/// audio from 0.95 s). Its true start is `end_sec` minus its WAV's length.
#[derive(Debug, Clone, PartialEq)]
pub struct AudioChunk {
    pub file: String,
    pub start_sec: f64,
    pub end_sec: f64,
}

/// The chunks listed in the tap's CSV list (a line is written once its
/// chunk is closed). Malformed lines are skipped.
pub fn read_chunk_list(text: &str) -> Vec<AudioChunk> {
    text.lines()
        .filter_map(|line| {
            let mut parts = line.trim().split(',');
            let file = parts.next()?.trim();
            let start_sec = parts.next()?.trim().parse::<f64>().ok()?;
            let end_sec = parts.next()?.trim().parse::<f64>().ok()?;
            let plain = !file.is_empty()
                && file
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.');
            (plain && end_sec > start_sec).then(|| AudioChunk {
                file: file.to_string(),
                start_sec,
                end_sec,
            })
        })
        .collect()
}

/// ffprobe names HEVC `hevc`; some sources say `h265`.
pub fn is_hevc(codec: &str) -> bool {
    codec.eq_ignore_ascii_case("hevc") || codec.eq_ignore_ascii_case("h265")
}

fn spawn_remux(mut cmd: Command) -> Result<Child, std::io::Error> {
    // Always drained (an unread pipe once filled up and blocked ffmpeg), and
    // logged at debug with URLs redacted (they carry credentials).
    let mut child = cmd.stderr(std::process::Stdio::piped()).spawn()?;
    if let Some(stderr) = child.stderr.take() {
        tokio::spawn(async move {
            use tokio::io::AsyncBufReadExt;
            let mut lines = tokio::io::BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                tracing::debug!(line = %nova_core::redact_urls(&line), "ffmpeg");
            }
        });
    }
    Ok(child)
}

impl Drop for RemuxSession {
    fn drop(&mut self) {
        // `kill_on_drop` on the Command builder ensures the child is killed
        // when `self.child` drops. The TempDir cleans the directory.
        tracing::debug!(dir = ?self.dir.path(), "remux session dropped");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Smoke test that ffmpeg is at least on PATH; the full lifecycle is
    // exercised by the hls-proxy integration tests.
    #[cfg(unix)]
    #[tokio::test]
    async fn noisy_process_cannot_block_on_stderr() {
        let mut cmd = Command::new("sh");
        cmd.args(["-c", "dd if=/dev/zero bs=1024 count=1024 >&2"])
            .kill_on_drop(true)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::piped());
        let mut child = spawn_remux(cmd).unwrap();
        let result = tokio::time::timeout(Duration::from_secs(2), child.wait()).await;
        assert!(
            result.is_ok(),
            "an undrained stderr pipe stalled the remuxer"
        );
        assert!(result.unwrap().unwrap().success());
    }

    #[test]
    fn the_chunk_list_reads_closed_chunks() {
        let list = "chunk_00000.wav,0.000000,5.002000\nchunk_00001.wav,5.002000,10.000000\n\
                    ../x.wav,1,2\nbroken\n";
        assert_eq!(
            read_chunk_list(list),
            vec![
                AudioChunk {
                    file: "chunk_00000.wav".into(),
                    start_sec: 0.0,
                    end_sec: 5.002
                },
                AudioChunk {
                    file: "chunk_00001.wav".into(),
                    start_sec: 5.002,
                    end_sec: 10.0
                },
            ]
        );
    }

    /// The tap and the HLS output come from one ffmpeg run on one timeline.
    #[tokio::test]
    async fn the_audio_tap_writes_chunks_beside_the_hls() {
        if Command::new(ffmpeg_bin())
            .arg("-version")
            .output()
            .await
            .is_err()
        {
            eprintln!("ffmpeg not available on PATH; skipping");
            return;
        }
        let src = tempfile::tempdir().unwrap();
        let input = src.path().join("in.ts");
        let made = Command::new(ffmpeg_bin())
            .args(["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i"])
            .arg("testsrc=size=320x240:rate=25:duration=12")
            .args(["-f", "lavfi", "-i", "sine=frequency=440:duration=12"])
            .args(["-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac"])
            .arg(&input)
            .status()
            .await
            .unwrap();
        assert!(made.success());
        // Served over HTTP like a provider stream (the remux's reconnect
        // options don't apply to a file).
        let url = serve_once(std::fs::read(&input).unwrap()).await;
        let session = RemuxSession::start(
            &url,
            PlaybackRoute::RemuxHls,
            Duration::from_secs(20),
            Some("h264"),
            true,
        )
        .await
        .unwrap();
        let mut session = session;
        assert!(session.start_audio_tap().await);
        let asr = session.asr_dir().expect("tap folder");
        let deadline = Instant::now() + Duration::from_secs(20);
        let chunks = loop {
            let text = fs::read_to_string(asr.join(CHUNK_LIST))
                .await
                .unwrap_or_default();
            let chunks = read_chunk_list(&text);
            if chunks.len() >= 2 || Instant::now() > deadline {
                break chunks;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        };
        assert!(chunks.len() >= 2, "{chunks:?}");
        // Gapless, about a chunk long each; a chunk's audio ends at its end.
        // (`session` lives on: the tap reads its output.)
        assert!((chunks[1].start_sec - chunks[0].end_sec).abs() < 0.01);
        let wav_sec = |bytes: u64| (bytes - 44) as f64 / 32_000.0;
        let second = fs::metadata(asr.join(&chunks[1].file)).await.unwrap();
        let true_start = chunks[1].end_sec - wav_sec(second.len());
        assert!(
            (true_start - chunks[1].start_sec).abs() < 0.05,
            "{chunks:?} {true_start}"
        );
        assert!((wav_sec(second.len()) - f64::from(CHUNK_SEC)).abs() < 0.2);
    }

    /// Serve `body` to the first request on a local port; its URL.
    async fn serve_once(body: Vec<u8>) -> String {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/in.ts", listener.local_addr().unwrap());
        tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = [0u8; 4096];
            let _ = socket.read(&mut request).await;
            let head = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: video/mp2t\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            let _ = socket.write_all(head.as_bytes()).await;
            let _ = socket.write_all(&body).await;
        });
        url
    }

    /// A channel without sound still remuxes: only the tap has nothing.
    #[tokio::test]
    async fn a_silent_channel_remuxes_with_a_tap() {
        if Command::new(ffmpeg_bin())
            .arg("-version")
            .output()
            .await
            .is_err()
        {
            eprintln!("ffmpeg not available on PATH; skipping");
            return;
        }
        let src = tempfile::tempdir().unwrap();
        let input = src.path().join("in.ts");
        let made = Command::new(ffmpeg_bin())
            .args(["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i"])
            .arg("testsrc=size=320x240:rate=25:duration=4")
            .args(["-c:v", "libx264", "-preset", "ultrafast", "-g", "25"])
            .arg(&input)
            .status()
            .await
            .unwrap();
        assert!(made.success());
        let url = serve_once(std::fs::read(&input).unwrap()).await;
        let session = RemuxSession::start(
            &url,
            PlaybackRoute::RemuxHls,
            Duration::from_secs(20),
            Some("h264"),
            true,
        )
        .await;
        let mut session = session.expect("a silent channel still remuxes");
        // Its tap has no sound to write; it fails alone.
        session.start_audio_tap().await;
    }

    #[tokio::test]
    async fn ffmpeg_binary_resolves() {
        let out = Command::new(ffmpeg_bin()).arg("-version").output().await;
        // If ffmpeg isn't installed on the test machine, skip - CI installs it.
        if out.is_err() {
            eprintln!("ffmpeg not available on PATH; skipping");
            return;
        }
        assert!(out.unwrap().status.success());
    }
}
