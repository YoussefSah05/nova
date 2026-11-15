//! When the up-next card shows, and which chapter can be skipped.

import type { NativeChapter } from "./playerTypes";

/// Shorter items get no card: the end comes soon enough.
export const UP_NEXT_MIN_DURATION_SEC = 10 * 60;

/// How long before the end the card shows, by runtime.
export function upNextLeadSec(durationSec: number): number {
  if (durationSec < 15 * 60) return 20;
  if (durationSec < 45 * 60) return 30;
  return 40;
}

const CREDITS = /^\s*(end\s*)?credits\b|^\s*outro\b|^\s*ending\b/i;
const SKIPPABLE: [RegExp, string][] = [
  [/^\s*(intro|opening|op)\b/i, "Skip intro"],
  [/^\s*(recap|previously)\b/i, "Skip recap"],
];

/// Where the card shows: at a credits chapter when the file has one in the
/// last quarter, else the runtime-based lead before the end.
export function upNextStartSec(durationSec: number, chapters: NativeChapter[]): number | null {
  if (!Number.isFinite(durationSec) || !(durationSec >= UP_NEXT_MIN_DURATION_SEC)) return null;
  const credits = chapters.find(
    (c) => c.title && CREDITS.test(c.title) && c.timeSec >= durationSec * 0.75
  );
  return credits ? credits.timeSec : durationSec - upNextLeadSec(durationSec);
}

export interface SkippableChapter {
  /// Index in `chapters`, so each chapter is offered once.
  index: number;
  label: string;
  endSec: number;
}

/// The intro or recap chapter `positionSec` is in, if any. It ends where
/// the next chapter starts; the last chapter can't be skipped this way.
export function skippableChapterAt(
  chapters: NativeChapter[],
  positionSec: number
): SkippableChapter | null {
  for (let i = 0; i < chapters.length - 1; i++) {
    const c = chapters[i];
    const end = chapters[i + 1].timeSec;
    if (positionSec < c.timeSec || positionSec >= end - 1) continue;
    const match = c.title ? SKIPPABLE.find(([re]) => re.test(c.title as string)) : undefined;
    return match ? { index: i, label: match[1], endSec: end } : null;
  }
  return null;
}

/// The neighbouring item in a list, wrapping around; null with fewer than two.
export function neighbour<T>(items: T[], current: number, dir: -1 | 1): T | null {
  if (items.length < 2 || current < 0) return null;
  return items[(current + dir + items.length) % items.length];
}
