//! What each line says in the dub: the translation, cleaned of what the machine
//! translator invents, or the actor's own audio where a voice model would do worse.
//!
//! Measured on Tears of Steel (`docs/evaluations/dub-emotion-lipsync-2026-11.md`):
//! Opus-MT adds subtitle-corpus material to short lines ("Alex." → "Alex. - Oui.",
//! "Tom." → "C'est toi qui as fait ça."), which the voice then has to rush through
//! in the actor's half second; and screams and efforts ("Waaaaa!") sound synthetic
//! when a voice model reads them, so professional dubs keep or re-perform them.

use serde::Serialize;

/// Why a line keeps the actor's audio instead of being dubbed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Keep {
    /// A scream, effort or interjection ("Waaaaa!", "Hmm.").
    Effort,
    /// A lone name or word the translation leaves unchanged ("Alex.").
    Unchanged,
    /// A one-word line the translator turned into a sentence ("Tom." → five words).
    Invented,
}

/// The decision for one line.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Line {
    Dub(String),
    Keep(Keep),
}

/// Words with no meaning to translate: said the same in any language.
const INTERJECTIONS: &[&str] = &[
    "ah", "aah", "oh", "ooh", "uh", "um", "umm", "hm", "hmm", "mm", "mhm", "huh", "ha", "haha",
    "heh", "ugh", "argh", "whoa", "wow", "oops", "ow", "ouch", "phew", "shh", "psst", "eh", "er",
];
/// A one-word line may translate to at most this many words; more is invention.
const MAX_WORDS_FOR_ONE: usize = 3;

/// Decide whether to dub `source` with `translation`, and clean the translation.
pub fn decide(source: &str, translation: &str) -> Line {
    let source_words = words(source);
    if !source_words.is_empty()
        && source_words
            .iter()
            .all(|w| INTERJECTIONS.contains(&w.as_str()) || is_drawn_out(w))
    {
        return Line::Keep(Keep::Effort);
    }
    if source_words.iter().any(|w| is_drawn_out(w)) && source_words.len() <= 2 {
        return Line::Keep(Keep::Effort);
    }
    let cleaned = strip_invented_turn(source, translation);
    let target_words = words(&cleaned);
    if source_words.len() == 1 {
        if target_words == source_words {
            return Line::Keep(Keep::Unchanged);
        }
        if target_words.len() > MAX_WORDS_FOR_ONE {
            return Line::Keep(Keep::Invented);
        }
    }
    Line::Dub(cleaned)
}

/// Opus-MT, trained on subtitles, appends another speaker's turn after a dash
/// ("Alex. - Oui."). Keep only the first turn when the source has no dash.
fn strip_invented_turn(source: &str, translation: &str) -> String {
    let has_turn = |text: &str| text.contains(" - ") || text.contains(" – ");
    let text = translation.trim();
    if has_turn(source) {
        return text.to_string();
    }
    let first = text
        .split(" - ")
        .next()
        .unwrap_or(text)
        .split(" – ")
        .next()
        .unwrap_or(text);
    let first = first.trim();
    if first.is_empty() {
        text.to_string()
    } else {
        first.to_string()
    }
}

/// Lowercased words, letters and digits only (apostrophes join: "c'est").
fn words(text: &str) -> Vec<String> {
    text.split(|c: char| !(c.is_alphanumeric() || c == '\'' || c == '’'))
        .map(|w| w.trim_matches(|c| c == '\'' || c == '’').to_lowercase())
        .filter(|w| !w.is_empty())
        .collect()
}

/// A letter held three times or more: "waaaaa", "nooooo", "ahhh".
fn is_drawn_out(word: &str) -> bool {
    let chars: Vec<char> = word.chars().collect();
    chars
        .windows(3)
        .any(|w| w[0] == w[1] && w[1] == w[2] && w[0].is_alphabetic())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn efforts_and_screams_keep_the_actor() {
        assert_eq!(
            decide("Waaaaa!", "Waaaa ! - Oui."),
            Line::Keep(Keep::Effort)
        );
        assert_eq!(
            decide("Nooooooo!", "Non, c'est pas vrai !"),
            Line::Keep(Keep::Effort)
        );
        assert_eq!(decide("Hmm.", "Hmm."), Line::Keep(Keep::Effort));
        assert_eq!(decide("Oh, ugh!", "Oh, beurk !"), Line::Keep(Keep::Effort));
    }

    #[test]
    fn invented_turns_are_cut() {
        assert_eq!(
            decide(
                "Look, Celia, we have to go.",
                "Écoute, Celia, on doit y aller. - Oui."
            ),
            Line::Dub("Écoute, Celia, on doit y aller.".into())
        );
        // A source with its own dash keeps the translation whole.
        assert_eq!(
            decide("Wait - what?", "Attends - quoi ?"),
            Line::Dub("Attends - quoi ?".into())
        );
    }

    #[test]
    fn lone_words_keep_the_actor_when_unchanged_or_invented() {
        assert_eq!(decide("Alex.", "Alex. - Oui."), Line::Keep(Keep::Unchanged));
        assert_eq!(
            decide("Tom.", "C'est toi qui as fait ça."),
            Line::Keep(Keep::Invented)
        );
        assert_eq!(
            decide("No!", "Non, c'est pas vrai !"),
            Line::Keep(Keep::Invented)
        );
        assert_eq!(
            decide("Now.", "Tout de suite."),
            Line::Dub("Tout de suite.".into())
        );
        assert_eq!(decide("Sorry.", "Désolé."), Line::Dub("Désolé.".into()));
        assert_eq!(decide("Go!", "اذهب!"), Line::Dub("اذهب!".into()));
    }

    #[test]
    fn ordinary_lines_are_dubbed_as_translated() {
        assert_eq!(
            decide("I'm sorry.", "Je suis désolé."),
            Line::Dub("Je suis désolé.".into())
        );
        assert_eq!(
            decide(
                "Captain, we have to abort!",
                "Capitaine, nous devons arrêter !"
            ),
            Line::Dub("Capitaine, nous devons arrêter !".into())
        );
    }
}
