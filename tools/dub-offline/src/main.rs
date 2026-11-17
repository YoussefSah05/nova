//! Dub one title from the command line (milestone D1,
//! `docs/implementation/dub-d1-offline.md`).
//!
//! Reads a stored transcript from a profile database (read-only), translates its
//! lines with the installed Opus-MT models, runs the dub pipeline through the dub
//! worker and writes `<out>/<title>.dub.mkv` plus `<out>/report.json`.
//!
//! The worker's Python must see the model caches; source the dub-bench `env.sh`
//! (or set `HF_HOME`) before running.

use std::path::{Path, PathBuf};
use std::str::FromStr;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{bail, Context, Result};
use clap::Parser;
use nova_core::intelligence::{TranslateBatch, Translator};
use nova_dub::pipeline::{self, Route, Settings, SpeakerMethod};
use nova_dub::plan::{self, SourceLine};
use nova_dub::speakers::DEFAULT_THRESHOLD;
use nova_dub::worker::Worker;
use nova_media::pcm::{self, DubTrack};
use nova_storage::TranscriptRepository;
use nova_translate::MarianTranslator;
use serde_json::json;
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use tokio::process::Command;

#[derive(Parser)]
#[command(about = "Dub one title end to end, offline")]
struct Args {
    /// The film to dub.
    #[arg(long)]
    media: PathBuf,
    /// Profile database holding its transcript (opened read-only).
    #[arg(long, requires = "transcript_id", conflicts_with = "segments")]
    db: Option<PathBuf>,
    #[arg(long)]
    transcript_id: Option<i64>,
    /// Or a transcript file: `{"language", "segments": [{"start", "end", "text"}]}`
    /// (`dub_bench.transcribe`), for a title the app has not captioned in full.
    #[arg(long, required_unless_present = "db")]
    segments: Option<PathBuf>,
    /// Target languages, e.g. `fr,ar`.
    #[arg(long, value_delimiter = ',', required = true)]
    targets: Vec<String>,
    /// Output and work folder (stems are reused from here on a rerun).
    #[arg(long)]
    out: PathBuf,
    /// Python of the dub worker's environment.
    #[arg(long)]
    python: PathBuf,
    /// `resources/dub-worker/worker.py`.
    #[arg(long)]
    worker: PathBuf,
    /// Folder holding `opus-mt-<src>-<tgt>` models.
    #[arg(long)]
    opus: PathBuf,
    /// Where the separator keeps its checkpoints.
    #[arg(long)]
    separator_dir: PathBuf,
    #[arg(long, default_value = "vocals_mel_band_roformer.ckpt")]
    separator_model: String,
    /// Group speakers by per-line embeddings instead of pyannote diarization.
    #[arg(long)]
    embedding_speakers: bool,
    /// Clustering threshold for `--embedding-speakers`.
    #[arg(long, default_value_t = DEFAULT_THRESHOLD)]
    speaker_threshold: f32,
    /// Clone every line from its speaker's reference only, as D1 did, instead of
    /// from the line's own delivery.
    #[arg(long)]
    speaker_reference_only: bool,
    /// Voice model for French instead of OmniVoice: fish, qwen3 or voxcpm2.
    #[arg(long)]
    french_voice: Option<String>,
    /// Voice model for Arabic instead of OmniVoice: voxcpm2, fish or chatterbox.
    #[arg(long)]
    arabic_voice: Option<String>,
    /// Keep the machine translation as it is, without fitting it to the actors' time.
    #[arg(long)]
    no_fit: bool,
    /// Dub only the first N lines (quick checks); the rest keep the original.
    #[arg(long)]
    max_lines: Option<usize>,
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .init();
    let args = Args::parse();
    tokio::fs::create_dir_all(&args.out).await?;

    let (source_lang, segments) = match (&args.db, args.transcript_id, &args.segments) {
        (Some(db), Some(id), _) => read_transcript(db, id).await?,
        (_, _, Some(file)) => read_segments_file(file).await?,
        _ => bail!("give --db with --transcript-id, or --segments"),
    };
    let all_lines = plan::lines(&segments, f64::INFINITY);
    let lines: Vec<_> = all_lines
        .iter()
        .take(args.max_lines.unwrap_or(usize::MAX))
        .cloned()
        .collect();
    tracing::info!(
        segments = segments.len(),
        lines = all_lines.len(),
        dubbing = lines.len(),
        %source_lang,
        "line plan"
    );

    let mut command = Command::new(&args.python);
    command.arg(&args.worker);
    let mut worker = Worker::start(command, Duration::from_secs(120)).await?;
    let settings = Settings {
        separator_model: args.separator_model.clone(),
        separator_dir: args.separator_dir.clone(),
        speakers: if args.embedding_speakers {
            SpeakerMethod::Embeddings
        } else {
            SpeakerMethod::Diarize
        },
        speaker_threshold: args.speaker_threshold,
        line_delivery: !args.speaker_reference_only,
    };
    tracing::info!("separating, grouping speakers, cutting references");
    let prepared =
        pipeline::prepare(&mut worker, &args.media, &args.out, &lines, &settings).await?;
    tracing::info!(
        speakers = prepared.report.speaker_count,
        separation_sec = prepared.report.separation_sec,
        "prepared"
    );

    let mut tracks = Vec::new();
    let mut reports = Vec::new();
    for lang in &args.targets {
        let route = match lang.as_str() {
            "fr" if args.french_voice.is_some() => voice(args.french_voice.as_deref())?,
            "ar" if args.arabic_voice.is_some() => voice(args.arabic_voice.as_deref())?,
            other => Route::vod(other).with_context(|| format!("no dub route for {other}"))?,
        };
        let texts: Vec<String> = lines.iter().map(|line| line.text.clone()).collect();
        let mut translations = translate(&args.opus, &source_lang, lang, texts).await?;
        if route.sets_length() && pipeline::FIT_LANGS.contains(&lang.as_str()) && !args.no_fit {
            tracing::info!(%lang, model = pipeline::FIT_MODEL, "fitting translations to the actors' time");
            let (fitted, account) =
                pipeline::fit_translations(&mut worker, &prepared.lines, &translations, lang)
                    .await?;
            translations = fitted;
            let account_path = args.out.join(format!("fit-{lang}.json"));
            tokio::fs::write(&account_path, serde_json::to_vec_pretty(&account)?).await?;
        }
        tracing::info!(%lang, model = %route.model, "dubbing");
        let (track, report) = pipeline::dub(
            &mut worker,
            &prepared,
            &translations,
            lang,
            &route,
            &args.out,
        )
        .await?;
        let path = args.out.join(format!("dub-{lang}.wav"));
        pcm::write_wav(&path, &track).await?;
        tracing::info!(
            %lang,
            dubbed = report.dubbed,
            overflow = report.fits.overflow,
            rtf = report.rtf,
            "track written"
        );
        let (language, title) = track_label(lang);
        tracks.push(DubTrack {
            audio: path,
            language: language.into(),
            title: title.into(),
        });
        reports.push(report);
    }
    worker.shutdown(Duration::from_secs(30)).await;

    let stem = args
        .media
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "title".into());
    let movie = args.out.join(format!("{stem}.dub.mkv"));
    pcm::mux_dub(&args.media, &tracks, &movie, Duration::from_secs(3600)).await?;
    let report = json!({
        "media": args.media,
        "transcript_id": args.transcript_id,
        "source_lang": source_lang,
        "lines_total": all_lines.len(),
        "lines_dubbed": lines.len(),
        "prepare": prepared.report,
        "tracks": reports,
        "output": movie,
    });
    tokio::fs::write(
        args.out.join("report.json"),
        serde_json::to_vec_pretty(&report)?,
    )
    .await?;
    tracing::info!(output = %movie.display(), "done");
    Ok(())
}

async fn read_transcript(db: &Path, transcript_id: i64) -> Result<(String, Vec<SourceLine>)> {
    let options =
        SqliteConnectOptions::from_str(&format!("sqlite://{}", db.display()))?.read_only(true);
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await
        .context("opening the profile database")?;
    let repo = TranscriptRepository::new(&pool);
    let language = repo.language(transcript_id).await?;
    let segments = repo
        .get_segments(transcript_id)
        .await?
        .into_iter()
        .map(|s| SourceLine {
            start: s.start_sec,
            end: s.end_sec,
            text: s.text,
        })
        .collect::<Vec<_>>();
    pool.close().await;
    if segments.is_empty() {
        bail!("transcript {transcript_id} has no segments");
    }
    Ok((language, segments))
}

#[derive(serde::Deserialize)]
struct SegmentsFile {
    language: String,
    segments: Vec<FileSegment>,
}

#[derive(serde::Deserialize)]
struct FileSegment {
    start: f64,
    end: f64,
    text: String,
}

async fn read_segments_file(path: &Path) -> Result<(String, Vec<SourceLine>)> {
    let file: SegmentsFile = serde_json::from_slice(&tokio::fs::read(path).await?)
        .with_context(|| format!("reading {}", path.display()))?;
    if file.segments.is_empty() {
        bail!("{} has no segments", path.display());
    }
    let segments = file
        .segments
        .into_iter()
        .map(|s| SourceLine {
            start: s.start,
            end: s.end,
            text: s.text,
        })
        .collect();
    Ok((file.language, segments))
}

/// Opus-MT, sentence by sentence (as the caption path does). Lines whose
/// translation fails stay `None` and keep the original audio.
async fn translate(
    opus: &Path,
    source: &str,
    target: &str,
    texts: Vec<String>,
) -> Result<Vec<Option<String>>> {
    if source == target {
        return Ok(texts.into_iter().map(Some).collect());
    }
    let dir = opus.join(format!("opus-mt-{source}-{target}"));
    let (source, target) = (source.to_string(), target.to_string());
    tokio::task::spawn_blocking(move || {
        let translator = Arc::new(
            MarianTranslator::load(&dir, &source, &target)
                .with_context(|| format!("loading {}", dir.display()))?,
        );
        Ok(texts
            .iter()
            .map(|text| {
                translator
                    .translate(TranslateBatch {
                        source: &source,
                        target: &target,
                        context: &[],
                        segments: std::slice::from_ref(text),
                    })
                    .ok()
                    .and_then(|mut out| out.pop())
            })
            .collect())
    })
    .await?
}

fn track_label(lang: &str) -> (&'static str, &'static str) {
    match lang {
        "fr" => ("fra", "Français (AI dub)"),
        "ar" => ("ara", "العربية (AI dub)"),
        "en" => ("eng", "English (AI dub)"),
        _ => ("und", "AI dub"),
    }
}

/// A voice model chosen by name on the command line.
fn voice(name: Option<&str>) -> anyhow::Result<Route> {
    Ok(match name.unwrap_or_default() {
        "omnivoice" => Route::omnivoice(),
        "fish" => Route::fish(),
        "qwen3" => Route::qwen3(),
        "voxcpm2" => Route::voxcpm2(),
        "chatterbox" => Route::chatterbox(),
        other => anyhow::bail!("unknown voice {other:?}"),
    })
}
