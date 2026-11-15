//! The parts of the control bar that follow playback time. Each one subscribes
//! to the playback clock itself, so a position report re-renders only these
//! and not the whole player.

import { useState } from "react";

import { cn } from "@/lib/utils";
import { Slider } from "@/components/ui/slider";

import { usePlaybackClock, type PlaybackClock, type PlaybackTime } from "./playbackClock";
import { formatTime } from "./playerFormat";

const progressPct = (t: PlaybackTime) =>
  t.durationSec ? Math.min(100, (t.positionSec / t.durationSec) * 100) : 0;
const bufferedPct = (t: PlaybackTime) =>
  t.durationSec ? Math.min(100, (t.bufferedEndSec / t.durationSec) * 100) : 0;
const duration = (t: PlaybackTime) => t.durationSec;
const wholeSeconds = (t: PlaybackTime) => Math.floor(t.positionSec);

/// VOD seek bar: buffered range, the slider and a hover time tooltip.
export function SeekBar({
  clock,
  onSeek,
  previewSec = null,
}: {
  clock: PlaybackClock;
  onSeek: (sec: number) => void;
  /// A keyboard or wheel seek target to show in place of the playhead.
  previewSec?: number | null;
}) {
  const playhead = usePlaybackClock(clock, progressPct);
  const buffered = usePlaybackClock(clock, bufferedPct);
  const durationSec = usePlaybackClock(clock, duration);
  const [hoverPct, setHoverPct] = useState<number | null>(null);
  const previewTime = hoverPct != null && durationSec > 0 ? hoverPct * durationSec : null;
  const progress =
    previewSec != null && durationSec > 0
      ? Math.min(100, (previewSec / durationSec) * 100)
      : playhead;

  return (
    <div
      data-seekbar
      className="group relative py-1.5"
      onPointerMove={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        setHoverPct(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)));
      }}
      onPointerLeave={() => setHoverPct(null)}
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
      {previewTime != null && (
        <div
          className="pointer-events-none absolute -top-6 -translate-x-1/2 rounded bg-black/85 px-1.5 py-0.5 text-[11px] tabular-nums text-white shadow-md"
          style={{ left: `${(hoverPct ?? 0) * 100}%` }}
        >
          {formatTime(previewTime)}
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
      <button
        onClick={onJumpToLive}
        disabled={atLiveEdge}
        className={cn(
          "flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium uppercase tracking-wide transition-colors",
          atLiveEdge ? "bg-red-500/15 text-red-400" : "bg-white/10 text-white/85 hover:bg-white/20"
        )}
      >
        <span
          className={cn("h-1.5 w-1.5 rounded-full", atLiveEdge ? "bg-red-500" : "bg-white/50")}
        />
        {atLiveEdge ? "Live" : "Go live"}
      </button>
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
      <span className="text-white/40"> / </span>
      <span className="text-white/65">{formatTime(durationSec)}</span>
    </button>
  );
}
