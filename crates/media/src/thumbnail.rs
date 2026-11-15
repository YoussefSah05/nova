//! Seek-bar thumbnails: one small JPEG per position, taken from the nearest
//! keyframe so each one costs a short ranged read rather than a full decode.
//!
//! For a network file every tile opens its own short connection, so callers
//! run them one at a time and stop after a few failures (see the desktop
//! thumbnail session).

use std::path::Path;
use std::time::Duration;

use thiserror::Error;
use tokio::time::timeout;

use crate::audio::base_ffmpeg;

/// One tile per this many seconds of runtime.
pub const SECONDS_PER_TILE: f64 = 10.0;
pub const MIN_TILES: usize = 10;
pub const MAX_TILES: usize = 100;
/// Tile width in pixels; the height follows the aspect ratio.
pub const TILE_WIDTH: u32 = 160;

#[derive(Debug, Error)]
pub enum ThumbnailError {
    #[error("ffmpeg timed out after {0:?}")]
    Timeout(Duration),
    /// The status only: ffmpeg's stderr can contain authenticated URLs.
    #[error("ffmpeg exited with status {0:?}")]
    Failed(Option<i32>),
    #[error("ffmpeg wrote no image")]
    Empty,
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
}

/// How many tiles to make for a runtime.
pub fn tile_count(duration_sec: f64) -> usize {
    if !duration_sec.is_finite() || duration_sec <= 0.0 {
        return 0;
    }
    ((duration_sec / SECONDS_PER_TILE).round() as usize).clamp(MIN_TILES, MAX_TILES)
}

/// The time each tile shows: the middle of its share of the runtime.
pub fn tile_time(duration_sec: f64, count: usize, index: usize) -> f64 {
    let share = duration_sec / count as f64;
    share * (index as f64 + 0.5)
}

/// Tile indices from coarse to fine (0, n/2, n/4, 3n/4, n/8, ...), so a
/// sparse but evenly spread preview exists early.
pub fn coarse_to_fine(count: usize) -> Vec<usize> {
    let mut order = Vec::with_capacity(count);
    let mut taken = vec![false; count];
    let mut step = count.next_power_of_two();
    while step >= 1 && order.len() < count {
        let mut i = 0;
        while i < count {
            if !taken[i] {
                taken[i] = true;
                order.push(i);
            }
            i += step;
        }
        step /= 2;
    }
    order
}

/// Arguments after the input options.
///
/// - The seek goes before `-i`, so ffmpeg seeks in the container instead of
///   decoding up to the position, and `-skip_frame nokey` decodes keyframes
///   only: one tile reads about the keyframe (~200 KB measured over HTTP).
/// - `-noaccurate_seek -copyts` keep the keyframe at or before the position.
///   Without them ffmpeg drops it as "before the start" and, past a file's
///   last keyframe, exits successfully having written nothing.
/// - The JPEG encoder rejects limited-range video, which most files are, so
///   the scale converts to full range first.
fn thumbnail_args(input: &str, at_sec: f64, out_jpg: &Path) -> Vec<String> {
    vec![
        "-skip_frame".into(),
        "nokey".into(),
        "-noaccurate_seek".into(),
        "-copyts".into(),
        "-ss".into(),
        format!("{:.3}", at_sec.max(0.0)),
        "-i".into(),
        input.into(),
        "-an".into(),
        "-sn".into(),
        "-dn".into(),
        "-frames:v".into(),
        "1".into(),
        "-vf".into(),
        format!("scale={TILE_WIDTH}:-2:out_range=full,format=yuvj420p"),
        "-q:v".into(),
        "5".into(),
        // The caller owns the output path.
        "-y".into(),
        out_jpg.to_string_lossy().into_owned(),
    ]
}

/// Write one tile for `at_sec` of `input` (a URL or a local path) to `out_jpg`.
pub async fn extract_thumbnail(
    input: &str,
    at_sec: f64,
    out_jpg: &Path,
    deadline: Duration,
) -> Result<(), ThumbnailError> {
    let mut cmd = base_ffmpeg(input);
    cmd.args(thumbnail_args(input, at_sec, out_jpg));
    let output = match timeout(deadline, cmd.output()).await {
        Ok(result) => result?,
        Err(_) => return Err(ThumbnailError::Timeout(deadline)),
    };
    if !output.status.success() {
        return Err(ThumbnailError::Failed(output.status.code()));
    }
    match tokio::fs::metadata(out_jpg).await {
        Ok(meta) if meta.len() > 0 => Ok(()),
        _ => Err(ThumbnailError::Empty),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tile_count_is_one_per_ten_seconds_within_bounds() {
        assert_eq!(tile_count(0.0), 0);
        assert_eq!(tile_count(f64::NAN), 0);
        assert_eq!(tile_count(30.0), MIN_TILES);
        assert_eq!(tile_count(450.0), 45);
        assert_eq!(tile_count(7_200.0), MAX_TILES);
    }

    #[test]
    fn tile_times_sit_in_the_middle_of_each_share() {
        assert_eq!(tile_time(100.0, 10, 0), 5.0);
        assert_eq!(tile_time(100.0, 10, 9), 95.0);
    }

    #[test]
    fn coarse_to_fine_visits_every_tile_once_spreading_early() {
        for count in [1, 2, 7, 10, 64, 100] {
            let order = coarse_to_fine(count);
            let mut sorted = order.clone();
            sorted.sort_unstable();
            assert_eq!(sorted, (0..count).collect::<Vec<_>>(), "count {count}");
        }
        assert_eq!(&coarse_to_fine(8)[..4], &[0, 4, 2, 6]);
    }

    #[test]
    fn the_seek_comes_before_the_input() {
        let args = thumbnail_args("http://h/x.mkv", 12.5, Path::new("/t/a.jpg"));
        let ss = args.iter().position(|a| a == "-ss").unwrap();
        let input = args.iter().position(|a| a == "-i").unwrap();
        assert!(ss < input);
        assert_eq!(args[ss + 1], "12.500");
        assert_eq!(args.last().unwrap(), "/t/a.jpg");
    }

    /// Runs only where ffmpeg is installed: renders a short test clip, then
    /// takes a tile from the middle of it.
    #[tokio::test]
    async fn extracts_a_tile_from_a_local_clip() {
        let ffmpeg = crate::ffmpeg_bin();
        if std::process::Command::new(&ffmpeg)
            .arg("-version")
            .output()
            .is_err()
        {
            eprintln!("ffmpeg not found; skipping");
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let clip = dir.path().join("clip.mp4");
        let made = std::process::Command::new(&ffmpeg)
            .args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc=duration=6:size=320x180:rate=25",
                "-g",
                "25",
                "-pix_fmt",
                "yuv420p",
            ])
            .arg(&clip)
            .status()
            .unwrap();
        if !made.success() {
            eprintln!("ffmpeg cannot encode the test clip; skipping");
            return;
        }
        // The middle, and past the last keyframe (5 s), where an exact seek
        // would drop every frame.
        for at in [3.0, 5.9] {
            let out = dir.path().join(format!("tile-{at}.jpg"));
            extract_thumbnail(clip.to_str().unwrap(), at, &out, Duration::from_secs(20))
                .await
                .unwrap_or_else(|e| panic!("tile at {at}: {e}"));
            let bytes = std::fs::read(&out).unwrap();
            assert_eq!(&bytes[..2], &[0xFF, 0xD8], "JPEG magic at {at}");
        }
    }
}
