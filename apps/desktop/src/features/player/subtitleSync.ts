//! Subtitle tracks from the file and the audio/subtitle offsets.

import type { NativeTrack } from "./playerTypes";
import type { CaptionMode } from "./CaptionOverlay";
import { trackLabel } from "./playerFormat";

export const DELAY_STEP_SEC = 0.1;
/// Matches the native player's limit.
export const MAX_DELAY_SEC = 10;

/// To one decimal, halves away from zero (Math.round sends -12.5 to -12).
const tenths = (sec: number) => (Math.sign(sec) * Math.round(Math.abs(sec) * 10)) / 10;

/// One step later (1) or earlier (-1), on the 0.1 s grid, within the limit.
export function stepDelay(current: number, dir: -1 | 1): number {
  const next = tenths(current + dir * DELAY_STEP_SEC);
  return Math.max(-MAX_DELAY_SEC, Math.min(MAX_DELAY_SEC, next));
}

/// "+0.2 s", "−0.3 s", or "0 s".
export function formatDelay(sec: number): string {
  const rounded = tenths(sec);
  if (rounded === 0) return "0 s";
  return `${rounded > 0 ? "+" : "−"}${Math.abs(rounded).toFixed(1)} s`;
}

/// Image subtitles (Blu-ray, DVD) can't be restyled; the label says so.
const IMAGE_CODECS = ["hdmv_pgs_subtitle", "pgssub", "dvd_subtitle", "dvdsub", "dvb_subtitle"];

export function subtitleTrackLabel(t: NativeTrack): string {
  const parts = [trackLabel(t)];
  if (t.forced) parts.push("Forced");
  if (t.codec && IMAGE_CODECS.includes(t.codec.toLowerCase())) parts.push("Image");
  return parts.join(" · ");
}

/// Caption display modes as the Subtitles page and its row name them.
export const CAPTION_MODE_LABEL: Record<CaptionMode, string> = {
  off: "Off",
  source: "Source language",
  translation: "Translation",
  dual: "Source + translation",
};
