// Subtitle line breaking for display. Mirrors `break_lines` in
// crates/align/src/cues.rs (the VTT export), which documents the rules
// (Netflix Timed Text Style Guide, BBC subtitle guidelines): at most two
// lines of 42 characters, broken after a sentence end or clause mark, else
// before a conjunction or preposition, never right after an article.
//
// Stored captions stay on one line so translation reads whole sentences;
// the break is applied only where a cue is drawn.

export const MAX_LINE_CHARS = 42;

const NO_BREAK_AFTER = new Set([
  "a",
  "an",
  "the",
  "my",
  "your",
  "his",
  "her",
  "our",
  "their",
  "this",
  "that's",
  "le",
  "la",
  "les",
  "l'",
  "un",
  "une",
  "des",
  "du",
  "au",
  "aux",
  "mon",
  "ma",
  "mes",
  "ton",
  "ta",
  "ce",
  "cette",
  "ces",
  "son",
  "sa",
  "ses",
]);

const BREAK_BEFORE = new Set([
  "and",
  "but",
  "or",
  "so",
  "because",
  "if",
  "when",
  "while",
  "which",
  "who",
  "that",
  "to",
  "of",
  "in",
  "on",
  "at",
  "for",
  "with",
  "from",
  "et",
  "mais",
  "ou",
  "donc",
  "parce",
  "quand",
  "si",
  "qui",
  "que",
  "pour",
  "avec",
  "dans",
  "sur",
  "de",
  "و",
  "ثم",
  "لكن",
  "أو",
  "في",
  "على",
  "من",
  "إلى",
  "عن",
  "لأن",
  "إذا",
]);

const length = (s: string) => [...s].length;

function bare(word: string): string {
  // Marks (\p{M}, e.g. Arabic harakat) stay, as with Rust's is_alphanumeric.
  return word.replace(/^[^\p{L}\p{M}\p{N}']+|[^\p{L}\p{M}\p{N}']+$/gu, "").toLowerCase();
}

function closesSentence(word: string): boolean {
  return /[.?!…؟]["'»”)]*$/u.test(word);
}

function boundaryScore(words: string[], i: number): number {
  const here = words[i];
  if (NO_BREAK_AFTER.has(bare(here))) return -10;
  if (closesSentence(here)) return 6;
  if (/[,;:،؛]$/u.test(here) || here === "-" || here === "–" || here === "—") return 4;
  if (BREAK_BEFORE.has(bare(words[i + 1]))) return 2;
  return 0;
}

const lineLength = (ws: string[]) => ws.reduce((n, w) => n + length(w), 0) + ws.length - 1;

/** Wrap caption text to at most two lines for display. */
export function breakCaptionLines(text: string): string {
  const trimmed = text.trim();
  if (length(trimmed) <= MAX_LINE_CHARS || trimmed.includes("\n")) return trimmed;
  const words = trimmed.split(/\s+/);
  if (words.length < 2) return trimmed;

  const total = lineLength(words);
  let best = { value: -Infinity, at: Math.floor(words.length / 2) };
  let left = 0;
  for (let i = 0; i < words.length - 1; i++) {
    left += length(words[i]) + (i > 0 ? 1 : 0);
    const right = total - left - 1;
    const value = boundaryScore(words, i) - Math.abs(left - right) / 10;
    if (value > best.value) best = { value, at: i + 1 };
  }
  let at = best.at;
  while (at > 1 && lineLength(words.slice(0, at)) > MAX_LINE_CHARS) at--;
  while (at < words.length - 1 && lineLength(words.slice(at)) > MAX_LINE_CHARS) at++;
  return `${words.slice(0, at).join(" ")}\n${words.slice(at).join(" ")}`;
}
