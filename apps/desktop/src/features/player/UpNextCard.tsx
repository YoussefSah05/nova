//! The up-next card near an episode's end and the skip-intro button. Both
//! read the playback clock themselves, so the player doesn't re-render for
//! them.

import { useEffect, useState, type ReactNode, type Ref } from "react";
import { ChevronsRight, Play, X } from "@/components/icons";

import type { SeriesEpisode } from "@/types";
import { cn } from "@/lib/utils";

import { usePlaybackClock, type PlaybackClock } from "./playbackClock";
import { usePlayerOverlayFocus } from "./playerOverlayFocus";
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
  const focus = usePlayerOverlayFocus<HTMLDivElement>();
  const dismiss = () => {
    focus.restoreFocus();
    setDismissedFor(resetKey);
  };
  if (!next || !due || dismissedFor === resetKey) return null;

  return (
    <div
      ref={focus.ref}
      data-controls
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        dismiss();
      }}
      role="region"
      aria-label="Up next"
      className="nova-glass nova-panel-enter pointer-events-auto flex w-80 max-w-full items-center gap-3 rounded-xl p-3 text-white shadow-2xl"
    >
      {next.logoUrl && (
        <img
          src={next.logoUrl}
          alt=""
          className="h-14 w-24 flex-none rounded-md bg-background object-cover"
        />
      )}
      <div className="min-w-0 flex-1">
        <p className="text-xs uppercase tracking-wider text-white/55">Up next</p>
        <p className="truncate text-sm font-medium">{episodeLabel(next)}</p>
        <button
          type="button"
          onClick={onPlay}
          className="og-action is-accent is-small -ml-1 mt-0.5"
        >
          <Play />
          Play now
        </button>
      </div>
      <button
        type="button"
        aria-label="Dismiss up next"
        onClick={dismiss}
        className="og-action is-icon is-quiet is-small self-start"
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
  const focus = usePlayerOverlayFocus<HTMLButtonElement>();
  const [focused, setFocused] = useState(false);
  const [freshFor, setFreshFor] = useState<number | null>(null);
  useEffect(() => {
    if (index < 0) return;
    setFreshFor(index);
    const timer = window.setTimeout(() => setFreshFor(null), SKIP_BUTTON_VISIBLE_MS);
    return () => window.clearTimeout(timer);
  }, [index]);
  if (!chapter || (freshFor !== index && !controlsVisible && !focused)) return null;

  return (
    <button
      type="button"
      ref={focus.ref}
      data-controls
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onClick={() => onSkip(chapter.endSec)}
      className={cn(
        "og-action nova-panel-enter pointer-events-auto",
        "[filter:drop-shadow(0_1px_8px_rgba(0,0,0,0.85))]"
      )}
    >
      {chapter.label}
      <ChevronsRight className="h-4 w-4" />
    </button>
  );
}

/** One action stack at the bottom right, just above the control bar while it
 *  shows (`--player-bottom-inset`), including in the constrained cinema view.
 *  It steps aside (`hidden`) while a bar panel or the seek preview needs the
 *  same corner. */
export function PlayerActions({
  children,
  hidden = false,
  stackRef,
}: {
  children: ReactNode;
  hidden?: boolean;
  stackRef?: Ref<HTMLDivElement>;
}) {
  return (
    <div
      ref={stackRef}
      data-player-actions
      aria-hidden={hidden || undefined}
      className={cn(
        "pointer-events-none absolute right-6 z-30 flex max-w-[calc(100%-3rem)] flex-col items-end gap-2",
        "transition-[bottom,opacity] duration-[var(--duration-layout)] ease-[var(--ease-enter)] motion-reduce:transition-none",
        hidden && "invisible opacity-0"
      )}
      style={{ bottom: "calc(var(--player-bottom-inset, 0px) + 16px)" }}
    >
      {children}
    </div>
  );
}
