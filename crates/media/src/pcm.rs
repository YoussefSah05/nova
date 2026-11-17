//! Float PCM in and out of ffmpeg, for the dubbing pipeline.
//!
//! - [`decode`] reads any input's first audio stream as interleaved f32 at a chosen
//!   rate and channel count, through a stdout pipe (no temp file).
//! - [`write_wav`] writes 32-bit float WAV in Rust, so the worker and ffmpeg can read
//!   the stems without a lossy step.
//! - [`change_tempo`] runs samples through `atempo` (pitch kept), the fitting
//!   ladder's last resort.
//! - [`mux_dub`] writes an MKV holding the source video, the dub tracks (AAC, after a
//!   sample-peak limiter) and the original audio.
//! - [`decode_span`], [`limit`], [`hls_pcm_segment`] and [`hls_original_segment`]
//!   serve a dub to the player as it is made: one HLS audio segment per 4 s, PCM in
//!   MPEG-TS (SMPTE 302M) so segments made one at a time join without the gap and
//!   click each AAC segment's encoder priming leaves (measured in mpv: sync exact,
//!   output bit-identical to the source).

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use thiserror::Error;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;
use tokio::time::timeout;

use crate::ffmpeg_bin;

#[derive(Debug, Error)]
pub enum PcmError {
    #[error("ffmpeg timed out after {0:?}")]
    Timeout(Duration),
    #[error("ffmpeg exited with status {0:?}: {1}")]
    Failed(Option<i32>, String),
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("invalid audio: {0}")]
    Invalid(&'static str),
}

/// Interleaved float samples.
#[derive(Debug, Clone, PartialEq)]
pub struct Pcm {
    pub samples: Vec<f32>,
    pub rate: u32,
    pub channels: u16,
}

impl Pcm {
    pub fn silent(rate: u32, channels: u16, frames: usize) -> Self {
        Self {
            samples: vec![0.0; frames * channels as usize],
            rate,
            channels,
        }
    }

    pub fn frames(&self) -> usize {
        self.samples.len() / self.channels.max(1) as usize
    }

    pub fn seconds(&self) -> f64 {
        self.frames() as f64 / self.rate as f64
    }
}

/// Decode the first audio stream of `input` to `rate` Hz, `channels` channels.
pub async fn decode(
    input: &Path,
    rate: u32,
    channels: u16,
    deadline: Duration,
) -> Result<Pcm, PcmError> {
    let mut cmd = quiet_ffmpeg();
    cmd.arg("-i")
        .arg(input)
        // Pad from time zero, so audio that starts late (or behind an edit list)
        // keeps its place against the video.
        .args([
            "-vn",
            "-map",
            "0:a:0",
            "-af",
            "aresample=async=1:first_pts=0",
            "-ac",
        ])
        .arg(channels.to_string())
        .arg("-ar")
        .arg(rate.to_string())
        .args(["-f", "f32le", "pipe:1"])
        .stdout(Stdio::piped());
    let output = match timeout(deadline, cmd.output()).await {
        Ok(result) => result?,
        Err(_) => return Err(PcmError::Timeout(deadline)),
    };
    if !output.status.success() {
        return Err(failed(output.status.code(), &output.stderr));
    }
    Ok(Pcm {
        samples: f32_samples(&output.stdout)?,
        rate,
        channels,
    })
}

/// Write `pcm` as a 32-bit float WAV. The whole file is built in memory and WAV
/// sizes are 32-bit, so this suits titles up to about 3 h at 48 kHz stereo; long
/// titles move to streamed writes in D2.
pub async fn write_wav(path: &Path, pcm: &Pcm) -> Result<(), PcmError> {
    tokio::fs::write(path, wav_f32_bytes(pcm)).await?;
    Ok(())
}

/// Play `pcm` `factor` times faster with its pitch kept (`atempo`, WSOLA).
pub async fn change_tempo(pcm: &Pcm, factor: f64, deadline: Duration) -> Result<Pcm, PcmError> {
    if !(0.5..=2.0).contains(&factor) {
        return Err(PcmError::Invalid("tempo factor outside 0.5–2.0"));
    }
    let args = [
        "-af".to_string(),
        format!("atempo={factor:.4}"),
        "-f".into(),
        "f32le".into(),
    ];
    let out = pipe_through(pcm, &args, deadline, "atempo failed").await?;
    Ok(Pcm {
        samples: f32_samples(&out)?,
        rate: pcm.rate,
        channels: pcm.channels,
    })
}

/// Run `pcm` through ffmpeg with `out_args` (filters, then the output format) and
/// return what it writes to stdout.
async fn pipe_through(
    pcm: &Pcm,
    out_args: &[String],
    deadline: Duration,
    what: &str,
) -> Result<Vec<u8>, PcmError> {
    let mut cmd = quiet_ffmpeg();
    cmd.args(["-f", "f32le", "-ar"])
        .arg(pcm.rate.to_string())
        .arg("-ac")
        .arg(pcm.channels.to_string())
        .args(["-i", "pipe:0"])
        .args(out_args)
        .arg("pipe:1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        // Nothing reads stderr while the pipes stream, so it must not fill up.
        .stderr(Stdio::null());
    let mut child = cmd.spawn()?;
    let mut stdin = child.stdin.take().ok_or(PcmError::Invalid("no stdin"))?;
    let mut stdout = child.stdout.take().ok_or(PcmError::Invalid("no stdout"))?;
    let input: Vec<u8> = pcm.samples.iter().flat_map(|s| s.to_le_bytes()).collect();
    let work = async {
        // Write and read together: ffmpeg's output would fill the pipe otherwise.
        let write = async {
            stdin.write_all(&input).await?;
            drop(stdin);
            Ok::<_, std::io::Error>(())
        };
        let mut out = Vec::new();
        let read = stdout.read_to_end(&mut out);
        let (written, read) = tokio::join!(write, read);
        written?;
        read?;
        let status = child.wait().await?;
        Ok::<_, std::io::Error>((status, out))
    };
    let (status, out) = match timeout(deadline, work).await {
        Ok(result) => result?,
        Err(_) => return Err(PcmError::Timeout(deadline)),
    };
    if !status.success() {
        return Err(PcmError::Failed(status.code(), what.into()));
    }
    Ok(out)
}

/// Decode `duration` seconds of `input`'s audio track `track` (0-based among audio
/// tracks) from `from` seconds, to `rate` Hz and `channels` channels. `input` may be
/// a path or a URL ffmpeg reads.
pub async fn decode_span(
    input: &OsStr,
    track: u32,
    from: f64,
    duration: f64,
    rate: u32,
    channels: u16,
    deadline: Duration,
) -> Result<Pcm, PcmError> {
    let mut cmd = quiet_ffmpeg();
    cmd.args([
        "-ss",
        &format!("{:.3}", from.max(0.0)),
        "-t",
        &format!("{duration:.3}"),
    ])
    .arg("-i")
    .arg(input)
    .args([
        "-vn",
        "-map",
        &format!("0:a:{track}"),
        "-af",
        "aresample=async=1:first_pts=0",
    ])
    .args(["-ac", &channels.to_string(), "-ar", &rate.to_string()])
    .args(["-f", "f32le", "pipe:1"])
    .stdout(Stdio::piped());
    let output = match timeout(deadline, cmd.output()).await {
        Ok(result) => result?,
        Err(_) => return Err(PcmError::Timeout(deadline)),
    };
    if !output.status.success() {
        return Err(failed(output.status.code(), &output.stderr));
    }
    let mut pcm = Pcm {
        samples: f32_samples(&output.stdout)?,
        rate,
        channels,
    };
    // Exactly the span: pad a short read (the title's end) with silence.
    let frames = (duration * rate as f64).round() as usize;
    pcm.samples.resize(frames * channels as usize, 0.0);
    Ok(pcm)
}

/// `pcm` after the same sample-peak limiter as [`mux_dub`] (ceiling [`LIMIT_DBFS`]).
pub async fn limit(pcm: &Pcm, deadline: Duration) -> Result<Pcm, PcmError> {
    let args = [
        "-af".to_string(),
        limiter_filter(),
        "-f".into(),
        "f32le".into(),
    ];
    let out = pipe_through(pcm, &args, deadline, "limiter failed").await?;
    let mut limited = Pcm {
        samples: f32_samples(&out)?,
        rate: pcm.rate,
        channels: pcm.channels,
    };
    limited.samples.resize(pcm.samples.len(), 0.0);
    Ok(limited)
}

/// Sample rate of HLS dub segments.
pub const HLS_RATE: u32 = 48_000;

/// One HLS audio segment of `pcm` (48 kHz stereo), timestamps starting at
/// `start_sec`: SMPTE 302M PCM in MPEG-TS, no mux delay.
pub async fn hls_pcm_segment(
    pcm: &Pcm,
    start_sec: f64,
    deadline: Duration,
) -> Result<Vec<u8>, PcmError> {
    if pcm.rate != HLS_RATE || pcm.channels != 2 {
        return Err(PcmError::Invalid("HLS segments are 48 kHz stereo"));
    }
    let out = pipe_through(pcm, &ts_args(start_sec), deadline, "segment failed").await?;
    if out.is_empty() {
        return Err(PcmError::Invalid("empty segment"));
    }
    Ok(out)
}

/// The original audio of `[from, from + duration)` as an HLS segment like
/// [`hls_pcm_segment`]'s, for spans the dub has not reached.
pub async fn hls_original_segment(
    input: &OsStr,
    track: u32,
    from: f64,
    duration: f64,
    deadline: Duration,
) -> Result<Vec<u8>, PcmError> {
    let pcm = decode_span(input, track, from, duration, HLS_RATE, 2, deadline).await?;
    hls_pcm_segment(&pcm, from, deadline).await
}

fn ts_args(start_sec: f64) -> Vec<String> {
    [
        "-c:a",
        "s302m",
        "-strict",
        "-2",
        "-f",
        "mpegts",
        "-muxdelay",
        "0",
        "-muxpreload",
        "0",
        "-output_ts_offset",
    ]
    .iter()
    .map(|s| s.to_string())
    .chain([format!("{start_sec:.6}")])
    .collect()
}

fn limiter_filter() -> String {
    let ceiling = 10f64.powf(LIMIT_DBFS / 20.0);
    format!("alimiter=limit={ceiling:.4}:level=false:attack=5:release=50:latency=true")
}

/// One dub track for [`mux_dub`].
#[derive(Debug, Clone)]
pub struct DubTrack {
    pub audio: PathBuf,
    /// ISO 639-2 code, e.g. `fra`.
    pub language: String,
    pub title: String,
}

/// Sample-peak ceiling of the final limiter, in dBFS.
pub const LIMIT_DBFS: f64 = -1.5;

/// Write `out` (MKV): `video`'s first video stream copied, each dub as AAC 192 kb/s
/// after a sample-peak limiter at [`LIMIT_DBFS`], then `video`'s first audio stream
/// copied as "Original". The first dub is the default track.
pub async fn mux_dub(
    video: &Path,
    dubs: &[DubTrack],
    out: &Path,
    deadline: Duration,
) -> Result<(), PcmError> {
    let mut cmd = quiet_ffmpeg();
    cmd.args(mux_args(video, dubs, out));
    let output = match timeout(deadline, cmd.output()).await {
        Ok(result) => result?,
        Err(_) => return Err(PcmError::Timeout(deadline)),
    };
    if !output.status.success() {
        return Err(failed(output.status.code(), &output.stderr));
    }
    Ok(())
}

fn mux_args(video: &Path, dubs: &[DubTrack], out: &Path) -> Vec<String> {
    let mut args = vec!["-i".to_string(), video.to_string_lossy().into_owned()];
    for dub in dubs {
        args.extend(["-i".to_string(), dub.audio.to_string_lossy().into_owned()]);
    }
    args.extend(["-map".into(), "0:v:0".into()]);
    for i in 0..dubs.len() {
        args.extend(["-map".into(), format!("{}:a:0", i + 1)]);
    }
    args.extend(["-map".into(), "0:a:0".into(), "-c:v".into(), "copy".into()]);
    for (i, dub) in dubs.iter().enumerate() {
        args.extend([
            format!("-filter:a:{i}"),
            limiter_filter(),
            format!("-c:a:{i}"),
            "aac".into(),
            format!("-b:a:{i}"),
            "192k".into(),
            format!("-metadata:s:a:{i}"),
            format!("language={}", dub.language),
            format!("-metadata:s:a:{i}"),
            format!("title={}", dub.title),
            format!("-disposition:a:{i}"),
            if i == 0 { "default" } else { "0" }.into(),
        ]);
    }
    let original = dubs.len();
    args.extend([
        format!("-c:a:{original}"),
        "copy".into(),
        format!("-metadata:s:a:{original}"),
        "title=Original".into(),
        format!("-disposition:a:{original}"),
        "0".into(),
        "-y".into(),
        out.to_string_lossy().into_owned(),
    ]);
    args
}

fn quiet_ffmpeg() -> Command {
    let mut cmd = Command::new(ffmpeg_bin());
    cmd.kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .args(["-hide_banner", "-loglevel", "error", "-nostdin"]);
    cmd
}

/// Local files only reach these helpers, so ffmpeg's message is safe to keep (it
/// carries no provider URL); it is cut to one short line.
fn failed(code: Option<i32>, stderr: &[u8]) -> PcmError {
    let text = String::from_utf8_lossy(stderr);
    let line = text
        .lines()
        .last()
        .unwrap_or("")
        .chars()
        .take(300)
        .collect();
    PcmError::Failed(code, line)
}

fn f32_samples(bytes: &[u8]) -> Result<Vec<f32>, PcmError> {
    if !bytes.len().is_multiple_of(4) {
        return Err(PcmError::Invalid("truncated f32 PCM"));
    }
    Ok(bytes
        .chunks_exact(4)
        .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]]))
        .collect())
}

/// A WAVE_FORMAT_IEEE_FLOAT file: RIFF header, `fmt ` chunk (format 3), `data`.
fn wav_f32_bytes(pcm: &Pcm) -> Vec<u8> {
    let data_size = (pcm.samples.len() * 4) as u32;
    let block_align = pcm.channels * 4;
    let mut wav = Vec::with_capacity(44 + data_size as usize);
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(36 + data_size).to_le_bytes());
    wav.extend_from_slice(b"WAVEfmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&3u16.to_le_bytes());
    wav.extend_from_slice(&pcm.channels.to_le_bytes());
    wav.extend_from_slice(&pcm.rate.to_le_bytes());
    wav.extend_from_slice(&(pcm.rate * block_align as u32).to_le_bytes());
    wav.extend_from_slice(&block_align.to_le_bytes());
    wav.extend_from_slice(&32u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_size.to_le_bytes());
    for sample in &pcm.samples {
        wav.extend_from_slice(&sample.to_le_bytes());
    }
    wav
}

#[cfg(test)]
mod tests {
    use super::*;

    const DEADLINE: Duration = Duration::from_secs(30);

    fn tone(rate: u32, seconds: f64) -> Pcm {
        let frames = (rate as f64 * seconds) as usize;
        Pcm {
            samples: (0..frames)
                .map(|i| 0.5 * (i as f32 * 440.0 * std::f32::consts::TAU / rate as f32).sin())
                .collect(),
            rate,
            channels: 1,
        }
    }

    #[tokio::test]
    async fn a_float_wav_round_trips_through_ffmpeg() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("tone.wav");
        let pcm = tone(24_000, 0.5);
        write_wav(&path, &pcm).await.unwrap();
        let back = decode(&path, 24_000, 1, DEADLINE).await.unwrap();
        assert_eq!(back.frames(), pcm.frames());
        let worst = pcm
            .samples
            .iter()
            .zip(&back.samples)
            .map(|(a, b)| (a - b).abs())
            .fold(0.0f32, f32::max);
        assert!(worst < 1e-6, "samples changed by {worst}");
    }

    fn stereo_ramp(seconds: f64) -> Pcm {
        // A slow ramp per channel: any shift or gap shows up as a sample error.
        let frames = (HLS_RATE as f64 * seconds) as usize;
        let samples = (0..frames)
            .flat_map(|i| {
                let x = i as f32 / frames as f32;
                [0.8 * x - 0.4, 0.4 - 0.8 * x]
            })
            .collect();
        Pcm {
            samples,
            rate: HLS_RATE,
            channels: 2,
        }
    }

    #[tokio::test]
    async fn an_hls_segment_keeps_its_samples_and_starts_at_its_time() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("seg.ts");
        let pcm = stereo_ramp(4.0);
        tokio::fs::write(&path, hls_pcm_segment(&pcm, 8.0, DEADLINE).await.unwrap())
            .await
            .unwrap();
        let probe = std::process::Command::new(crate::ffprobe_bin())
            .args([
                "-v",
                "error",
                "-show_entries",
                "format=start_time",
                "-of",
                "csv=p=0",
            ])
            .arg(&path)
            .output()
            .unwrap();
        let start: f64 = String::from_utf8_lossy(&probe.stdout)
            .trim()
            .parse()
            .unwrap();
        assert!((start - 8.0).abs() < 1e-3, "segment starts at {start}");
        let back = decode(&path, HLS_RATE, 2, DEADLINE).await.unwrap();
        assert_eq!(back.samples.len(), pcm.samples.len());
        let worst = pcm
            .samples
            .iter()
            .zip(&back.samples)
            .map(|(a, b)| (a - b).abs())
            .fold(0.0f32, f32::max);
        assert!(worst < 1e-4, "samples changed by {worst}");
    }

    #[tokio::test]
    async fn a_span_is_cut_exactly_and_padded_past_the_end() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("ramp.wav");
        let pcm = stereo_ramp(3.0);
        write_wav(&path, &pcm).await.unwrap();
        let span = decode_span(path.as_os_str(), 0, 1.0, 1.0, HLS_RATE, 2, DEADLINE)
            .await
            .unwrap();
        let from = HLS_RATE as usize * 2;
        assert_eq!(span.samples.len(), from);
        let worst = pcm.samples[from..2 * from]
            .iter()
            .zip(&span.samples)
            .map(|(a, b)| (a - b).abs())
            .fold(0.0f32, f32::max);
        assert!(worst < 1e-6, "span shifted by {worst}");
        let tail = decode_span(path.as_os_str(), 0, 2.5, 1.0, HLS_RATE, 2, DEADLINE)
            .await
            .unwrap();
        assert_eq!(tail.samples.len(), from);
        assert!(tail.samples[from / 2 + 2..].iter().all(|s| *s == 0.0));
    }

    #[tokio::test]
    async fn the_limiter_keeps_peaks_under_the_ceiling_and_the_length() {
        let mut pcm = stereo_ramp(1.0);
        for s in &mut pcm.samples {
            *s *= 3.0;
        }
        let limited = limit(&pcm, DEADLINE).await.unwrap();
        assert_eq!(limited.samples.len(), pcm.samples.len());
        let ceiling = 10f32.powf(LIMIT_DBFS as f32 / 20.0);
        let peak = limited.samples.iter().fold(0.0f32, |m, s| m.max(s.abs()));
        assert!(peak <= ceiling + 1e-3, "peak {peak} over {ceiling}");
    }

    #[tokio::test]
    async fn decoding_resamples_and_upmixes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("tone.wav");
        write_wav(&path, &tone(24_000, 1.0)).await.unwrap();
        let back = decode(&path, 48_000, 2, DEADLINE).await.unwrap();
        assert_eq!((back.rate, back.channels), (48_000, 2));
        assert!((back.seconds() - 1.0).abs() < 0.01, "{}", back.seconds());
    }

    #[tokio::test]
    async fn tempo_shortens_by_its_factor() {
        let pcm = tone(24_000, 2.0);
        let faster = change_tempo(&pcm, 1.15, DEADLINE).await.unwrap();
        let expected = 2.0 / 1.15;
        assert!(
            (faster.seconds() - expected).abs() < 0.03,
            "{} vs {expected}",
            faster.seconds()
        );
        assert!(change_tempo(&pcm, 3.0, DEADLINE).await.is_err());
    }

    #[test]
    fn mux_maps_dubs_first_and_copies_the_original() {
        let dubs = [
            DubTrack {
                audio: "fr.wav".into(),
                language: "fra".into(),
                title: "Français (AI dub)".into(),
            },
            DubTrack {
                audio: "ar.wav".into(),
                language: "ara".into(),
                title: "العربية (AI dub)".into(),
            },
        ];
        let args = mux_args(Path::new("film.mov"), &dubs, Path::new("out.mkv")).join(" ");
        assert!(args.starts_with("-i film.mov -i fr.wav -i ar.wav"));
        assert!(args.contains("-map 0:v:0 -map 1:a:0 -map 2:a:0 -map 0:a:0 -c:v copy"));
        assert!(args.contains("-c:a:0 aac") && args.contains("-c:a:1 aac"));
        assert!(args.contains("-c:a:2 copy -metadata:s:a:2 title=Original"));
        assert!(args.contains("-disposition:a:0 default") && args.contains("-disposition:a:1 0"));
        assert!(args.contains("alimiter=limit=0.8414"));
        // The limiter's lookahead is compensated, so dubs stay in sync with the video.
        assert!(args.contains(":latency=true"));
        assert!(args.ends_with("-y out.mkv"));
    }
}
