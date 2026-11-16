//! A title's captions for the TV over AirPlay.
//!
//! The TV plays the title from the proxy, so it gets the captions there too:
//! as a subtitle rendition of the stream (`nova_hls_proxy::captions`). Its
//! lines come from the profile's stored transcript of the title's audio
//! track, which the caption session writes while captions are on (and a
//! whole-title job writes ahead of time). A translated track reads the same
//! lines and translates them as the TV asks for them, cache first, so lines
//! the Mac has translated already cost nothing.

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::{Duration, Instant};

use nova_hls_proxy::{CaptionFuture, CaptionSource, CaptionWindow, Cue, CueStyle};
use nova_storage::{CaptionStyleRepository, SourceSegment, TranscriptRepository};
use sqlx::SqlitePool;
use tokio::sync::Mutex;

/// Most lines one 4 s segment can hold.
const LINES_PER_SEGMENT: i64 = 64;
/// Gaps between transcribed windows smaller than this still count as covered.
const COVERAGE_SLACK_SEC: f64 = 0.25;
/// Nothing transcribing for this long: a segment is served at once rather
/// than waited for (it can't be filled). The grace covers a session that is
/// still starting when the TV first asks.
const IDLE_GRACE: Duration = Duration::from_secs(3);

/// Whether the title's audio track is being transcribed now.
pub type Liveness = Arc<dyn Fn() -> Pin<Box<dyn Future<Output = bool> + Send>> + Send + Sync>;

/// Translate a span's lines from the transcript's language into a track's;
/// `None` when they can't be (no route, model missing, unsupported source).
pub type Translate = Arc<
    dyn Fn(String, Vec<SourceSegment>) -> Pin<Box<dyn Future<Output = Option<Vec<Cue>>> + Send>>
        + Send
        + Sync,
>;

/// The profile's caption style, as the TV can draw it.
pub async fn profile_cue_style(pool: &SqlitePool) -> CueStyle {
    let style = CaptionStyleRepository::new(pool)
        .get()
        .await
        .unwrap_or_default();
    cue_style(&style)
}

/// The caption style for the TV: its text colour, and the box (with its
/// opacity) or no box. The TV ignores size and position.
pub fn cue_style(style: &nova_core::CaptionStyle) -> CueStyle {
    let color = match style.text_color.as_str() {
        "yellow" => "#f5d90a",
        "cyan" => "#5fe3e0",
        _ => "#ffffff",
    };
    let boxed = style.background == "box";
    CueStyle {
        color: color.into(),
        background: if boxed {
            format!("rgba(0,0,0,{:.2})", style.bg_opacity.clamp(0.0, 1.0))
        } else {
            "transparent".into()
        },
        shadow: (!boxed).then(|| "0 0 4px #000, 0 0 2px #000".into()),
    }
}

/// Whether `windows` (`[start, end)`, any order) cover `[from, to)`.
pub fn covers(windows: &[(f64, f64)], from: f64, to: f64) -> bool {
    let mut sorted = windows.to_vec();
    sorted.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut reached = from;
    for (start, end) in sorted {
        if start > reached + COVERAGE_SLACK_SEC {
            break;
        }
        reached = reached.max(end);
        if reached + COVERAGE_SLACK_SEC >= to {
            return true;
        }
    }
    reached + COVERAGE_SLACK_SEC >= to
}

/// The stored transcript of one title's audio track.
pub struct TranscriptCaptions {
    inner: Arc<Inner>,
}

struct Inner {
    pool: Arc<SqlitePool>,
    content_key: String,
    media_kind: String,
    media_id: i64,
    track: i64,
    /// Found once; the caption session may create it after AirPlay starts.
    transcript: Mutex<Option<i64>>,
    /// The transcript's language, once detected.
    language: Mutex<Option<String>>,
    transcribing: Liveness,
    grace: Duration,
    /// Since when nothing has been transcribing.
    idle_since: Mutex<Option<Instant>>,
}

impl TranscriptCaptions {
    pub fn new(
        pool: Arc<SqlitePool>,
        content_key: String,
        media_kind: String,
        media_id: i64,
        track: i64,
        transcribing: Liveness,
    ) -> Self {
        Self::with_grace(
            pool,
            content_key,
            media_kind,
            media_id,
            track,
            transcribing,
            IDLE_GRACE,
        )
    }

    fn with_grace(
        pool: Arc<SqlitePool>,
        content_key: String,
        media_kind: String,
        media_id: i64,
        track: i64,
        transcribing: Liveness,
        grace: Duration,
    ) -> Self {
        Self {
            inner: Arc::new(Inner {
                pool,
                content_key,
                media_kind,
                media_id,
                track,
                transcript: Mutex::new(None),
                language: Mutex::new(None),
                transcribing,
                grace,
                idle_since: Mutex::new(None),
            }),
        }
    }

    /// The transcript's detected language, if it exists yet.
    pub async fn language(&self) -> Option<String> {
        self.inner.language().await
    }

    /// The same lines in another language, through `translate`.
    pub fn translated(&self, translate: Translate) -> TranslatedCaptions {
        TranslatedCaptions {
            inner: Arc::clone(&self.inner),
            translate,
        }
    }
}

/// The languages Nova translates captions into, as the TV lists them.
pub const TRANSLATED_LANGUAGES: [(&str, &str); 3] =
    [("en", "English"), ("fr", "French"), ("ar", "Arabic")];

/// Translate into `target` with the local models, cache first, as live
/// captions do.
pub fn translate_into(
    target: &str,
    runtime: Arc<crate::model_runtime::ModelRuntimeManager>,
    root: Arc<std::path::PathBuf>,
    pool: Arc<SqlitePool>,
) -> Translate {
    let target = target.to_string();
    Arc::new(move |language, lines| {
        let (runtime, root, pool, target) = (
            Arc::clone(&runtime),
            Arc::clone(&root),
            Arc::clone(&pool),
            target.clone(),
        );
        Box::pin(async move {
            let source = crate::commands::translation::language_base(&language)?;
            let cancel = crate::model_runtime::RuntimeCancellation::default();
            let ctx = crate::commands::translation::TranslateContext {
                runtime: &runtime,
                root: &root,
                pool: &pool,
                cancel: &cancel,
                due: None,
                class: crate::resource_policy::WorkClass::Realtime,
            };
            match crate::commands::translation::translate_lines(&ctx, lines, &source, &target).await
            {
                Ok(cues) => Some(
                    cues.into_iter()
                        .map(|c| Cue {
                            start_sec: c.start,
                            end_sec: c.end,
                            text: c.text,
                        })
                        .collect(),
                ),
                Err(e) => {
                    tracing::debug!(%target, error = ?e, "airplay: caption translation failed");
                    None
                }
            }
        })
    })
}

/// A title's stored lines, translated for the TV.
pub struct TranslatedCaptions {
    inner: Arc<Inner>,
    translate: Translate,
}

impl CaptionSource for TranslatedCaptions {
    fn window(&self, from_sec: f64, to_sec: f64) -> CaptionFuture {
        let (inner, translate) = (Arc::clone(&self.inner), Arc::clone(&self.translate));
        Box::pin(async move {
            let (lines, ready) = inner.lines(from_sec, to_sec).await;
            let style = Some(inner.style().await);
            // Translated once the span is final: a waiting segment looks
            // again every half second and would translate each time.
            if !ready || lines.is_empty() {
                return CaptionWindow {
                    cues: Vec::new(),
                    ready,
                    style,
                };
            }
            let cues = match inner.language().await {
                Some(language) => translate(language, lines).await.unwrap_or_default(),
                None => Vec::new(),
            };
            CaptionWindow { cues, ready, style }
        })
    }
}

impl Inner {
    async fn transcript_id(&self) -> Option<i64> {
        let mut known = self.transcript.lock().await;
        if known.is_none() {
            *known = TranscriptRepository::new(&self.pool)
                .get_for_media_track(
                    &self.content_key,
                    &self.media_kind,
                    self.media_id,
                    self.track,
                )
                .await
                .ok()
                .flatten()
                .map(|t| t.id);
        }
        *known
    }

    async fn language(&self) -> Option<String> {
        let mut known = self.language.lock().await;
        if known.is_none() {
            let id = self.transcript_id().await?;
            *known = TranscriptRepository::new(&self.pool)
                .language(id)
                .await
                .ok()
                .filter(|l| !l.is_empty() && l != "auto");
        }
        known.clone()
    }

    /// Nothing has been transcribing this title for the grace period.
    async fn idle(&self) -> bool {
        let mut since = self.idle_since.lock().await;
        if (self.transcribing)().await {
            *since = None;
            return false;
        }
        since.get_or_insert_with(Instant::now).elapsed() >= self.grace
    }

    /// The stored lines overlapping a span, and whether it is final.
    async fn lines(&self, from: f64, to: f64) -> (Vec<SourceSegment>, bool) {
        let Some(id) = self.transcript_id().await else {
            return (Vec::new(), self.idle().await);
        };
        let repo = TranscriptRepository::new(&self.pool);
        let lines = repo
            .segments_overlapping(id, from, to, LINES_PER_SEGMENT)
            .await
            .unwrap_or_default();
        let ready = repo.is_complete(id).await.unwrap_or(false)
            || repo
                .covered_windows(id)
                .await
                .is_ok_and(|windows| covers(&windows, from, to))
            || self.idle().await;
        (lines, ready)
    }

    async fn window(&self, from: f64, to: f64) -> CaptionWindow {
        let (lines, ready) = self.lines(from, to).await;
        let cues = lines
            .into_iter()
            .map(|s| Cue {
                start_sec: s.start_sec,
                end_sec: s.end_sec,
                text: s.text,
            })
            .collect();
        CaptionWindow {
            cues,
            ready,
            style: Some(self.style().await),
        }
    }

    /// The profile's caption style, as the TV can draw it.
    async fn style(&self) -> CueStyle {
        profile_cue_style(&self.pool).await
    }
}

impl CaptionSource for TranscriptCaptions {
    fn window(&self, from_sec: f64, to_sec: f64) -> CaptionFuture {
        let inner = Arc::clone(&self.inner);
        Box::pin(async move { inner.window(from_sec, to_sec).await })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_tv_style_is_a_box_or_bare_text_in_the_chosen_colour() {
        let boxed = cue_style(&nova_core::CaptionStyle {
            text_color: "yellow".into(),
            background: "box".into(),
            bg_opacity: 0.6,
            ..Default::default()
        });
        assert_eq!(boxed.color, "#f5d90a");
        assert_eq!(boxed.background, "rgba(0,0,0,0.60)");
        assert!(boxed.shadow.is_none());
        let bare = cue_style(&nova_core::CaptionStyle::default());
        assert_eq!(bare.color, "#ffffff");
        assert_eq!(bare.background, "transparent");
        assert!(bare.shadow.is_some());
    }

    #[test]
    fn coverage_joins_touching_windows_in_any_order() {
        let windows = [(30.0, 57.0), (0.0, 27.0), (26.9, 30.1)];
        assert!(covers(&windows, 4.0, 8.0));
        assert!(covers(&windows, 52.0, 56.0));
        assert!(!covers(&windows, 56.0, 60.0));
        assert!(!covers(&[(10.0, 40.0)], 4.0, 8.0), "a gap before the span");
        assert!(!covers(&[], 0.0, 4.0));
        assert!(covers(&[(0.0, 3.9)], 0.0, 4.0), "within the slack");
    }

    #[tokio::test]
    async fn the_window_reads_lines_and_coverage_from_the_stored_transcript() {
        let dir = tempfile::tempdir().unwrap();
        let pool = Arc::new(
            nova_storage::init_profile_db(dir.path().join("p.db").to_str().unwrap())
                .await
                .unwrap(),
        );
        let live = Arc::new(std::sync::atomic::AtomicBool::new(true));
        let transcribing: Liveness = {
            let live = Arc::clone(&live);
            Arc::new(move || {
                let on = live.load(std::sync::atomic::Ordering::SeqCst);
                Box::pin(async move { on })
            })
        };
        let source = TranscriptCaptions::with_grace(
            Arc::clone(&pool),
            "key".into(),
            "vod".into(),
            7,
            0,
            transcribing,
            Duration::ZERO,
        );
        // No transcript yet: nothing, not ready while a session transcribes.
        let empty = source.window(0.0, 4.0).await;
        assert!(!empty.ready && empty.cues.is_empty());

        let repo = TranscriptRepository::new(&pool);
        let id = repo
            .get_or_create_transcript("key", "vod", 7, 0, "fr", "test", "a.vtt", "a.json")
            .await
            .unwrap();
        let line = |seq, start_sec, end_sec, text: &str| nova_core::TranscriptSegment {
            seq,
            start_sec,
            end_sec,
            text: text.into(),
            words: None,
        };
        repo.append_segments(
            id,
            &[
                line(0, 1.0, 2.5, "Bonjour"),
                line(1, 9.0, 10.0, "Plus tard"),
            ],
        )
        .await
        .unwrap();
        repo.record_window(id, 0.0, 6.0).await.unwrap();

        let first = source.window(0.0, 4.0).await;
        assert!(first.ready);
        assert_eq!(first.cues.len(), 1);
        assert_eq!(first.cues[0].text, "Bonjour");
        let later = source.window(8.0, 12.0).await;
        assert!(!later.ready, "not transcribed that far");
        assert_eq!(later.cues[0].text, "Plus tard");
        assert_eq!(source.language().await.as_deref(), Some("fr"));

        // Nothing transcribing: served as it is, without waiting.
        live.store(false, std::sync::atomic::Ordering::SeqCst);
        assert!(source.window(8.0, 12.0).await.ready);
        live.store(true, std::sync::atomic::Ordering::SeqCst);
        assert!(!source.window(8.0, 12.0).await.ready);

        repo.mark_complete(id).await.unwrap();
        assert!(source.window(8.0, 12.0).await.ready);
    }

    #[tokio::test]
    async fn a_translated_track_translates_final_spans_from_the_transcript_language() {
        let dir = tempfile::tempdir().unwrap();
        let pool = Arc::new(
            nova_storage::init_profile_db(dir.path().join("p.db").to_str().unwrap())
                .await
                .unwrap(),
        );
        let transcribing: Liveness = Arc::new(|| Box::pin(async { true }));
        let source = TranscriptCaptions::with_grace(
            Arc::clone(&pool),
            "key".into(),
            "vod".into(),
            7,
            0,
            transcribing,
            Duration::ZERO,
        );
        let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let translate: Translate = {
            let calls = Arc::clone(&calls);
            Arc::new(move |language, lines| {
                calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                Box::pin(async move {
                    Some(
                        lines
                            .into_iter()
                            .map(|l| Cue {
                                start_sec: l.start_sec,
                                end_sec: l.end_sec,
                                text: format!("[{language}→fr] {}", l.text),
                            })
                            .collect(),
                    )
                })
            })
        };
        let french = source.translated(translate);

        let repo = TranscriptRepository::new(&pool);
        let id = repo
            .get_or_create_transcript("key", "vod", 7, 0, "en", "test", "a.vtt", "a.json")
            .await
            .unwrap();
        repo.append_segments(
            id,
            &[
                nova_core::TranscriptSegment {
                    seq: 0,
                    start_sec: 1.0,
                    end_sec: 2.0,
                    text: "Hello".into(),
                    words: None,
                },
                nova_core::TranscriptSegment {
                    seq: 1,
                    start_sec: 9.0,
                    end_sec: 10.0,
                    text: "Later".into(),
                    words: None,
                },
            ],
        )
        .await
        .unwrap();
        repo.record_window(id, 0.0, 6.0).await.unwrap();

        let done = french.window(0.0, 4.0).await;
        assert!(done.ready);
        assert_eq!(done.cues[0].text, "[en→fr] Hello");
        // Not final yet: not translated (it would be again on every look).
        let pending = french.window(8.0, 12.0).await;
        assert!(!pending.ready && pending.cues.is_empty());
        assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 1);
    }
}
