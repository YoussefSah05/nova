//! The parts of the control bar that follow playback time. Each one subscribes
//! to the playback clock itself, so a position report re-renders only these
//! and not the whole player.

import { useState } from "react";

import { Slider } from "@/components/ui/slider";

import { usePlaybackClock, type PlaybackClock, type PlaybackTime } from "./playbackClock";
import { cardCentre, formatTime } from "./playerFormat";
import { chapterAt, type NativeChapter } from "./playerTypes";

const progressPct = (t: PlaybackTime) =>
  t.durationSec ? Math.min(100, (t.positionSec / t.durationSec) * 100) : 0;
const bufferedPct = (t: PlaybackTime) =>
  t.durationSec ? Math.min(100, (t.bufferedEndSec / t.durationSec) * 100) : 0;
const duration = (t: PlaybackTime) => t.durationSec;
const wholeSeconds = (t: PlaybackTime) => Math.floor(t.positionSec);

/// Width of the thumbnail in the hover card.
const PREVIEW_WIDTH = 160;
/// Widest the card's label can be (`max-w-[200px]`), and a time-only label.
const LABEL_MAX_WIDTH = 200;
const TIME_LABEL_WIDTH = 48;

/// VOD seek bar: buffered range, chapter ticks, the slider and a hover card
/// with the thumbnail, time and chapter.
export function SeekBar({
  clock,
  onSeek,
  previewSec = null,
  chapters = [],
  thumbnailAt,
}: {
  clock: PlaybackClock;
  onSeek: (sec: number) => void;
  /// A keyboard or wheel seek target to show in place of the playhead.
  previewSec?: number | null;
  chapters?: NativeChapter[];
  /// The thumbnail to show for a time, if one has loaded.
  thumbnailAt?: (sec: number) => string | null;
}) {
  const playhead = usePlaybackClock(clock, progressPct);
  const buffered = usePlaybackClock(clock, bufferedPct);
  const durationSec = usePlaybackClock(clock, duration);
  const [hover, setHover] = useState<{ pct: number; width: number } | null>(null);
  const hoverTime = hover != null && durationSec > 0 ? hover.pct * durationSec : null;
  const progress =
    previewSec != null && durationSec > 0
      ? Math.min(100, (previewSec / durationSec) * 100)
      : playhead;
  // A mark at the very start says nothing on the bar.
  const ticks =
    durationSec > 0 ? chapters.filter((c) => c.timeSec > 1 && c.timeSec < durationSec) : [];
  const thumbnail = hoverTime != null ? (thumbnailAt?.(hoverTime) ?? null) : null;
  const chapter = hoverTime != null ? chapterAt(chapters, hoverTime) : null;
  const cardWidth =
    thumbnail || chapter?.title ? Math.max(PREVIEW_WIDTH, LABEL_MAX_WIDTH) : TIME_LABEL_WIDTH;
  const cardLeft = hover != null ? cardCentre(hover.pct * hover.width, hover.width, cardWidth) : 0;

  return (
    <div
      data-seekbar
      className="group relative py-1.5"
      onPointerMove={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        setHover({
          pct: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)),
          width: r.width,
        });
      }}
      onPointerLeave={() => setHover(null)}
    >
      {/* Buffered range, behind the slider's own track. */}
      <div className="pointer-events-none absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 overflow-hidden rounded-full">
        <div className="h-full bg-white/25" style={{ width: `${buffered}%` }} />
      </div>
      <Slider
        value={[Math.max(0, Math.min(100, progress))]}
        max={100}
        step={0.1}
        onValueChange={(v) => onSeek((v[0] / 100) * durationSec)}
        aria-label="Seek"
      />
      {/* Chapter starts: small gaps cut into the track. */}
      {ticks.map((c, i) => (
        <span
          key={i}
          data-chapter-tick
          aria-hidden
          className="pointer-events-none absolute top-1/2 h-1.5 w-0.5 -translate-x-1/2 -translate-y-1/2 bg-black/70"
          style={{ left: `${(c.timeSec / durationSec) * 100}%` }}
        />
      ))}
      {hoverTime != null && (
        <div
          className="pointer-events-none absolute bottom-full mb-1 flex -translate-x-1/2 flex-col items-center gap-1"
          style={{ left: cardLeft }}
        >
          {thumbnail && (
            <img
              src={thumbnail}
              alt=""
              className="aspect-video rounded-md bg-black object-cover shadow-lg ring-1 ring-white/15"
              style={{ width: PREVIEW_WIDTH }}
            />
          )}
          <div className="flex max-w-[200px] flex-col items-center rounded bg-black/85 px-1.5 py-0.5 text-center shadow-md">
            {chapter?.title && (
              <span className="truncate text-[11px] font-medium text-white">{chapter.title}</span>
            )}
            <span className="text-[11px] tabular-nums text-white/85">{formatTime(hoverTime)}</span>
          </div>
        </div>
      )}
    </div>
  );
}

/// Live bar with the "Go live" action. `isAtLiveEdge` answers for a position.
export function LiveBar({
  clock,
  isAtLiveEdge,
  onJumpToLive,
}: {
  clock: PlaybackClock;
  isAtLiveEdge: (positionSec: number) => boolean;
  onJumpToLive: () => void;
}) {
  const atLiveEdge = usePlaybackClock(clock, (t) => isAtLiveEdge(t.positionSec));
  // Live streams have no duration, so the buffered and played ranges are empty.
  const buffered = 0;
  const progress = 0;
  return (
    <div className="flex items-center gap-3">
      <div className="relative h-1 flex-1 overflow-hidden rounded-full bg-white/15">
        <div
          className="absolute inset-y-0 left-0 bg-white/25"
          style={{ width: `${buffered || 100}%` }}
        />
        <div
          className="absolute inset-y-0 left-0 bg-red-500"
          style={{ width: `${atLiveEdge ? 100 : progress}%` }}
        />
      </div>
      {/* At the edge it is a status; behind it, the button back to live. */}
      {atLiveEdge ? (
        <span
          role="status"
          className="flex items-center gap-1.5 rounded-full bg-red-500/15 px-2.5 py-1 text-[11px] font-medium uppercase tracking-wide text-red-400"
        >
          <span className="h-1.5 w-1.5 rounded-full bg-red-500" />
          Live
        </span>
      ) : (
        <button
          type="button"
          onClick={onJumpToLive}
          className="flex items-center gap-1.5 rounded-full bg-white/10 px-2.5 py-1 text-[11px] font-medium uppercase tracking-wide text-white/85 transition-colors hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="h-1.5 w-1.5 rounded-full bg-white/50" />
          Go live
        </button>
      )}
    </div>
  );
}

/// "1:23 / 45:00", or "-43:37 / 45:00" after a click. Renders once per
/// displayed second, not per position report.
export function PlaybackTimeLabel({
  clock,
  previewSec = null,
}: {
  clock: PlaybackClock;
  previewSec?: number | null;
}) {
  const playheadSeconds = usePlaybackClock(clock, wholeSeconds);
  const durationSec = usePlaybackClock(clock, duration);
  const [remaining, setRemaining] = useState(false);
  const seconds = previewSec != null ? Math.floor(previewSec) : playheadSeconds;
  const shown = remaining && durationSec > 0 ? Math.max(0, durationSec - seconds) : seconds;
  return (
    <button
      type="button"
      onClick={() => setRemaining((r) => !r)}
      aria-label={remaining ? "Show elapsed time" : "Show time remaining"}
      className="rounded px-1 tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span>
        {remaining && durationSec > 0 ? "-" : ""}
        {formatTime(shown)}
      </span>
      <span className="text-muted-foreground"> / </span>
      <span className="text-white/65">{formatTime(durationSec)}</span>
    </button>
  );
}
