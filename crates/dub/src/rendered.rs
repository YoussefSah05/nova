//! The windows of a dub track rendered so far, on disk, and the audio of any
//! span cut from them: what the player's dub track is served from.
//!
//! Each window is one file of raw interleaved f32 at 48 kHz stereo, named by its
//! span in milliseconds (`w-{from}-{to}.f32`), written whole and renamed into
//! place, so a reader never sees half a window and a track resumes from what is
//! on disk.

use std::collections::BTreeMap;
use std::io::SeekFrom;
use std::path::{Path, PathBuf};

use nova_media::pcm::Pcm;
use tokio::io::{AsyncReadExt, AsyncSeekExt};

use crate::window::Window;

/// Sample rate of rendered windows.
pub const RATE: u32 = 48_000;
/// Channels of rendered windows.
pub const CHANNELS: u16 = 2;
const FRAME_BYTES: u64 = CHANNELS as u64 * 4;

/// The rendered windows of one dub track (one title, audio track, language and
/// voice route).
#[derive(Debug, Default)]
pub struct Rendered {
    dir: PathBuf,
    /// By start in ms: (end in ms, file).
    windows: BTreeMap<u64, (u64, PathBuf)>,
}

impl Rendered {
    /// The windows already in `dir` (created if missing).
    pub async fn open(dir: &Path) -> std::io::Result<Self> {
        tokio::fs::create_dir_all(dir).await?;
        let mut windows = BTreeMap::new();
        let mut entries = tokio::fs::read_dir(dir).await?;
        while let Some(entry) = entries.next_entry().await? {
            let name = entry.file_name();
            let Some((from, to)) = parse_name(&name.to_string_lossy()) else {
                continue;
            };
            windows.insert(from, (to, entry.path()));
        }
        Ok(Self {
            dir: dir.to_path_buf(),
            windows,
        })
    }

    /// Store a rendered window (48 kHz stereo, the window's length).
    pub async fn store(&mut self, window: Window, track: &Pcm) -> std::io::Result<()> {
        if track.rate != RATE || track.channels != CHANNELS {
            return Err(std::io::Error::other("rendered windows are 48 kHz stereo"));
        }
        let (from, to) = (ms(window.from), ms(window.to));
        let path = self.dir.join(format!("w-{from}-{to}.f32"));
        let partial = self.dir.join(format!("w-{from}-{to}.part"));
        let bytes: Vec<u8> = track.samples.iter().flat_map(|s| s.to_le_bytes()).collect();
        tokio::fs::write(&partial, bytes).await?;
        tokio::fs::rename(&partial, &path).await?;
        self.windows.insert(from, (to, path));
        Ok(())
    }

    /// The rendered windows, in time order.
    pub fn windows(&self) -> Vec<Window> {
        self.windows
            .iter()
            .map(|(&from, &(to, _))| Window {
                from: from as f64 / 1000.0,
                to: to as f64 / 1000.0,
            })
            .collect()
    }

    /// The parts of `[from, to)` no rendered window covers.
    pub fn gaps(&self, from: f64, to: f64) -> Vec<(f64, f64)> {
        let mut gaps = Vec::new();
        let mut at = from;
        for window in self.windows() {
            if window.to <= at {
                continue;
            }
            if window.from >= to {
                break;
            }
            if window.from > at {
                gaps.push((at, window.from.min(to)));
            }
            at = at.max(window.to);
            if at >= to {
                break;
            }
        }
        if at < to {
            gaps.push((at, to));
        }
        gaps.retain(|(a, b)| b - a > 0.5 / RATE as f64);
        gaps
    }

    /// The rendered window holding `sec`, if any.
    pub fn window_at(&self, sec: f64) -> Option<Window> {
        self.windows()
            .into_iter()
            .find(|w| w.from <= sec && sec < w.to)
    }

    /// The first rendered window starting after `sec`.
    pub fn next_after(&self, sec: f64) -> Option<Window> {
        self.windows().into_iter().find(|w| w.from > sec)
    }

    /// The audio of `[from, to)`: rendered windows where there are, silence in
    /// the gaps (see [`Self::gaps`]).
    pub async fn read(&self, from: f64, to: f64) -> std::io::Result<Pcm> {
        let frames = frames(to - from);
        let mut out = Pcm::silent(RATE, CHANNELS, frames);
        for (&w_from, (w_to, path)) in &self.windows {
            let (w_from_s, w_to_s) = (w_from as f64 / 1000.0, *w_to as f64 / 1000.0);
            if w_to_s <= from || w_from_s >= to {
                continue;
            }
            let start = from.max(w_from_s);
            let end = to.min(w_to_s);
            let skip = frames_between(w_from_s, start);
            let count = frames_between(start, end);
            let at = frames_between(from, start);
            let count = count.min(frames.saturating_sub(at));
            if count == 0 {
                continue;
            }
            let mut file = tokio::fs::File::open(path).await?;
            let available = file.metadata().await?.len() / FRAME_BYTES;
            let count = count.min(available.saturating_sub(skip as u64) as usize);
            file.seek(SeekFrom::Start(skip as u64 * FRAME_BYTES))
                .await?;
            let mut bytes = vec![0u8; count * FRAME_BYTES as usize];
            file.read_exact(&mut bytes).await?;
            let target = &mut out.samples[at * CHANNELS as usize..(at + count) * CHANNELS as usize];
            for (sample, b) in target.iter_mut().zip(bytes.chunks_exact(4)) {
                *sample = f32::from_le_bytes([b[0], b[1], b[2], b[3]]);
            }
        }
        Ok(out)
    }
}

fn ms(sec: f64) -> u64 {
    (sec.max(0.0) * 1000.0).round() as u64
}

fn frames(sec: f64) -> usize {
    (sec.max(0.0) * RATE as f64).round() as usize
}

/// Frames from `a` to `b`, both on the same clock, rounded consistently so
/// adjacent spans neither overlap nor leave a gap.
fn frames_between(a: f64, b: f64) -> usize {
    frames(b).saturating_sub(frames(a))
}

fn parse_name(name: &str) -> Option<(u64, u64)> {
    let span = name.strip_prefix("w-")?.strip_suffix(".f32")?;
    let (from, to) = span.split_once('-')?;
    let (from, to) = (from.parse().ok()?, to.parse().ok()?);
    (to > from).then_some((from, to))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A window whose every sample is `value`.
    fn flat(window: Window, value: f32) -> Pcm {
        let mut pcm = Pcm::silent(RATE, CHANNELS, frames(window.seconds()));
        pcm.samples.iter_mut().for_each(|s| *s = value);
        pcm
    }

    #[tokio::test]
    async fn spans_read_across_windows_with_silence_in_the_gaps() {
        let dir = tempfile::tempdir().unwrap();
        let mut rendered = Rendered::open(dir.path()).await.unwrap();
        let a = Window { from: 0.0, to: 2.5 };
        let b = Window { from: 4.0, to: 6.0 };
        rendered.store(a, &flat(a, 0.25)).await.unwrap();
        rendered.store(b, &flat(b, -0.5)).await.unwrap();

        assert_eq!(rendered.gaps(0.0, 8.0), vec![(2.5, 4.0), (6.0, 8.0)]);
        assert!(rendered.gaps(0.5, 2.0).is_empty());
        assert_eq!(rendered.window_at(5.0), Some(b));
        assert_eq!(rendered.next_after(1.0), Some(b));

        let span = rendered.read(2.0, 5.0).await.unwrap();
        assert_eq!(span.frames(), 3 * RATE as usize);
        let at = |sec: f64| span.samples[frames(sec - 2.0) * 2];
        assert_eq!(at(2.2), 0.25);
        assert_eq!(at(3.0), 0.0);
        assert_eq!(at(4.5), -0.5);
        // The edge falls exactly between samples of the two sources.
        let edge = frames(0.5) * 2;
        assert_eq!(span.samples[edge - 1], 0.25);
        assert_eq!(span.samples[edge], 0.0);
    }

    #[tokio::test]
    async fn windows_on_disk_are_found_again() {
        let dir = tempfile::tempdir().unwrap();
        let w = Window { from: 1.5, to: 3.0 };
        {
            let mut rendered = Rendered::open(dir.path()).await.unwrap();
            rendered.store(w, &flat(w, 0.1)).await.unwrap();
        }
        tokio::fs::write(dir.path().join("w-9-8.f32"), b"")
            .await
            .unwrap();
        tokio::fs::write(dir.path().join("w-0-500.part"), b"")
            .await
            .unwrap();
        let again = Rendered::open(dir.path()).await.unwrap();
        assert_eq!(again.windows(), vec![w]);
        let span = again.read(1.5, 3.0).await.unwrap();
        assert!(span.samples.iter().all(|s| *s == 0.1));
    }

    #[tokio::test]
    async fn only_48k_stereo_is_stored() {
        let dir = tempfile::tempdir().unwrap();
        let mut rendered = Rendered::open(dir.path()).await.unwrap();
        let mono = Pcm::silent(RATE, 1, 10);
        let w = Window { from: 0.0, to: 1.0 };
        assert!(rendered.store(w, &mono).await.is_err());
    }
}
