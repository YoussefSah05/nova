//! The up-next card near an episode's end and the skip-intro button. Both
//! read the playback clock themselves, so the player doesn't re-render for
//! them.

import { useEffect, useState } from "react";
import { ChevronsRight, Play, X } from "lucide-react";

import type { SeriesEpisode } from "@/types";
import { cn } from "@/lib/utils";

import { usePlaybackClock, type PlaybackClock } from "./playbackClock";
import { episodeLabel } from "./episodeMedia";
import type { NativeChapter } from "./playerTypes";
import { skippableChapterAt, upNextStartSec } from "./upNext";

/// The skip button hides this long after it appears unless the controls show.
export const SKIP_BUTTON_VISIBLE_MS = 8_000;

export function UpNextCard({
  clock,
  chapters,
  next,
  onPlay,
  resetKey,
}: {
  clock: PlaybackClock;
  chapters: NativeChapter[];
  next: SeriesEpisode | null;
  onPlay: () => void;
  /// Changing this (the item) brings back a dismissed card.
  resetKey: string;
}) {
  const due = usePlaybackClock(clock, (t) => {
    const start = upNextStartSec(t.durationSec, chapters);
    return start !== null && t.positionSec >= start && t.positionSec < t.durationSec;
  });
  const [dismissedFor, setDismissedFor] = useState<string | null>(null);
  if (!next || !due || dismissedFor === resetKey) return null;

  return (
    <div
      data-controls
      role="region"
      aria-label="Up next"
      className="nova-glass nova-panel-enter absolute bottom-28 right-6 z-30 flex w-80 items-center gap-3 rounded-xl p-3 text-white shadow-2xl"
    >
      {next.logoUrl && (
        <img
          src={next.logoUrl}
          alt=""
          className="h-14 w-24 flex-none rounded-md bg-black object-cover"
        />
      )}
      <div className="min-w-0 flex-1">
        <p className="text-[11px] uppercase tracking-wider text-white/55">Up next</p>
        <p className="truncate text-sm font-medium">{episodeLabel(next)}</p>
        <button
          type="button"
          onClick={onPlay}
          className="mt-1.5 flex items-center gap-1.5 rounded-full bg-white px-3 py-1 text-xs font-semibold text-black transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Play className="h-3.5 w-3.5 fill-current" />
          Play now
        </button>
      </div>
      <button
        type="button"
        aria-label="Dismiss up next"
        onClick={() => setDismissedFor(resetKey)}
        className="self-start rounded-full p-1 text-white/70 hover:bg-white/15 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}

export function SkipChapterButton({
  clock,
  chapters,
  controlsVisible,
  onSkip,
}: {
  clock: PlaybackClock;
  chapters: NativeChapter[];
  controlsVisible: boolean;
  onSkip: (toSec: number) => void;
}) {
  const index = usePlaybackClock(
    clock,
    (t) => skippableChapterAt(chapters, t.positionSec)?.index ?? -1
  );
  const chapter = index >= 0 ? skippableChapterAt(chapters, chapters[index].timeSec) : null;
  // Shown on entering the chapter; after a while only with the controls.
  const [freshFor, setFreshFor] = useState<number | null>(null);
  useEffect(() => {
    if (index < 0) return;
    setFreshFor(index);
    const timer = window.setTimeout(() => setFreshFor(null), SKIP_BUTTON_VISIBLE_MS);
    return () => window.clearTimeout(timer);
  }, [index]);
  if (!chapter || (freshFor !== index && !controlsVisible)) return null;

  return (
    <button
      type="button"
      data-controls
      onClick={() => onSkip(chapter.endSec)}
      className={cn(
        "nova-glass nova-panel-enter absolute bottom-28 right-6 z-30 flex items-center gap-2 rounded-full px-4 py-2",
        "text-sm font-semibold text-white shadow-xl transition-transform hover:scale-105",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      )}
    >
      {chapter.label}
      <ChevronsRight className="h-4 w-4" />
    </button>
  );
}
