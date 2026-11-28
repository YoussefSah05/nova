//! A title dubbed window by window, so the dub can start playing within seconds
//! of being asked for rather than after the whole title is made.
//!
//! - [`windows`] cuts the title where no line is speaking or may spill into, so a
//!   take never crosses a cut; the first window is short, so the first dubbed
//!   audio comes quickly.
//! - [`dub_window`] cuts one window from the title (with context either side, so
//!   separation has no edge to stumble on), runs [`pipeline::prepare`] and
//!   [`pipeline::dub`] on it and crops the mixed track back to the window.
//! - [`SpeakerBank`] keeps a title's speakers across windows: each window's
//!   speakers are matched to the bank by voice, and a speaker whose own reference
//!   in the window is short is cloned from the longer one banked earlier, so a
//!   voice stays the same from one window to the next.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::time::Instant;

use nova_media::pcm::{self, Pcm};
use serde::Serialize;
use serde_json::json;

use crate::pipeline::{self, DubError, Route, Settings, TrackReport, MIX_RATE};
use crate::plan::{self, Line};
use crate::speakers::{self, Reference};
use crate::worker::Worker;

/// No line's speech (or the room it may spill into) comes closer than this to a
/// cut, so the separation's seam falls in a pause.
pub const CUT_GUARD_SEC: f64 = 0.4;
/// Audio either side of a window that separation and diarization hear but the
/// window's track drops.
pub const CONTEXT_SEC: f64 = 3.0;
/// No cut leaves less than this of the title after it.
pub const MIN_WINDOW_SEC: f64 = 5.0;
/// The separator's input rate (as [`pipeline::prepare`] decodes).
const CUT_RATE: u32 = 44_100;
const CUT_DEADLINE: std::time::Duration = std::time::Duration::from_secs(600);
const EMBED_DEADLINE: std::time::Duration = std::time::Duration::from_secs(600);

/// One window of the title, `[from, to)` in title seconds.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Window {
    pub from: f64,
    pub to: f64,
}

impl Window {
    pub fn seconds(&self) -> f64 {
        self.to - self.from
    }
}

/// Cut `[0, media_end)` into windows: the first about `first_sec` long, the
/// rest about `target_sec` (see [`next_window`]).
pub fn windows(lines: &[Line], media_end: f64, first_sec: f64, target_sec: f64) -> Vec<Window> {
    let pauses = Pauses::new(lines, media_end, media_end);
    let mut out = Vec::new();
    let mut from = 0.0;
    let mut target = first_sec;
    while let Some(window) = pauses.next_window(from, target) {
        out.push(window);
        from = window.to;
        target = target_sec;
    }
    out
}

/// The window from `from`, about `target_sec` long, when the transcript is
/// known up to `known_until`: it ends in a pause the transcript has reached
/// (see [`Pauses`]). `None` when no such pause is known yet, or `from` is at
/// the end.
pub fn next_window(
    lines: &[Line],
    from: f64,
    target_sec: f64,
    media_end: f64,
    known_until: f64,
) -> Option<Window> {
    Pauses::new(lines, media_end, known_until).next_window(from, target_sec)
}

/// Where a window may start for playback from `sec`: `sec` itself in a pause,
/// else the start of the speech it falls in, so no line is cut.
pub fn start_for(lines: &[Line], sec: f64, media_end: f64) -> f64 {
    Pauses::new(lines, media_end, media_end).start_at(sec)
}

/// The transcript's last this many seconds may still change (a line cut off at
/// the edge), so no cut falls there.
pub const KNOWN_MARGIN_SEC: f64 = 2.0;

/// The pauses of a title where a cut may fall: away from every line's speech
/// and room by [`CUT_GUARD_SEC`], before the unknown part of the transcript.
struct Pauses {
    busy: Vec<(f64, f64)>,
    pauses: Vec<(f64, f64)>,
    media_end: f64,
    complete: bool,
}

impl Pauses {
    fn new(lines: &[Line], media_end: f64, known_until: f64) -> Self {
        let mut spans: Vec<(f64, f64)> = lines
            .iter()
            .map(|line| {
                (
                    line.start - CUT_GUARD_SEC,
                    line.end.max(line.room_end) + CUT_GUARD_SEC,
                )
            })
            .collect();
        let complete = known_until >= media_end;
        if !complete {
            spans.push((known_until - KNOWN_MARGIN_SEC, f64::INFINITY));
        }
        spans.sort_by(|a, b| a.0.total_cmp(&b.0));
        // Busy spans, merged, in time order.
        let mut busy: Vec<(f64, f64)> = Vec::new();
        for (start, end) in spans {
            match busy.last_mut() {
                Some(last) if start <= last.1 => last.1 = last.1.max(end),
                _ => busy.push((start, end)),
            }
        }
        // The pauses between busy spans, including before the first and after the last.
        let mut pauses: Vec<(f64, f64)> = Vec::new();
        let mut free_from = 0.0f64;
        for &(start, end) in &busy {
            if start > free_from {
                pauses.push((free_from, start.min(media_end)));
            }
            free_from = free_from.max(end);
        }
        if media_end > free_from {
            pauses.push((free_from, media_end));
        }
        pauses.retain(|(a, b)| b > a);
        Self {
            busy,
            pauses,
            media_end,
            complete,
        }
    }

    /// The point of a pause after `after` nearest `want`, no later than `limit`.
    fn nearest(&self, after: f64, want: f64, limit: f64) -> Option<f64> {
        self.pauses
            .iter()
            .filter(|(_, end)| *end > after)
            .map(|&(start, end)| want.clamp(start.max(after), end))
            .filter(|cut| *cut > after && *cut <= self.media_end - MIN_WINDOW_SEC && *cut <= limit)
            .min_by(|a, b| (a - want).abs().total_cmp(&(b - want).abs()))
    }

    fn next_window(&self, from: f64, target: f64) -> Option<Window> {
        let media_end = self.media_end;
        if media_end - from <= 1e-6 {
            return None;
        }
        let want = from + target;
        if self.complete && want >= media_end - target / 2.0 {
            return Some(Window {
                from,
                to: media_end,
            });
        }
        // The pause point nearest the target, no sooner than half of it; failing
        // that, the first pause after the target.
        let to = self
            .nearest(from + target / 2.0, want, want + target / 2.0)
            .or_else(|| self.nearest(want, want, f64::INFINITY));
        match to {
            Some(to) => Some(Window { from, to }),
            None if self.complete => Some(Window {
                from,
                to: media_end,
            }),
            None => None,
        }
    }

    fn start_at(&self, sec: f64) -> f64 {
        let sec = sec.clamp(0.0, self.media_end);
        self.busy
            .iter()
            .find(|(start, end)| *start < sec && sec < *end)
            .map_or(sec, |(start, _)| start.max(0.0))
    }
}

/// The lines whose start falls in `window`, in order.
pub fn lines_in(lines: &[Line], window: Window) -> Vec<Line> {
    lines
        .iter()
        .filter(|line| line.start >= window.from && line.start < window.to)
        .cloned()
        .collect()
}

/// One clip of a speaker's voice for a reference: mono audio at the
/// separated dialogue's reference rate, and what is said in it.
#[derive(Debug, Clone, PartialEq)]
pub struct Clip {
    pub audio: Vec<f32>,
    pub rate: u32,
    pub text: String,
}

impl Clip {
    pub fn seconds(&self) -> f64 {
        self.audio.len() as f64 / f64::from(self.rate.max(1))
    }
}

/// Silence between clips joined into one reference.
const CLIP_GAP_SEC: f64 = 0.25;

/// The clips a reference is made of, as for a whole title
/// ([`speakers::reference`]): the longest of a clean length first, until
/// [`speakers::REFERENCE_TARGET_SEC`]; if none is clean, the longest anyway.
pub fn select_clips(mut clips: Vec<Clip>) -> Vec<Clip> {
    clips.sort_by(|a, b| b.seconds().total_cmp(&a.seconds()));
    let clean = speakers::REFERENCE_MIN_CLIP_SEC..=speakers::REFERENCE_MAX_CLIP_SEC;
    let mut chosen = Vec::new();
    let mut seconds = 0.0;
    for clip in clips.iter().filter(|c| clean.contains(&c.seconds())) {
        if seconds >= speakers::REFERENCE_TARGET_SEC {
            break;
        }
        seconds += clip.seconds();
        chosen.push(clip.clone());
    }
    if chosen.is_empty() {
        chosen.extend(clips.into_iter().take(1));
    }
    chosen
}

/// One banked speaker.
#[derive(Debug, Clone, Serialize)]
pub struct Banked {
    /// Running mean of the speaker's voice embeddings (L2-normalised).
    #[serde(skip)]
    pub embedding: Vec<f32>,
    pub windows: usize,
    /// The speaker's best clips over every window so far.
    #[serde(skip)]
    pub clips: Vec<Clip>,
}

impl Banked {
    pub fn seconds(&self) -> f64 {
        self.clips.iter().map(Clip::seconds).sum()
    }
}

/// A title's speakers across windows. Each speaker's reference is made from
/// its best clips over all the windows so far, as a whole-title reference is
/// from the whole title, and written to `dir`.
#[derive(Debug, Clone, Serialize)]
pub struct SpeakerBank {
    pub threshold: f32,
    pub speakers: Vec<Banked>,
    #[serde(skip)]
    dir: PathBuf,
}

impl SpeakerBank {
    pub fn new(threshold: f32, dir: &Path) -> Self {
        Self {
            threshold,
            speakers: Vec::new(),
            dir: dir.to_path_buf(),
        }
    }

    /// The banked speaker `embedding` sounds like (cosine at or above the
    /// threshold, best match), if any.
    pub fn find(&self, embedding: &[f32]) -> Option<usize> {
        self.speakers
            .iter()
            .enumerate()
            .map(|(i, s)| (i, speakers::cosine(&s.embedding, embedding)))
            .filter(|(_, sim)| *sim >= self.threshold)
            .max_by(|a, b| a.1.total_cmp(&b.1))
            .map(|(i, _)| i)
    }

    /// Fold a window's speaker into the bank, matched to an existing speaker
    /// or added as a new one, with its clips. Returns the bank id.
    pub fn add(&mut self, embedding: &[f32], clips: Vec<Clip>) -> usize {
        match self.find(embedding) {
            Some(id) => {
                let banked = &mut self.speakers[id];
                let n = banked.windows as f32;
                let mut mean: Vec<f32> = banked
                    .embedding
                    .iter()
                    .zip(embedding)
                    .map(|(a, b)| (a * n + b) / (n + 1.0))
                    .collect();
                normalise(&mut mean);
                banked.embedding = mean;
                banked.windows += 1;
                let mut all = std::mem::take(&mut banked.clips);
                all.extend(clips);
                banked.clips = select_clips(all);
                id
            }
            None => {
                let mut embedding = embedding.to_vec();
                normalise(&mut embedding);
                self.speakers.push(Banked {
                    embedding,
                    windows: 1,
                    clips: select_clips(clips),
                });
                self.speakers.len() - 1
            }
        }
    }

    /// Write speaker `id`'s reference: its clips joined. Returns the file, the
    /// text said in it and its length in seconds of speech.
    pub async fn write_reference(&self, id: usize) -> std::io::Result<(PathBuf, String, f64)> {
        let banked = &self.speakers[id];
        let rate = banked.clips.first().map_or(24_000, |c| c.rate);
        let gap = (CLIP_GAP_SEC * f64::from(rate)) as usize;
        let mut samples = Vec::new();
        for (k, clip) in banked.clips.iter().enumerate() {
            if k > 0 {
                samples.extend(std::iter::repeat_n(0.0, gap));
            }
            samples.extend_from_slice(&clip.audio);
        }
        tokio::fs::create_dir_all(&self.dir).await?;
        let path = self
            .dir
            .join(format!("speaker-{id}-{}.wav", banked.windows));
        let audio = Pcm {
            samples,
            rate,
            channels: 1,
        };
        pcm::write_wav(&path, &audio)
            .await
            .map_err(std::io::Error::other)?;
        let text = banked
            .clips
            .iter()
            .map(|c| c.text.as_str())
            .collect::<Vec<_>>()
            .join(" ");
        Ok((path, text, banked.seconds()))
    }
}

fn normalise(v: &mut [f32]) {
    let norm = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    if norm > 0.0 {
        v.iter_mut().for_each(|x| *x /= norm);
    }
}

/// What dubbing one window made.
pub struct WindowDub {
    pub window: Window,
    /// The window's mixed track, 48 kHz stereo, exactly the window's length.
    pub track: Pcm,
    pub report: WindowReport,
}

#[derive(Debug, Clone, Serialize)]
pub struct WindowReport {
    pub window: Window,
    pub lines: usize,
    /// Per window speaker: its bank id, and whether the bank's reference was used.
    pub speakers: Vec<(usize, bool)>,
    pub prepare_sec: f64,
    pub dub_sec: f64,
    pub wall_sec: f64,
    /// Line times in the track report are window-local: add `window.from - CONTEXT`
    /// (clamped at 0) to get title time.
    pub track: TrackReport,
}

/// The title's audio and the lines to dub in it.
pub struct Title<'a> {
    /// A path or URL ffmpeg reads.
    pub media: &'a OsStr,
    /// The audio track (0-based among audio tracks).
    pub track: u32,
    pub media_end: f64,
    pub settings: &'a Settings,
}

/// Dub `window` of `title` into `lang`. `lines` are the window's lines in title
/// time (see [`lines_in`]) and `translations` their translations, in the same
/// order. `fit` shortens translations that run long when the route sets the
/// take's length and the language is supported. Work files go under `work_dir`.
#[allow(clippy::too_many_arguments)]
pub async fn dub_window(
    worker: &mut Worker,
    title: &Title<'_>,
    window: Window,
    lines: &[Line],
    translations: &[Option<String>],
    lang: &str,
    route: &Route,
    fit: bool,
    bank: &mut SpeakerBank,
    work_dir: &Path,
) -> Result<WindowDub, DubError> {
    let wall = Instant::now();
    tokio::fs::create_dir_all(work_dir).await?;
    let from = (window.from - CONTEXT_SEC).max(0.0);
    let to = (window.to + CONTEXT_SEC).min(title.media_end);
    let lead = window.from - from;

    // The window's lines, in window time, numbered from 0.
    let mut local: Vec<Line> = lines
        .iter()
        .enumerate()
        .map(|(i, line)| Line {
            index: i,
            start: line.start - from,
            end: line.end - from,
            room_end: line.room_end - from,
            text: line.text.clone(),
        })
        .collect();
    plan::set_rooms(&mut local, to - from);

    let media = work_dir.join("media.wav");
    if !media.exists() {
        let audio = pcm::decode_span(
            title.media,
            title.track,
            from,
            to - from,
            CUT_RATE,
            2,
            CUT_DEADLINE,
        )
        .await?;
        let partial = work_dir.join("media.part.wav");
        pcm::write_wav(&partial, &audio).await?;
        tokio::fs::rename(&partial, &media).await?;
    }
    let started = Instant::now();
    let mut prepared = pipeline::prepare(worker, &media, work_dir, &local, title.settings).await?;
    let speakers = bank_speakers(
        worker,
        &mut prepared.references,
        &prepared.lines,
        &prepared.voice,
        bank,
        work_dir,
    )
    .await?;
    let prepare_sec = started.elapsed().as_secs_f64();

    let started = Instant::now();
    let mut translations = translations.to_vec();
    if fit && route.sets_length() && pipeline::FIT_LANGS.contains(&lang) {
        let (fitted, _) =
            pipeline::fit_translations(worker, &prepared.lines, &translations, lang).await?;
        for (slot, fitted) in translations.iter_mut().zip(fitted) {
            if fitted.is_some() {
                *slot = fitted;
            }
        }
    }
    let (mixed, track) =
        pipeline::dub(worker, &prepared, &translations, lang, route, work_dir).await?;
    let dub_sec = started.elapsed().as_secs_f64();

    let track_pcm = crop(&mixed, lead, window.seconds());
    Ok(WindowDub {
        window,
        track: track_pcm,
        report: WindowReport {
            window,
            lines: lines.len(),
            speakers,
            prepare_sec,
            dub_sec,
            wall_sec: wall.elapsed().as_secs_f64(),
            track,
        },
    })
}

/// Match each of the window's speakers to the bank by the voice in its
/// reference clips and add those clips to the bank; when the bank's reference
/// for that speaker (its best clips over every window so far) is longer than
/// the window's own, lines voiced from the reference use the bank's. Lines
/// voiced from their own audio, or the reference's clips with their own, keep
/// the window's. Returns (bank id, bank reference used) per speaker.
async fn bank_speakers(
    worker: &mut Worker,
    references: &mut [(Reference, PathBuf)],
    lines: &[Line],
    voice: &Pcm,
    bank: &mut SpeakerBank,
    work_dir: &Path,
) -> Result<Vec<(usize, bool)>, DubError> {
    if references.is_empty() {
        return Ok(Vec::new());
    }
    // One span per speaker would mix clips with silence between them, so embed
    // each clip and average per speaker.
    let mut spans = Vec::new();
    let mut owner = Vec::new();
    for (k, (reference, _)) in references.iter().enumerate() {
        for &i in &reference.lines {
            spans.push([lines[i].start, lines[i].end]);
            owner.push(k);
        }
    }
    let answer = worker
        .request(
            "embed",
            json!({ "audio": work_dir.join("dialogue-16k.wav"), "spans": spans }),
            EMBED_DEADLINE,
        )
        .await?;
    let embeddings = pipeline::parse_embeddings(answer.get("embeddings"), spans.len())?;
    let mut sums: Vec<Option<Vec<f32>>> = vec![None; references.len()];
    for (k, embedding) in owner.into_iter().zip(embeddings) {
        let Some(embedding) = embedding else { continue };
        match &mut sums[k] {
            Some(sum) => sum.iter_mut().zip(&embedding).for_each(|(a, b)| *a += b),
            slot => *slot = Some(embedding),
        }
    }
    let rate = f64::from(voice.rate);
    let mut out = Vec::with_capacity(references.len());
    for ((reference, path), sum) in references.iter_mut().zip(sums) {
        // A speaker heard too briefly to embed is not banked, and keeps its own
        // reference.
        let Some(mut embedding) = sum else {
            out.push((usize::MAX, false));
            continue;
        };
        normalise(&mut embedding);
        let clips = reference
            .lines
            .iter()
            .map(|&i| {
                let from = ((lines[i].start * rate) as usize).min(voice.samples.len());
                let to = ((lines[i].end * rate) as usize).min(voice.samples.len());
                Clip {
                    audio: voice.samples[from..to].to_vec(),
                    rate: voice.rate,
                    text: lines[i].text.clone(),
                }
            })
            .collect();
        let id = bank.add(&embedding, clips);
        let (banked, text, seconds) = bank.write_reference(id).await?;
        let borrowed = seconds > reference.seconds + 0.5;
        if borrowed {
            *path = banked;
            reference.text = text;
            reference.seconds = seconds;
        }
        out.push((id, borrowed));
    }
    Ok(out)
}

/// `seconds` of `pcm` from `from_sec`, padded with silence if short.
fn crop(pcm: &Pcm, from_sec: f64, seconds: f64) -> Pcm {
    let channels = pcm.channels as usize;
    let from = (from_sec * pcm.rate as f64).round() as usize * channels;
    let len = (seconds * pcm.rate as f64).round() as usize * channels;
    let mut samples: Vec<f32> = pcm
        .samples
        .get(from.min(pcm.samples.len())..)
        .unwrap_or(&[])
        .iter()
        .take(len)
        .copied()
        .collect();
    samples.resize(len, 0.0);
    Pcm {
        samples,
        rate: pcm.rate,
        channels: pcm.channels,
    }
}

/// The rate of window tracks.
pub const TRACK_RATE: u32 = MIX_RATE;

#[cfg(test)]
mod tests {
    use super::*;

    fn line(index: usize, start: f64, end: f64) -> Line {
        Line {
            index,
            start,
            end,
            room_end: end + 0.5,
            text: format!("line {index}"),
        }
    }

    /// A line every 3 s, 2 s long (room to 2.5 s): pauses from 2.5 s to 3 s.
    fn talk(until: f64) -> Vec<Line> {
        (0..)
            .map(|i| i as f64 * 3.0)
            .take_while(|s| *s < until)
            .enumerate()
            .map(|(i, s)| line(i, s, s + 2.0))
            .collect()
    }

    #[test]
    fn windows_cover_the_title_and_cut_only_in_pauses() {
        let mut lines = talk(120.0);
        // Pauses short of twice the guard are not cut in; widen every 4th.
        for (k, l) in lines.iter_mut().enumerate() {
            if k % 4 == 3 {
                l.end -= 1.0;
                l.room_end -= 1.0;
            }
        }
        let windows = windows(&lines, 130.0, 15.0, 40.0);
        assert_eq!(windows.first().unwrap().from, 0.0);
        assert_eq!(windows.last().unwrap().to, 130.0);
        for pair in windows.windows(2) {
            assert_eq!(pair[0].to, pair[1].from);
        }
        assert!(windows[0].seconds() < 25.0, "first window {:?}", windows[0]);
        for w in &windows[..windows.len() - 1] {
            for l in &lines {
                let clear = l.room_end.max(l.end) + CUT_GUARD_SEC <= w.to
                    || l.start - CUT_GUARD_SEC >= w.to;
                assert!(clear, "cut {} inside line {:?}", w.to, l);
            }
        }
    }

    #[test]
    fn a_window_without_a_pause_grows_to_the_next_one() {
        // Wall-to-wall speech until 100 s, then one pause.
        let mut lines: Vec<Line> = (0..50)
            .map(|i| line(i, i as f64 * 2.0, i as f64 * 2.0 + 2.0))
            .collect();
        lines.push(line(50, 110.0, 112.0));
        let windows = windows(&lines, 200.0, 20.0, 60.0);
        assert!(
            windows[0].to > 100.0 && windows[0].to < 110.0,
            "{windows:?}"
        );
    }

    #[test]
    fn silence_is_cut_at_the_targets() {
        let cuts: Vec<f64> = windows(&[], 100.0, 10.0, 30.0)
            .iter()
            .map(|w| w.to)
            .collect();
        assert_eq!(cuts, vec![10.0, 40.0, 70.0, 100.0]);
    }

    #[test]
    fn back_to_back_talk_is_one_window() {
        // Lines 3 s apart with their room and the guard leave no pause.
        let windows = windows(&talk(60.0), 60.0, 10.0, 20.0);
        assert_eq!(
            windows,
            vec![Window {
                from: 0.0,
                to: 60.0
            }]
        );
    }

    #[test]
    fn a_window_waits_for_the_transcript_to_reach_a_pause() {
        // Lines every 5 s (2 s long, room +0.5): pauses from 2.9 s to 4.6 s past each.
        let lines: Vec<Line> = (0..10)
            .map(|i| line(i, i as f64 * 5.0, i as f64 * 5.0 + 2.0))
            .collect();
        // Known to 20 s: the last usable pause is before 18 s.
        let w = next_window(&lines, 0.0, 30.0, 100.0, 20.0).unwrap();
        assert!(w.to <= 18.0 && w.to >= 15.0, "{w:?}");
        // Known only to 3 s: nothing to cut at yet.
        assert_eq!(next_window(&lines, 0.0, 30.0, 100.0, 3.0), None);
        // Known to the end: the last window runs to the end.
        let last = next_window(&lines, 80.0, 30.0, 100.0, 100.0).unwrap();
        assert_eq!(last.to, 100.0);
    }

    #[test]
    fn playback_from_inside_a_line_starts_before_it() {
        let lines = vec![line(0, 10.0, 14.0)];
        assert_eq!(start_for(&lines, 12.0, 100.0), 10.0 - CUT_GUARD_SEC);
        assert_eq!(start_for(&lines, 20.0, 100.0), 20.0);
        assert_eq!(start_for(&lines, 5.0, 100.0), 5.0);
    }

    #[test]
    fn lines_belong_to_the_window_they_start_in() {
        let lines = talk(30.0);
        let w = Window {
            from: 5.0,
            to: 14.0,
        };
        let inside: Vec<usize> = lines_in(&lines, w).iter().map(|l| l.index).collect();
        assert_eq!(inside, vec![2, 3, 4]);
    }

    fn clip(seconds: f64, text: &str) -> Clip {
        Clip {
            audio: vec![0.1; (seconds * 100.0) as usize],
            rate: 100,
            text: text.into(),
        }
    }

    #[test]
    fn a_reference_takes_the_longest_clean_clips_to_the_target() {
        let chosen = select_clips(vec![
            clip(1.0, "too short"),
            clip(4.0, "four"),
            clip(13.0, "too long"),
            clip(5.0, "five"),
            clip(3.0, "three"),
        ]);
        let texts: Vec<&str> = chosen.iter().map(|c| c.text.as_str()).collect();
        assert_eq!(texts, ["five", "four", "three"]);
        // Nothing clean: the longest anyway.
        let chosen = select_clips(vec![clip(0.5, "a"), clip(1.0, "b")]);
        assert_eq!(chosen.len(), 1);
        assert_eq!(chosen[0].text, "b");
    }

    #[tokio::test]
    async fn the_bank_matches_voices_and_gathers_their_clips() {
        let dir = tempfile::tempdir().unwrap();
        let mut bank = SpeakerBank::new(0.6, dir.path());
        let a = bank.add(&[1.0, 0.0, 0.0], vec![clip(3.0, "a one")]);
        let b = bank.add(&[0.0, 1.0, 0.0], vec![clip(4.0, "b one")]);
        assert_ne!(a, b);
        let again = bank.add(&[0.9, 0.1, 0.0], vec![clip(5.0, "a two")]);
        assert_eq!(again, a);
        assert_eq!(bank.speakers[a].windows, 2);
        let (path, text, seconds) = bank.write_reference(a).await.unwrap();
        assert_eq!(text, "a two a one");
        assert!((seconds - 8.0).abs() < 1e-9);
        let written = pcm::decode(&path, 100, 1, std::time::Duration::from_secs(30))
            .await
            .unwrap();
        // 8 s of clips and the gap between them.
        assert!(
            (written.seconds() - 8.25).abs() < 0.02,
            "{}",
            written.seconds()
        );
        assert_eq!(bank.find(&[0.0, 0.0, 1.0]), None);
    }

    #[test]
    fn crop_takes_the_window_and_pads_the_end() {
        let pcm = Pcm {
            samples: (0..20).map(|i| i as f32).collect(),
            rate: 4,
            channels: 2,
        };
        let cropped = crop(&pcm, 1.0, 2.0);
        assert_eq!(cropped.samples[..4], [8.0, 9.0, 10.0, 11.0]);
        assert_eq!(cropped.samples.len(), 16);
        assert_eq!(cropped.samples[12..], [0.0; 4]);
    }
}
