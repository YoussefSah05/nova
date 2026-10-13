//! On-device translation for Nova.
//!
//! - [`marian`]: Marian/Opus-MT models (one per direction) on the app's single
//!   ONNX Runtime. The AI22 benchmark chose them as the v1 default
//!   (`docs/evaluations/ai22-2026-10-07.md`).
//! - [`MarianTranslator`] wraps one model behind the backend-neutral
//!   [`Translator`] contract; [`PivotTranslator`] chains two of them through
//!   English for directions without a direct model (fr↔ar).
//!
//! Only committed caption text is translated; provisional text never is.
//! Callers cache results (see `transcript_translations`), so this crate only
//! computes.

pub mod marian;

use std::path::Path;
use std::sync::Arc;

use nova_core::intelligence::{EngineError, ProviderKind, TranslateBatch, Translator};
use thiserror::Error;

pub use marian::Marian;

#[derive(Debug, Error)]
pub enum TranslateError {
    #[error("could not load the translation model: {0}")]
    Load(String),
    #[error("translation failed: {0}")]
    Inference(String),
}

impl From<TranslateError> for EngineError {
    fn from(error: TranslateError) -> Self {
        match error {
            TranslateError::Load(_) => EngineError::LoadFailed,
            TranslateError::Inference(_) => EngineError::InferenceFailed,
        }
    }
}

/// Threads per model: translation runs beside playback and live ASR, so it
/// stays small. Measured at 175 ms p50 per sentence (en→fr).
const THREADS: usize = 2;

/// One Marian model for one direction.
pub struct MarianTranslator {
    source: String,
    target: String,
    model: Marian,
}

impl MarianTranslator {
    pub fn load(dir: &Path, source: &str, target: &str) -> Result<Self, TranslateError> {
        Ok(Self {
            source: source.to_string(),
            target: target.to_string(),
            model: Marian::load(dir, target, THREADS)?,
        })
    }
}

impl Translator for MarianTranslator {
    fn provider(&self) -> ProviderKind {
        ProviderKind::Local
    }

    fn supports(&self, source: &str, target: &str) -> bool {
        source == self.source && target == self.target
    }

    /// Sentence by sentence: Marian has no use for the preceding lines, and
    /// given several sentences at once it often translates only some of them
    /// ("Are you ready? Of course you're ready. You're a rockstar." came back
    /// as "Vous êtes prêt ?"). Each caption is split into sentences, they are
    /// translated one by one and joined again.
    fn translate(&self, batch: TranslateBatch<'_>) -> Result<Vec<String>, EngineError> {
        if !self.supports(batch.source, batch.target) {
            return Err(EngineError::UnsupportedLanguage);
        }
        batch
            .segments
            .iter()
            .map(|segment| {
                // Line by line, so a two-line caption stays two lines.
                let lines = segment
                    .lines()
                    .map(|line| {
                        let parts = sentences(line)
                            .into_iter()
                            .filter(|sentence| !sentence.is_empty())
                            .map(|sentence| {
                                self.model
                                    .translate(sentence)
                                    .map(|out| tidy(sentence, out))
                                    .map_err(EngineError::from)
                            })
                            .collect::<Result<Vec<_>, _>>()?;
                        Ok(parts.join(" "))
                    })
                    .collect::<Result<Vec<_>, EngineError>>()?;
                Ok(lines.join("\n"))
            })
            .collect()
    }
}

/// Split one line of caption text into sentences at `.`, `?`, `!`, `…` or
/// `؟` followed by a space, keeping the punctuation (and a closing quote or
/// French `»`). Abbreviations do not end a sentence: dotted ones ("p.m.",
/// "e.g.", "U.S."), titles ("Mr.", "Dr."), initials, "etc." before a
/// lowercase word, and "No."/"Vol."/"p." before a number. A decimal point
/// never does (no space). Pieces with no letters or digits (a spaced
/// ellipsis) stay with the sentence before them.
pub fn sentences(text: &str) -> Vec<&str> {
    const TITLES: [&str; 11] = [
        "mr", "mrs", "ms", "dr", "st", "jr", "sr", "vs", "mt", "mme", "prof",
    ];
    const BEFORE_NUMBER: [&str; 5] = ["no", "vol", "p", "pp", "nos"];
    const ENDS: [char; 5] = ['.', '?', '!', '…', '؟'];
    const CLOSERS: [char; 5] = ['"', '”', '»', ')', '\''];
    let spaces = |c: char| matches!(c, ' ' | '\u{a0}' | '\u{202f}');

    let mut cuts: Vec<usize> = Vec::new();
    let mut i = 0;
    while i < text.len() {
        let c = text[i..].chars().next().expect("in bounds");
        i += c.len_utf8();
        if !ENDS.contains(&c) {
            continue;
        }
        let mark = i - c.len_utf8();
        // Absorb runs like "?!" or "..." and closing quotes, including a
        // French "»" after a (non-breaking) space.
        let mut end = i;
        loop {
            let rest = &text[end..];
            if let Some(next) = rest
                .chars()
                .next()
                .filter(|n| ENDS.contains(n) || CLOSERS.contains(n))
            {
                end += next.len_utf8();
                continue;
            }
            let trimmed = rest.trim_start_matches(spaces);
            if trimmed.starts_with('»') && trimmed.len() < rest.len() {
                end += rest.len() - trimmed.len() + '»'.len_utf8();
                continue;
            }
            break;
        }
        i = end;
        let after = &text[end..];
        if !after.starts_with(char::is_whitespace) {
            continue;
        }
        if c == '.' {
            let word = text[..mark]
                .rsplit(char::is_whitespace)
                .next()
                .unwrap_or_default()
                .trim_start_matches(['"', '“', '«', '(']);
            let lower = word.to_lowercase();
            let next = after.trim_start().chars().next();
            let initial = word.chars().count() == 1 && word.chars().all(char::is_uppercase);
            let dotted = word.contains('.');
            let title = TITLES.contains(&lower.as_str());
            let numbered =
                BEFORE_NUMBER.contains(&lower.as_str()) && next.is_some_and(|n| n.is_ascii_digit());
            let etc = lower == "etc" && next.is_some_and(char::is_lowercase);
            if initial || dotted || title || numbered || etc {
                continue;
            }
        }
        cuts.push(end);
    }

    let mut out: Vec<&str> = Vec::new();
    let mut start = 0;
    for cut in cuts.into_iter().chain(std::iter::once(text.len())) {
        let piece = text[start..cut].trim();
        if !piece.is_empty() {
            match out.last_mut() {
                // No letters or digits ("." of a spaced ellipsis): keep it
                // with the sentence it belongs to.
                Some(previous) if !piece.chars().any(char::is_alphanumeric) => {
                    let from = previous.as_ptr() as usize - text.as_ptr() as usize;
                    *previous = text[from..cut].trim();
                }
                _ => out.push(piece),
            }
        }
        start = cut;
    }
    if out.is_empty() {
        out.push(text.trim());
    }
    out
}

/// Opus-MT's subtitle training data starts many lines with a dialogue dash;
/// drop one the source line did not have.
fn tidy(source: &str, translated: String) -> String {
    let trimmed = translated.trim();
    match trimmed
        .strip_prefix("- ")
        .or_else(|| trimmed.strip_prefix("– "))
    {
        Some(rest) if !source.trim_start().starts_with(['-', '–']) => rest.to_string(),
        _ => trimmed.to_string(),
    }
}

/// `source → pivot → target` through two translators, for a direction with
/// no direct model. Quality and latency compound, so it is chosen only when
/// no direct route exists.
pub struct PivotTranslator {
    first: Arc<dyn Translator>,
    second: Arc<dyn Translator>,
    pivot: String,
}

impl PivotTranslator {
    pub fn new(first: Arc<dyn Translator>, second: Arc<dyn Translator>, pivot: &str) -> Self {
        Self {
            first,
            second,
            pivot: pivot.to_string(),
        }
    }
}

impl Translator for PivotTranslator {
    fn provider(&self) -> ProviderKind {
        ProviderKind::Local
    }

    fn supports(&self, source: &str, target: &str) -> bool {
        self.first.supports(source, &self.pivot) && self.second.supports(&self.pivot, target)
    }

    fn translate(&self, batch: TranslateBatch<'_>) -> Result<Vec<String>, EngineError> {
        if !self.supports(batch.source, batch.target) {
            return Err(EngineError::UnsupportedLanguage);
        }
        let via = self.first.translate(TranslateBatch {
            target: &self.pivot,
            // Context is in the source and target languages, not the pivot.
            context: &[],
            ..batch
        })?;
        self.second.translate(TranslateBatch {
            source: &self.pivot,
            target: batch.target,
            context: &[],
            segments: &via,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Appends its direction to every segment.
    struct Tagging(&'static str, &'static str);
    impl Translator for Tagging {
        fn provider(&self) -> ProviderKind {
            ProviderKind::Local
        }
        fn supports(&self, source: &str, target: &str) -> bool {
            source == self.0 && target == self.1
        }
        fn translate(&self, batch: TranslateBatch<'_>) -> Result<Vec<String>, EngineError> {
            Ok(batch
                .segments
                .iter()
                .map(|s| format!("{s}>{}", self.1))
                .collect())
        }
    }

    #[test]
    fn captions_split_into_sentences() {
        assert_eq!(
            sentences("Are you ready? Of course you're ready. You're a rockstar."),
            [
                "Are you ready?",
                "Of course you're ready.",
                "You're a rockstar."
            ]
        );
        assert_eq!(
            sentences("Wait... what?! No."),
            ["Wait...", "what?!", "No."]
        );
        assert_eq!(
            sentences("Mr. Smith paid 3.50 for it. Dr. Who agreed."),
            ["Mr. Smith paid 3.50 for it.", "Dr. Who agreed."]
        );
        assert_eq!(
            sentences("J. R. R. Tolkien wrote it."),
            ["J. R. R. Tolkien wrote it."]
        );
        assert_eq!(
            sentences("هل أنت مستعد؟ بالطبع."),
            ["هل أنت مستعد؟", "بالطبع."]
        );
        assert_eq!(
            sentences("\"Go!\" she said. Then left"),
            ["\"Go!\"", "she said.", "Then left"]
        );
        assert_eq!(sentences("no punctuation here"), ["no punctuation here"]);
        assert_eq!(
            sentences("See you at 3 p.m. tomorrow. Bring tools, e.g. a hammer."),
            ["See you at 3 p.m. tomorrow.", "Bring tools, e.g. a hammer."]
        );
        assert_eq!(
            sentences("I live in the U.S. now."),
            ["I live in the U.S. now."]
        );
        assert_eq!(
            sentences("No. 5 is mine. I said no. Fine."),
            ["No. 5 is mine.", "I said no.", "Fine."]
        );
        assert_eq!(
            sentences("Pens, paper, etc. are here."),
            ["Pens, paper, etc. are here."]
        );
        assert_eq!(
            sentences("« Bonjour ! » dit-il. Puis rien."),
            ["« Bonjour ! »", "dit-il.", "Puis rien."]
        );
        assert_eq!(
            sentences("« Salut\u{202f}! » Oui."),
            ["« Salut\u{202f}! »", "Oui."]
        );
        assert_eq!(sentences("Wait. . . what"), ["Wait. . .", "what"]);
        assert_eq!(sentences("   "), [""]);
    }

    #[test]
    fn a_dialogue_dash_is_kept_only_when_the_source_has_one() {
        assert_eq!(
            tidy("Are you ready?", "- Vous êtes prêt ?".into()),
            "Vous êtes prêt ?"
        );
        assert_eq!(
            tidy("- Are you ready?", "- Vous êtes prêt ?".into()),
            "- Vous êtes prêt ?"
        );
        assert_eq!(tidy("Yes.", " Oui. ".into()), "Oui.");
    }

    #[test]
    fn pivot_chains_through_english_in_order() {
        let pivot = PivotTranslator::new(
            Arc::new(Tagging("fr", "en")),
            Arc::new(Tagging("en", "ar")),
            "en",
        );
        assert!(pivot.supports("fr", "ar"));
        assert!(!pivot.supports("ar", "fr"));
        let segments = vec!["bonjour".to_string(), "merci".to_string()];
        let out = pivot
            .translate(TranslateBatch {
                source: "fr",
                target: "ar",
                context: &[],
                segments: &segments,
            })
            .unwrap();
        assert_eq!(out, ["bonjour>en>ar", "merci>en>ar"]);
        assert_eq!(
            pivot.translate(TranslateBatch {
                source: "ar",
                target: "fr",
                context: &[],
                segments: &segments,
            }),
            Err(EngineError::UnsupportedLanguage)
        );
    }

    /// Real models, when available: `NOVA_TEST_OPUS_DIR=/path/to/models/opus`.
    #[test]
    fn opus_models_translate_when_present() {
        let Some(root) = std::env::var_os("NOVA_TEST_OPUS_DIR") else {
            return;
        };
        let root = std::path::PathBuf::from(root);
        let en_fr = MarianTranslator::load(&root.join("opus-mt-en-fr"), "en", "fr").unwrap();
        let segments = vec!["The weather is nice today.".to_string()];
        let out = en_fr
            .translate(TranslateBatch {
                source: "en",
                target: "fr",
                context: &[],
                segments: &segments,
            })
            .unwrap();
        assert!(out[0].to_lowercase().contains("aujourd'hui"), "{out:?}");
        let en_ar = MarianTranslator::load(&root.join("opus-mt-en-ar"), "en", "ar").unwrap();
        let out = en_ar
            .translate(TranslateBatch {
                source: "en",
                target: "ar",
                context: &[],
                segments: &segments,
            })
            .unwrap();
        assert!(
            out[0]
                .chars()
                .any(|c| ('\u{0600}'..='\u{06FF}').contains(&c)),
            "Arabic output: {out:?}"
        );
        let run = |model: &str, source: &str, target: &str, text: &str| {
            let translator = MarianTranslator::load(&root.join(model), source, target).unwrap();
            let segments = vec![text.to_string()];
            let out = translator
                .translate(TranslateBatch {
                    source,
                    target,
                    context: &[],
                    segments: &segments,
                })
                .unwrap();
            eprintln!("{source}->{target}: {text:?} => {out:?}");
            out.into_iter().next().unwrap()
        };
        let fr_en = run("opus-mt-fr-en", "fr", "en", "Il fait beau aujourd'hui.");
        assert!(fr_en.to_lowercase().contains("today"), "{fr_en}");
        let ar_en = run("opus-mt-ar-en", "ar", "en", "الطقس جميل اليوم.");
        assert!(ar_en.to_lowercase().contains("today"), "{ar_en}");
        // fr → ar has no direct model: the route pivots through English.
        let via = run("opus-mt-fr-en", "fr", "en", "Bonsoir et bienvenue.");
        let fr_ar = run("opus-mt-en-ar", "en", "ar", &via);
        assert!(
            fr_ar
                .chars()
                .any(|c| ('\u{0600}'..='\u{06FF}').contains(&c)),
            "{fr_ar}"
        );
    }
}
