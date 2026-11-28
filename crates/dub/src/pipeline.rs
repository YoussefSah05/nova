//! One title, end to end: [`prepare`] separates the dialogue, groups speakers and
//! cuts their voice references once; [`dub`] then synthesises, fits and mixes one
//! target language over them.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use nova_media::pcm::{self, Pcm, PcmError};
use serde::Serialize;
use serde_json::{json, Value};
use thiserror::Error;

use crate::fit::{self, Fit};
use crate::mix::{self, Placement};
use crate::plan::{self, Line};
use crate::script;
use crate::speakers::{self, Reference, Turn};
use crate::worker::{Worker, WorkerError};

/// The separator's native rate, and the mix's.
const SEPARATION_RATE: u32 = 44_100;
/// Bumped when the worker changes how stems are made, so old ones are not reused.
const STEMS_FORMAT: &str = "v3";
pub const MIX_RATE: u32 = 48_000;
const SPEAKER_RATE: u32 = 16_000;
const REFERENCE_RATE: u32 = 24_000;
/// Silence between the clips of a voice reference.
const REFERENCE_GAP_SEC: f64 = 0.25;
/// A line at least this long is voiced from its own original audio, which carries
/// the actor's delivery; a shorter clip holds too little voice to clone from, so it
/// follows the speaker's reference instead
/// (`docs/evaluations/dub-emotion-lipsync-2026-11.md`).
const OWN_DELIVERY_MIN_SEC: f64 = 3.0;
/// Below this a line keeps the speaker's reference: too short to carry much delivery,
/// and outside the range the emotion bench measured (round-trip error rose on it).
const DELIVERY_MIN_SEC: f64 = 1.5;
/// A dubbed take this long or longer can voice the speaker's short lines (see
/// [`Delivery::Dubbed`]).
const ANCHOR_MIN_SEC: f64 = 2.0;
/// A take may run to this multiple of the line's room before the guard stops it.
const RUNAWAY_FACTOR: f64 = 1.5;
const RUNAWAY_FLOOR_SEC: f64 = 2.5;
/// With diarization, a line heard as speech for less than this share is taken
/// for an ASR invention over music and keeps the original audio.
pub const MIN_SPEECH_SHARE: f64 = 0.3;
const NO_SPEECH: &str = "no speech heard under the line";

const SEPARATE_DEADLINE: Duration = Duration::from_secs(3 * 3600);
const EMBED_DEADLINE: Duration = Duration::from_secs(1800);
const SYNTH_DEADLINE: Duration = Duration::from_secs(300);
const FFMPEG_DEADLINE: Duration = Duration::from_secs(1800);
/// The translation LLM that shortens lines too long for their room: Aya Expanse
/// 8B, the strongest open translation model under 14B for French and Arabic in the
/// comparisons found (2026-11), 4-bit MLX (about 5 GB).
pub const FIT_MODEL: &str = "mlx-community/aya-expanse-8b-4bit";
/// Target languages the fitting step knows.
pub const FIT_LANGS: &[&str] = &["fr", "ar"];
const FIT_DEADLINE: Duration = Duration::from_secs(3600);

#[derive(Debug, Error)]
pub enum DubError {
    #[error(transparent)]
    Worker(#[from] WorkerError),
    #[error(transparent)]
    Media(#[from] PcmError),
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("unexpected worker answer: {0}")]
    Answer(String),
}

/// A TTS route: the worker's model family and the model to load.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Route {
    pub family: String,
    pub model: String,
}

impl Route {
    fn new(family: &str, model: &str) -> Self {
        Self {
            family: family.into(),
            model: model.into(),
        }
    }

    /// The dub route per target language. French and Arabic are OmniVoice: it led
    /// speaker similarity for both in the IWSLT 2026 cross-lingual voice cloning
    /// task (English actor → French/Arabic), is told the language (no English
    /// accent on short lines) and each take's length (the actor's pace), and peaks
    /// at 3.4 GB. English keeps the E0 pick.
    pub fn vod(lang: &str) -> Option<Self> {
        match lang {
            "fr" | "ar" => Some(Self::omnivoice()),
            "en" => Some(Self::qwen3()),
            _ => None,
        }
    }

    /// OmniVoice (k2-fsa, 0.6B, MLX bf16).
    pub fn omnivoice() -> Self {
        Self::new("omnivoice", "mlx-community/OmniVoice-bfloat16")
    }

    /// Fish S2 Pro, 8-bit: the owner's first blind pick for French; 2.4–4× slower
    /// than real time.
    pub fn fish() -> Self {
        Self::new("fish", "mlx-community/fish-audio-s2-pro-8bit")
    }

    /// VoxCPM2: the earlier Arabic route.
    pub fn voxcpm2() -> Self {
        Self::new("voxcpm2", "mlx-community/VoxCPM2-bf16")
    }

    /// Whether the model is told each take's length, so a retake cannot change it.
    pub fn sets_length(&self) -> bool {
        self.family == "omnivoice"
    }

    /// Whether the model guesses the language from the text and the voice sample
    /// rather than being told. Such a model speaks a short line with the accent of
    /// an English sample ("Deux minutes" heard back as "Do me nude"), so its short
    /// lines are voiced from the speaker's own dubbed take instead.
    pub fn infers_language(&self) -> bool {
        self.family == "fish"
    }

    /// Qwen3-TTS 1.7B: about real time, the E0 balanced pick for en/fr.
    pub fn qwen3() -> Self {
        Self::new("qwen3", "mlx-community/Qwen3-TTS-12Hz-1.7B-Base-bf16")
    }

    /// The measured Arabic fallback.
    pub fn chatterbox() -> Self {
        Self::new("chatterbox", "mlx-community/chatterbox-fp16")
    }
}

/// How lines are given speakers.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SpeakerMethod {
    /// pyannote diarization turns (the default).
    Diarize,
    /// Per-line embeddings clustered at `speaker_threshold` (no gated model).
    Embeddings,
}

#[derive(Debug, Clone)]
pub struct Settings {
    pub separator_model: String,
    pub separator_dir: PathBuf,
    pub speakers: SpeakerMethod,
    pub speaker_threshold: f32,
    /// Clone each line from its own original delivery (see [`OWN_DELIVERY_MIN_SEC`])
    /// rather than from the speaker's reference alone.
    pub line_delivery: bool,
}

/// What [`prepare`] made, shared by every target language.
pub struct Prepared {
    /// The lines, with their edges moved onto the speech diarization heard.
    pub lines: Vec<Line>,
    /// Diarization turns (empty without diarization).
    pub turns: Vec<Turn>,
    pub dialogue: Pcm,
    pub background: Pcm,
    pub speakers: Vec<usize>,
    /// Per line, whether diarization heard speech under it (always true without
    /// diarization).
    pub has_speech: Vec<bool>,
    pub references: Vec<(Reference, PathBuf)>,
    /// The separated dialogue, mono at the reference rate, for per-line references.
    pub voice: Pcm,
    pub line_delivery: bool,
    pub report: PrepareReport,
}

#[derive(Debug, Clone, Serialize)]
pub struct PrepareReport {
    pub media_sec: f64,
    pub separation_sec: f64,
    /// False when the stems were already in the work folder.
    pub separated_now: bool,
    pub speaker_method: SpeakerMethod,
    pub speaker_sec: f64,
    /// Diarization turns found (diarize method only).
    pub turns: Option<usize>,
    /// Line edges moved onto diarized speech.
    pub snapped: Option<speakers::Snapped>,
    /// Lines left undubbed because diarization heard no speech under them.
    pub no_speech_lines: usize,
    pub speaker_threshold: f32,
    pub speaker_count: usize,
    pub references: Vec<Reference>,
}

/// Separate `media`'s dialogue (reusing stems already in `work_dir`), group the
/// lines by speaker and write one voice reference per speaker.
pub async fn prepare(
    worker: &mut Worker,
    media: &Path,
    work_dir: &Path,
    lines: &[Line],
    settings: &Settings,
) -> Result<Prepared, DubError> {
    let mut lines = lines.to_vec();
    let stems = work_dir.join("stems");
    let dialogue_path = stems.join("dialogue.wav");
    let background_path = stems.join("background.wav");
    let model_path = stems.join("model.txt");
    let started = Instant::now();
    // Stems are reused only when the same separation model made them, in the
    // current stem format (v2: dialogue restored to its level in the mix).
    let marker = format!("{} {STEMS_FORMAT}", settings.separator_model);
    let stems_model = tokio::fs::read_to_string(&model_path)
        .await
        .unwrap_or_default();
    let separated_now =
        !(dialogue_path.exists() && background_path.exists() && stems_model.trim() == marker);
    if separated_now {
        tokio::fs::create_dir_all(&stems).await?;
        let mix_path = work_dir.join("mix.wav");
        let source = pcm::decode(media, SEPARATION_RATE, 2, FFMPEG_DEADLINE).await?;
        pcm::write_wav(&mix_path, &source).await?;
        drop(source);
        worker
            .request(
                "separate",
                json!({
                    "input": mix_path,
                    "out_dir": stems,
                    "model": settings.separator_model,
                    "model_dir": settings.separator_dir,
                }),
                SEPARATE_DEADLINE,
            )
            .await?;
        tokio::fs::remove_file(&mix_path).await?;
        tokio::fs::write(&model_path, &marker).await?;
    }
    let separation_sec = started.elapsed().as_secs_f64();

    let started = Instant::now();
    let voice = pcm::decode(&dialogue_path, SPEAKER_RATE, 1, FFMPEG_DEADLINE).await?;
    let voice_path = work_dir.join("dialogue-16k.wav");
    pcm::write_wav(&voice_path, &voice).await?;
    drop(voice);
    let (speakers, has_speech, turns, snapped) = match settings.speakers {
        SpeakerMethod::Diarize => {
            let answer = worker
                .request("diarize", json!({ "audio": voice_path }), EMBED_DEADLINE)
                .await?;
            let turns = parse_turns(answer.get("turns"))?;
            // Speech is judged on the transcript's own bounds, before they move.
            let speech: Vec<bool> = lines
                .iter()
                .map(|line| speakers::speech_share(line, &turns) >= MIN_SPEECH_SHARE)
                .collect();
            let snapped = speakers::snap_to_speech(&mut lines, &turns);
            plan::set_rooms(&mut lines, f64::INFINITY);
            (
                speakers::assign_turns(&lines, &turns),
                speech,
                turns,
                Some(snapped),
            )
        }
        SpeakerMethod::Embeddings => {
            let spans: Vec<[f64; 2]> = (0..lines.len())
                .map(|i| {
                    let (start, end) = speakers::embedding_span(&lines, i);
                    [start, end]
                })
                .collect();
            let answer = worker
                .request(
                    "embed",
                    json!({ "audio": voice_path, "spans": spans }),
                    EMBED_DEADLINE,
                )
                .await?;
            let embeddings = parse_embeddings(answer.get("embeddings"), lines.len())?;
            let speech = vec![true; lines.len()];
            (
                speakers::cluster(&embeddings, settings.speaker_threshold),
                speech,
                Vec::new(),
                None,
            )
        }
    };
    let speaker_sec = started.elapsed().as_secs_f64();

    let refs_dir = work_dir.join("references");
    tokio::fs::create_dir_all(&refs_dir).await?;
    let reference_audio = pcm::decode(&dialogue_path, REFERENCE_RATE, 1, FFMPEG_DEADLINE).await?;
    let speaker_count = speakers.iter().max().map_or(0, |max| max + 1);
    let mut references = Vec::new();
    for speaker in 0..speaker_count {
        // References are cut from lines with speech only.
        let heard: Vec<Line> = lines
            .iter()
            .filter(|line| has_speech[line.index])
            .cloned()
            .collect();
        let Some(reference) = speakers::reference(&heard, &speakers, speaker) else {
            continue;
        };
        let clips: Vec<(f64, f64)> = reference
            .lines
            .iter()
            .map(|&i| (lines[i].start, lines[i].end))
            .collect();
        let path = refs_dir.join(format!("speaker-{speaker}.wav"));
        pcm::write_wav(&path, &join_clips(&reference_audio, &clips)).await?;
        references.push((reference, path));
    }

    let dialogue = pcm::decode(&dialogue_path, MIX_RATE, 2, FFMPEG_DEADLINE).await?;
    let background = pcm::decode(&background_path, MIX_RATE, 2, FFMPEG_DEADLINE).await?;
    let report = PrepareReport {
        media_sec: background.seconds(),
        separation_sec,
        separated_now,
        speaker_method: settings.speakers,
        speaker_sec,
        turns: snapped.map(|_| turns.len()),
        snapped,
        no_speech_lines: has_speech.iter().filter(|heard| !**heard).count(),
        speaker_threshold: settings.speaker_threshold,
        speaker_count,
        references: references.iter().map(|(r, _)| r.clone()).collect(),
    };
    Ok(Prepared {
        lines,
        turns,
        dialogue,
        background,
        speakers,
        has_speech,
        references,
        voice: reference_audio,
        line_delivery: settings.line_delivery,
        report,
    })
}

pub(crate) fn parse_embeddings(
    value: Option<&Value>,
    expected: usize,
) -> Result<Vec<Option<Vec<f32>>>, DubError> {
    let list = value
        .and_then(Value::as_array)
        .filter(|list| list.len() == expected)
        .ok_or_else(|| DubError::Answer("embeddings missing or the wrong length".into()))?;
    Ok(list
        .iter()
        .map(|item| {
            item.as_array().map(|vector| {
                vector
                    .iter()
                    .map(|x| x.as_f64().unwrap_or(0.0) as f32)
                    .collect()
            })
        })
        .collect())
}

fn parse_turns(value: Option<&Value>) -> Result<Vec<Turn>, DubError> {
    let bad = || DubError::Answer("turns missing or malformed".into());
    value
        .and_then(Value::as_array)
        .ok_or_else(bad)?
        .iter()
        .map(|item| match item.as_array().map(Vec::as_slice) {
            Some([start, end, label]) => Ok(Turn {
                start: start.as_f64().ok_or_else(bad)?,
                end: end.as_f64().ok_or_else(bad)?,
                label: label.as_str().ok_or_else(bad)?.to_string(),
            }),
            _ => Err(bad()),
        })
        .collect()
}

/// How a line's voice reference was made.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Delivery {
    /// The speaker's reference clip.
    Speaker,
    /// The line's own original audio.
    Own,
    /// The speaker's reference followed by the line's own audio.
    Combined,
    /// The speaker's longest take already dubbed in the target language, for a
    /// short line with a model that infers the language. Measured on 60 short
    /// French lines with Fish S2 Pro: round-trip WER 0.32 → 0.10, the voice no
    /// further from the actor.
    Dubbed,
}

/// The clips (and their transcript) to clone `line` from: its own delivery when it
/// is long enough, the speaker's reference with the line appended (so the take
/// continues in the line's tone) when it is shorter, and the speaker's reference
/// alone for very short lines and lines the reference already holds.
fn delivery_clips(
    line: &Line,
    lines: &[Line],
    reference: &Reference,
    line_delivery: bool,
) -> (Delivery, Vec<(f64, f64)>, String) {
    let own = (line.start, line.start + line.slot_sec());
    let speaker = || {
        let clips = reference
            .lines
            .iter()
            .map(|&i| (lines[i].start, lines[i].end))
            .collect();
        (Delivery::Speaker, clips, reference.text.clone())
    };
    if !line_delivery || line.slot_sec() < DELIVERY_MIN_SEC {
        return speaker();
    }
    if line.slot_sec() >= OWN_DELIVERY_MIN_SEC {
        return (Delivery::Own, vec![own], line.text.clone());
    }
    // The line goes last, where the take continues from; when the reference
    // already holds it, it moves there rather than being heard twice (the model
    // then repeats it).
    let others: Vec<usize> = reference
        .lines
        .iter()
        .copied()
        .filter(|&i| i != line.index)
        .collect();
    if others.is_empty() {
        return speaker();
    }
    let mut clips: Vec<(f64, f64)> = others
        .iter()
        .map(|&i| (lines[i].start, lines[i].end))
        .collect();
    clips.push(own);
    let mut text: Vec<&str> = others.iter().map(|&i| lines[i].text.as_str()).collect();
    text.push(&line.text);
    (Delivery::Combined, clips, text.join(" "))
}

/// `clips` of mono `audio`, joined with short silences.
fn join_clips(audio: &Pcm, clips: &[(f64, f64)]) -> Pcm {
    let rate = audio.rate as f64;
    let gap = (REFERENCE_GAP_SEC * rate) as usize;
    let mut samples = Vec::new();
    for (k, &(start, end)) in clips.iter().enumerate() {
        if k > 0 {
            samples.extend(std::iter::repeat_n(0.0, gap));
        }
        let from = ((start * rate) as usize).min(audio.samples.len());
        let to = ((end * rate) as usize).min(audio.samples.len());
        samples.extend_from_slice(&audio.samples[from..to]);
    }
    Pcm {
        samples,
        rate: audio.rate,
        channels: 1,
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct LineReport {
    pub index: usize,
    pub start: f64,
    pub slot_sec: f64,
    pub room_sec: f64,
    pub speaker: usize,
    pub delivery: Option<Delivery>,
    /// Why the line keeps the actor's audio, when it does.
    pub kept: Option<script::Keep>,
    pub source: String,
    pub text: Option<String>,
    pub takes: Vec<TakeReport>,
    pub speech_sec: Option<f64>,
    pub fit: Option<Fit>,
    pub gain_db: Option<f64>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct TakeReport {
    pub seed: u64,
    pub speech_sec: f64,
    pub hit_limit: bool,
    pub synth_sec: f64,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct FitCounts {
    pub slot: usize,
    pub room: usize,
    pub stretched: usize,
    pub overflow: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct TrackReport {
    pub lang: String,
    pub route: Route,
    pub lines: usize,
    pub dubbed: usize,
    pub untranslated: usize,
    /// Left in the actor's voice on purpose (see [`script::Keep`]).
    pub kept: usize,
    /// Left undubbed: diarization heard no speech (see [`MIN_SPEECH_SHARE`]).
    pub no_speech: usize,
    pub failed: usize,
    pub fits: FitCounts,
    pub retakes: usize,
    pub runaway_takes: usize,
    pub synth_sec: f64,
    pub speech_sec: f64,
    /// Synthesis time over the speech it produced (all takes).
    pub rtf: f64,
    pub accel_peak_mb: f64,
    pub wall_sec: f64,
    pub detail: Vec<LineReport>,
}

/// Fit each translation to its line's room before synthesis: lines whose text is
/// too long to be said in the time the actor takes are rewritten shorter by the
/// worker's translation LLM, given the scene so far, and a rewrite is kept only if
/// it still means what the actor said. Lines the script keeps in the actor's voice
/// pass through unchanged. Returns the fitted translations and the worker's
/// per-line account (for the report).
pub async fn fit_translations(
    worker: &mut Worker,
    lines: &[Line],
    translations: &[Option<String>],
    lang: &str,
) -> Result<(Vec<Option<String>>, Value), DubError> {
    let mut requests = Vec::new();
    for line in lines {
        let text = translations
            .get(line.index)
            .and_then(|t| t.as_deref())
            .map(str::trim)
            .filter(|t| !t.is_empty());
        if let Some(script::Line::Dub(text)) = text.map(|t| script::decide(&line.text, t)) {
            requests.push(json!({
                "index": line.index,
                "source": line.text,
                "text": text,
                "room": line.room_sec(),
            }));
        }
    }
    let answer = worker
        .request(
            "fit_text",
            json!({ "lang": lang, "model": FIT_MODEL, "lines": requests }),
            FIT_DEADLINE,
        )
        .await?;
    let fitted = answer
        .get("lines")
        .and_then(Value::as_array)
        .ok_or_else(|| DubError::Answer("fit_text: lines missing".into()))?;
    let mut out = translations.to_vec();
    for item in fitted {
        let index = item.get("index").and_then(Value::as_u64);
        let text = item.get("text").and_then(Value::as_str);
        if let (Some(index), Some(text)) = (index, text) {
            if let Some(slot) = out.get_mut(index as usize) {
                *slot = Some(text.to_string());
            }
        }
    }
    Ok((out, Value::Array(fitted.clone())))
}

/// Dub `lines` into `lang` with `route`, `translations[i]` being line i's text
/// (`None` keeps the original there). Writes takes under `work_dir/<lang>/` and
/// returns the mixed track at [`MIX_RATE`], stereo.
pub async fn dub(
    worker: &mut Worker,
    prepared: &Prepared,
    translations: &[Option<String>],
    lang: &str,
    route: &Route,
    work_dir: &Path,
) -> Result<(Pcm, TrackReport), DubError> {
    let lines = &prepared.lines;
    let wall = Instant::now();
    let takes_dir = work_dir.join(lang);
    tokio::fs::create_dir_all(&takes_dir).await?;
    let mut details = Vec::with_capacity(lines.len());
    let mut placed: Vec<(usize, Vec<f32>)> = Vec::new();
    let mut accel_peak_mb = 0f64;
    // The speaker's longest dubbed take so far: (take, its text, its length).
    let mut anchors: HashMap<usize, (PathBuf, String, f64)> = HashMap::new();
    // Longer lines first, so a speaker's short lines can be voiced from a take
    // already in the target language.
    let mut order: Vec<&Line> = lines.iter().collect();
    order.sort_by_key(|line| line.slot_sec() < DELIVERY_MIN_SEC);

    for line in order {
        if line.index % 20 == 0 {
            tracing::info!(lang, line = line.index, of = lines.len(), "dubbing lines");
        }
        let speaker = prepared.speakers.get(line.index).copied().unwrap_or(0);
        let mut detail = LineReport {
            index: line.index,
            start: line.start,
            slot_sec: line.slot_sec(),
            room_sec: line.room_sec(),
            speaker,
            delivery: None,
            kept: None,
            source: line.text.clone(),
            text: None,
            takes: Vec::new(),
            speech_sec: None,
            fit: None,
            gain_db: None,
            error: None,
        };
        let text = translations
            .get(line.index)
            .and_then(|t| t.as_deref())
            .map(str::trim)
            .filter(|t| !t.is_empty());
        if !prepared.has_speech.get(line.index).copied().unwrap_or(true) {
            detail.error = Some(NO_SPEECH.into());
            details.push(detail);
            continue;
        }
        let reference = prepared
            .references
            .iter()
            .find(|(r, _)| r.speaker == speaker);
        let (Some(text), Some((reference, speaker_ref))) = (text, reference) else {
            details.push(detail);
            continue;
        };
        let text = match script::decide(&line.text, text) {
            script::Line::Dub(text) => text,
            script::Line::Keep(reason) => {
                detail.kept = Some(reason);
                details.push(detail);
                continue;
            }
        };
        detail.text = Some(text.clone());
        let (mut delivery, clips, mut ref_text) =
            delivery_clips(line, lines, reference, prepared.line_delivery);
        let anchor = anchors
            .get(&speaker)
            .filter(|_| delivery == Delivery::Speaker && route.infers_language());
        if let Some((_, text, _)) = anchor {
            delivery = Delivery::Dubbed;
            ref_text = text.clone();
        }
        detail.delivery = Some(delivery);
        let ref_path = if let Some((take, _, _)) = anchor {
            take.clone()
        } else if delivery == Delivery::Speaker {
            speaker_ref.clone()
        } else {
            let path = takes_dir.join(format!("line-{:04}-ref.wav", line.index));
            pcm::write_wav(&path, &join_clips(&prepared.voice, &clips)).await?;
            path
        };

        let max_sec = (line.room_sec() * RUNAWAY_FACTOR).max(RUNAWAY_FLOOR_SEC);
        let mut takes: Vec<Vec<f32>> = Vec::new();
        let mut failure = None;
        for attempt in 0..=fit::RETAKES as u64 {
            let seed = line.index as u64 * 10 + attempt;
            let out = takes_dir.join(format!("line-{:04}-take{attempt}.wav", line.index));
            let answer = worker
                .request(
                    "synthesize",
                    json!({
                        "family": route.family,
                        "model": route.model,
                        "text": text,
                        "lang": lang,
                        "ref_audio": ref_path,
                        "ref_text": ref_text,
                        "out": out,
                        "max_sec": max_sec,
                        "target_sec": line.slot_sec(),
                        "room_sec": line.room_sec(),
                        "seed": seed,
                    }),
                    SYNTH_DEADLINE,
                )
                .await;
            let answer = match answer {
                Ok(answer) => answer,
                Err(WorkerError::Failed(message)) => {
                    failure = Some(message);
                    break;
                }
                Err(other) => return Err(other.into()),
            };
            let number = |key: &str| answer.get(key).and_then(Value::as_f64).unwrap_or(0.0);
            accel_peak_mb = accel_peak_mb.max(number("accel_peak_mb"));
            let hit_limit = answer
                .get("hit_limit")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let audio = pcm::decode(&out, MIX_RATE, 1, FFMPEG_DEADLINE).await?;
            let speech = match fit::speech_bounds(&audio.samples, MIX_RATE) {
                Some((from, to)) => audio.samples[from..to].to_vec(),
                None => Vec::new(),
            };
            let speech_sec = speech.len() as f64 / MIX_RATE as f64;
            detail.takes.push(TakeReport {
                seed,
                speech_sec,
                hit_limit,
                synth_sec: number("synth_sec"),
            });
            takes.push(speech);
            let fits = fit::judge(speech_sec, line.slot_sec(), line.room_sec()).is_some();
            if (fits || route.sets_length()) && !hit_limit && speech_sec > 0.0 {
                break;
            }
        }
        let summary: Vec<(f64, bool)> = detail
            .takes
            .iter()
            .map(|t| (t.speech_sec, t.hit_limit))
            .collect();
        let Some(best) = fit::best_take(&summary) else {
            detail.error = Some(
                failure.unwrap_or_else(|| "every take was silent or stopped by the guard".into()),
            );
            details.push(detail);
            continue;
        };
        let mut speech = std::mem::take(&mut takes[best]);
        let speech_sec = speech.len() as f64 / MIX_RATE as f64;
        let longest = anchors.get(&speaker).map_or(0.0, |a| a.2);
        if speech_sec >= ANCHOR_MIN_SEC && speech_sec > longest && !detail.takes[best].hit_limit {
            let take = takes_dir.join(format!("line-{:04}-take{best}.wav", line.index));
            anchors.insert(speaker, (take, text.clone(), speech_sec));
        }
        let fit = match fit::judge(speech_sec, line.slot_sec(), line.room_sec()) {
            Some(fit) => fit,
            None => fit::stretch(speech_sec, line.room_sec()),
        };
        if let Fit::Stretched { tempo } | Fit::Overflow { tempo, .. } = fit {
            let mono = Pcm {
                samples: speech,
                rate: MIX_RATE,
                channels: 1,
            };
            speech = pcm::change_tempo(&mono, tempo, FFMPEG_DEADLINE)
                .await?
                .samples;
        }
        detail.speech_sec = Some(speech.len() as f64 / MIX_RATE as f64);
        detail.fit = Some(fit);
        detail.gain_db = line_gain(&prepared.dialogue, line, &speech);
        placed.push((details.len(), speech));
        details.push(detail);
    }

    // Back to film order for the report and the mix.
    let mut by_line: Vec<usize> = (0..details.len()).collect();
    by_line.sort_by_key(|&p| details[p].index);
    let mut position = vec![0; details.len()];
    for (new, &old) in by_line.iter().enumerate() {
        position[old] = new;
    }
    let mut slots: Vec<Option<LineReport>> = details.into_iter().map(Some).collect();
    let mut details: Vec<LineReport> = by_line.iter().filter_map(|&p| slots[p].take()).collect();
    for (d, _) in &mut placed {
        *d = position[*d];
    }
    placed.sort_by_key(|(d, _)| *d);

    // Lines too short to measure take the median gain of the measured ones.
    let mut measured: Vec<f64> = placed
        .iter()
        .filter_map(|(d, _)| details[*d].gain_db)
        .collect();
    measured.sort_by(f64::total_cmp);
    let median = measured.get(measured.len() / 2).copied().unwrap_or(0.0);
    for (d, _) in &placed {
        details[*d].gain_db.get_or_insert(median);
    }

    let spans: Vec<(f64, f64)> = placed
        .iter()
        .map(|(d, speech)| {
            let detail = &details[*d];
            let placed_end = detail.start + speech.len() as f64 / MIX_RATE as f64;
            (detail.start, placed_end.max(detail.start + detail.slot_sec))
        })
        .collect();
    let kept: Vec<(f64, f64)> = details
        .iter()
        .filter(|detail| detail.fit.is_none())
        .map(|detail| (detail.start, detail.start + detail.slot_sec))
        .collect();
    let spans = mix::duck_spans(&spans, &kept, &prepared.turns);
    let envelope = mix::duck_envelope(prepared.background.frames(), MIX_RATE, &spans);
    let placements: Vec<Placement> = placed
        .iter()
        .map(|(d, speech)| Placement {
            start_sec: details[*d].start,
            samples: speech,
            gain_db: details[*d].gain_db.unwrap_or(0.0),
        })
        .collect();
    let track = mix::mix(
        &prepared.background,
        &prepared.dialogue,
        &envelope,
        &placements,
    );

    let report = track_report(lang, route, lines.len(), details, accel_peak_mb, wall);
    Ok((track, report))
}

/// The gain that matches `speech` to the original line on the dialogue stem.
fn line_gain(dialogue: &Pcm, line: &Line, speech: &[f32]) -> Option<f64> {
    let channels = dialogue.channels as usize;
    let from = ((line.start * MIX_RATE as f64) as usize * channels).min(dialogue.samples.len());
    let to = ((line.end * MIX_RATE as f64) as usize * channels).min(dialogue.samples.len());
    let original = mix::loudness(&dialogue.samples[from..to], MIX_RATE, dialogue.channels)?;
    let dub = mix::loudness_dual_mono(speech, MIX_RATE)?;
    Some(mix::gain_db(original, dub))
}

fn track_report(
    lang: &str,
    route: &Route,
    lines: usize,
    detail: Vec<LineReport>,
    accel_peak_mb: f64,
    wall: Instant,
) -> TrackReport {
    let mut fits = FitCounts::default();
    for fit in detail.iter().filter_map(|d| d.fit) {
        match fit {
            Fit::Slot => fits.slot += 1,
            Fit::Room => fits.room += 1,
            Fit::Stretched { .. } => fits.stretched += 1,
            Fit::Overflow { .. } => fits.overflow += 1,
        }
    }
    let takes = detail.iter().flat_map(|d| d.takes.iter());
    let synth_sec: f64 = takes.clone().map(|t| t.synth_sec).sum();
    let speech_sec: f64 = takes.clone().map(|t| t.speech_sec).sum();
    TrackReport {
        lang: lang.into(),
        route: route.clone(),
        lines,
        dubbed: detail.iter().filter(|d| d.fit.is_some()).count(),
        untranslated: detail
            .iter()
            .filter(|d| d.text.is_none() && d.error.is_none() && d.kept.is_none())
            .count(),
        kept: detail.iter().filter(|d| d.kept.is_some()).count(),
        no_speech: detail
            .iter()
            .filter(|d| d.error.as_deref() == Some(NO_SPEECH))
            .count(),
        failed: detail
            .iter()
            .filter(|d| d.error.as_deref().is_some_and(|e| e != NO_SPEECH))
            .count(),
        retakes: detail.iter().map(|d| d.takes.len().saturating_sub(1)).sum(),
        runaway_takes: takes.clone().filter(|t| t.hit_limit).count(),
        synth_sec,
        speech_sec,
        rtf: if speech_sec > 0.0 {
            synth_sec / speech_sec
        } else {
            0.0
        },
        fits,
        accel_peak_mb,
        wall_sec: wall.elapsed().as_secs_f64(),
        detail,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn routes_follow_the_cloning_picks() {
        assert_eq!(Route::vod("fr").unwrap(), Route::omnivoice());
        assert_eq!(Route::vod("ar").unwrap(), Route::omnivoice());
        assert_eq!(Route::vod("en").unwrap(), Route::qwen3());
        // Fish guesses the language; OmniVoice and Qwen3 are told it.
        assert!(Route::fish().infers_language());
        assert!(!Route::omnivoice().infers_language());
        assert!(!Route::qwen3().infers_language());
        assert!(Route::omnivoice().sets_length() && !Route::fish().sets_length());
        assert!(Route::vod("de").is_none());
    }

    fn spoken(index: usize, start: f64, end: f64, text: &str) -> Line {
        Line {
            index,
            start,
            end,
            room_end: end,
            text: text.into(),
        }
    }

    #[test]
    fn long_lines_clone_their_own_delivery_and_short_ones_follow_the_speaker() {
        let lines = vec![
            spoken(0, 1.0, 3.0, "Hello there."),
            spoken(1, 5.0, 9.0, "Get out of here, now!"),
            spoken(2, 10.0, 11.5, "Run!"),
            spoken(3, 12.0, 13.0, "Go."),
            spoken(4, 14.0, 16.0, "Not again."),
        ];
        let reference = Reference {
            speaker: 0,
            lines: vec![0, 2, 1],
            seconds: 7.5,
            text: "Hello there. Run! Get out of here, now!".into(),
        };
        let speaker_clips = vec![(1.0, 3.0), (10.0, 11.5), (5.0, 9.0)];

        // Long enough: its own delivery, even though the reference holds it.
        let (kind, clips, text) = delivery_clips(&lines[1], &lines, &reference, true);
        assert_eq!(kind, Delivery::Own);
        assert_eq!(clips, vec![(5.0, 9.0)]);
        assert_eq!(text, "Get out of here, now!");

        // Shorter: the speaker's reference, then the line.
        let (kind, clips, text) = delivery_clips(&lines[4], &lines, &reference, true);
        assert_eq!(kind, Delivery::Combined);
        assert_eq!(
            clips,
            vec![(1.0, 3.0), (10.0, 11.5), (5.0, 9.0), (14.0, 16.0)]
        );
        assert_eq!(text, "Hello there. Run! Get out of here, now! Not again.");

        // Already in the reference: moved to the end, not heard twice.
        let (kind, clips, text) = delivery_clips(&lines[2], &lines, &reference, true);
        assert_eq!(kind, Delivery::Combined);
        assert_eq!(clips, vec![(1.0, 3.0), (5.0, 9.0), (10.0, 11.5)]);
        assert_eq!(text, "Hello there. Get out of here, now! Run!");

        // Too short, or delivery off: the speaker's reference as is.
        for (line, on) in [(&lines[3], true), (&lines[1], false)] {
            let (kind, clips, text) = delivery_clips(line, &lines, &reference, on);
            assert_eq!(kind, Delivery::Speaker);
            assert_eq!(clips, speaker_clips);
            assert_eq!(text, reference.text);
        }
    }

    #[test]
    fn reference_clips_are_joined_with_gaps() {
        let audio = Pcm {
            samples: (0..100).map(|i| i as f32).collect(),
            rate: 20,
            channels: 1,
        };
        let joined = join_clips(&audio, &[(0.5, 1.0), (2.0, 2.25), (4.9, 9.0)]);
        // 10 + 5 (gap) + 5 + 5 (gap) + 2 (cut at the end).
        assert_eq!(joined.samples.len(), 27);
        assert_eq!(joined.samples[0], 10.0);
        assert_eq!(joined.samples[10], 0.0);
        assert_eq!(joined.samples[15], 40.0);
        assert_eq!(joined.samples[26], 99.0);
    }

    #[test]
    fn turns_are_read_from_the_worker_answer() {
        let value = json!([[0.5, 2.0, "SPEAKER_01"], [2.0, 3.5, "SPEAKER_00"]]);
        let turns = parse_turns(Some(&value)).unwrap();
        assert_eq!(turns.len(), 2);
        assert_eq!(
            (turns[1].start, turns[1].label.as_str()),
            (2.0, "SPEAKER_00")
        );
        assert!(parse_turns(Some(&json!([[0.5, "x", "A"]]))).is_err());
        assert!(parse_turns(None).is_err());
    }

    #[test]
    fn embeddings_must_match_the_lines() {
        let value = json!([[0.1, 0.2], null]);
        let parsed = parse_embeddings(Some(&value), 2).unwrap();
        assert_eq!(parsed, vec![Some(vec![0.1, 0.2]), None]);
        assert!(parse_embeddings(Some(&value), 3).is_err());
        assert!(parse_embeddings(None, 0).is_err());
    }
}
