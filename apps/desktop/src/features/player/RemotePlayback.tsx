//! The screen shown while another device plays (AirPlay or Cast): what is
//! playing where, play/pause, ±10 s and progress, and a way back.

import type { ReactNode } from "react";
import { Pause, Play, SkipBack, SkipForward } from "lucide-react";

import { cn } from "@/lib/utils";

function fmt(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const s = Math.floor(seconds % 60);
  const m = Math.floor((seconds / 60) % 60);
  const h = Math.floor(seconds / 3600);
  const mm = h > 0 ? String(m).padStart(2, "0") : String(m);
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function RemotePlaybackScreen({
  icon,
  label,
  title,
  isLive,
  positionSec,
  durationSec,
  paused,
  note,
  stopLabel,
  onTogglePause,
  onSeek,
  onStop,
}: {
  icon: ReactNode;
  /// "Playing on AirPlay", "Playing on Living Room TV".
  label: string;
  title: string;
  isLive: boolean;
  positionSec: number;
  durationSec: number | null;
  paused: boolean;
  /// A state line under the title ("Loading…", "Buffering…").
  note?: string | null;
  stopLabel: string;
  onTogglePause: () => void;
  onSeek: (positionSec: number) => void;
  onStop: () => void;
}) {
  const duration = durationSec ?? null;
  const pct = duration && duration > 0 ? Math.min(100, (positionSec / duration) * 100) : 0;

  return (
    // `data-controls`: clicks here drive the device, never the paused local
    // player under this screen (its surface gestures skip controls).
    <div
      data-controls
      className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-6 bg-black text-white"
    >
      {icon}
      <div className="text-center">
        <p className="text-sm uppercase tracking-wide text-white/50">{label}</p>
        <p className="mt-1 max-w-md truncate px-6 text-lg font-medium">{title}</p>
        {note && (
          <p role="status" className="mt-1 text-sm text-white/60">
            {note}
          </p>
        )}
      </div>

      <div className="flex items-center gap-6">
        {!isLive && (
          <button
            onClick={() => onSeek(positionSec - 10)}
            aria-label="Back 10 seconds"
            className="flex h-11 w-11 items-center justify-center rounded-full text-white/85 transition-all hover:bg-white/15 hover:text-white active:scale-95"
          >
            <SkipBack className="h-6 w-6" />
          </button>
        )}
        <button
          onClick={onTogglePause}
          aria-label={paused ? "Play" : "Pause"}
          className="flex h-16 w-16 items-center justify-center rounded-full bg-white/15 text-white backdrop-blur-md transition-all hover:scale-105 hover:bg-white/25 active:scale-95"
        >
          {paused ? <Play className="ml-1 h-8 w-8 fill-current" /> : <Pause className="h-8 w-8" />}
        </button>
        {!isLive && (
          <button
            onClick={() => onSeek(positionSec + 10)}
            aria-label="Forward 10 seconds"
            className="flex h-11 w-11 items-center justify-center rounded-full text-white/85 transition-all hover:bg-white/15 hover:text-white active:scale-95"
          >
            <SkipForward className="h-6 w-6" />
          </button>
        )}
      </div>

      {!isLive && duration !== null && duration > 0 && (
        <div className="flex w-full max-w-lg items-center gap-3 px-8 text-xs tabular-nums text-white/70">
          <span>{fmt(positionSec)}</span>
          <div className="relative h-1 flex-1 overflow-hidden rounded-full bg-white/20">
            <div
              className={cn("absolute inset-y-0 left-0 rounded-full bg-white")}
              style={{ width: `${pct}%` }}
            />
          </div>
          <span>{fmt(duration)}</span>
        </div>
      )}

      <button
        onClick={onStop}
        className="mt-2 rounded-full bg-white/10 px-5 py-2 text-sm font-medium transition-colors hover:bg-white/20"
      >
        {stopLabel}
      </button>
    </div>
  );
}
