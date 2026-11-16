//! The screen shown while a TV plays the title (AirPlay or Cast).
//!
//! It is the remote control for the TV: what plays and where, its state
//! (connecting, buffering, paused, live), a draggable seek bar, play/pause,
//! ±10 s, next episode, the TV's volume, and a way back to this screen.
//! Artwork fills the background. The local player under it stays paused.

import { useEffect, useState, type ReactNode } from "react";
import {
  Loader2,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  SkipForward,
  Volume1,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";

import { Slider } from "@/components/ui/slider";
import { artworkSrc } from "@/lib/artwork";
import { motion, fadeUp, staggerContainer, useReducedMotion } from "@/lib/motion";
import { cn } from "@/lib/utils";

import { formatTime } from "./playerFormat";

/// Where the TV is in getting the title on screen.
export type RemoteState = "connecting" | "loading" | "buffering" | "playing" | "paused";

export interface RemoteVolume {
  level: number;
  muted: boolean;
  onChange: (level: number) => void;
  onToggleMute: () => void;
}

export interface RemoteNext {
  /// "S2 · E5 — The Return".
  label: string;
  onPlay: () => void;
}

const STATE_TEXT: Record<RemoteState, string> = {
  connecting: "Connecting",
  loading: "Loading on the TV",
  buffering: "Buffering",
  playing: "Playing",
  paused: "Paused",
};

const roundButton = cn(
  "flex items-center justify-center rounded-full text-white/85 transition-[background-color,color,transform] duration-200",
  "hover:bg-white/10 hover:text-white active:scale-95",
  "outline-none focus-visible:ring-2 focus-visible:ring-ring",
  "disabled:pointer-events-none disabled:opacity-40"
);

export function RemotePlaybackScreen({
  icon,
  deviceLabel,
  title,
  subtitle,
  posterUrl,
  isLive,
  state,
  positionSec,
  durationSec,
  volume,
  next,
  stopLabel,
  onTogglePause,
  onSeek,
  onStop,
}: {
  /// The route's icon (AirPlay, Cast).
  icon: ReactNode;
  /// "Living Room TV", "AirPlay".
  deviceLabel: string;
  title: string;
  subtitle?: string | null;
  posterUrl?: string | null;
  isLive: boolean;
  state: RemoteState;
  positionSec: number;
  durationSec: number | null;
  /// The TV's volume, when the route can set it.
  volume?: RemoteVolume | null;
  next?: RemoteNext | null;
  stopLabel: string;
  onTogglePause: () => void;
  onSeek: (positionSec: number) => void;
  onStop: () => void;
}) {
  const reduce = useReducedMotion();
  const connecting = state === "connecting" || state === "loading";
  const waiting = connecting || state === "buffering";
  const paused = state === "paused";
  const seekable = !isLive && !connecting && durationSec !== null && durationSec > 0;

  // While dragging, the bar follows the pointer; the TV seeks on release.
  const [dragSec, setDragSec] = useState<number | null>(null);
  // After a seek the TV takes a moment to report the new position: hold
  // the target until it does, so the thumb doesn't jump back.
  const [pendingSec, setPendingSec] = useState<number | null>(null);
  useEffect(() => {
    if (pendingSec === null) return;
    if (Math.abs(positionSec - pendingSec) < 3) {
      setPendingSec(null);
      return;
    }
    const timer = window.setTimeout(() => setPendingSec(null), 4_000);
    return () => window.clearTimeout(timer);
  }, [positionSec, pendingSec]);

  const shownSec = dragSec ?? pendingSec ?? positionSec;
  const pct = seekable ? Math.min(100, (shownSec / (durationSec as number)) * 100) : 0;
  const seek = (sec: number) => {
    const target = Math.max(0, durationSec ? Math.min(durationSec - 1, sec) : sec);
    setPendingSec(target);
    onSeek(target);
  };

  const poster = posterUrl ? artworkSrc(posterUrl) : null;
  const VolumeIcon =
    !volume || volume.muted || volume.level === 0
      ? VolumeX
      : volume.level < 0.5
        ? Volume1
        : Volume2;

  return (
    // `data-controls`: clicks here drive the TV, never the paused local
    // player under this screen (its surface gestures skip controls).
    <div
      data-controls
      role="region"
      aria-label={`Playing on ${deviceLabel}`}
      className="absolute inset-0 z-30 overflow-hidden bg-background text-white"
    >
      {/* Artwork backdrop: the poster, blurred and darkened. */}
      {poster && (
        <img
          src={poster}
          alt=""
          aria-hidden
          className="pointer-events-none absolute inset-0 h-full w-full scale-110 object-cover opacity-45 blur-3xl"
        />
      )}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-gradient-to-t from-background via-background/70 to-background/40"
      />

      <motion.div
        variants={staggerContainer}
        initial={reduce ? false : "hidden"}
        animate="show"
        className="relative flex h-full flex-col justify-end gap-8 px-8 pb-8 pt-20 sm:px-12"
      >
        <div className="flex min-h-0 flex-1 items-end gap-8">
          {poster && (
            <motion.img
              variants={fadeUp}
              src={poster}
              alt=""
              className="hidden aspect-[2/3] max-h-[min(360px,50vh)] w-auto rounded-xl object-cover shadow-2xl ring-1 ring-white/10 md:block"
            />
          )}
          <motion.div variants={fadeUp} className="min-w-0 max-w-2xl pb-1">
            <div className="nova-glass inline-flex items-center gap-2 rounded-full py-1.5 pl-2 pr-3 text-xs">
              <span className="flex h-5 w-5 items-center justify-center text-primary [&_svg]:h-4 [&_svg]:w-4">
                {icon}
              </span>
              <span className="text-white/60">Playing on</span>
              <span className="max-w-[220px] truncate font-medium">{deviceLabel}</span>
            </div>
            <h2 className="font-display mt-4 line-clamp-2 text-[36px] font-medium leading-tight">
              {title}
            </h2>
            {subtitle && <p className="mt-2 truncate text-base text-white/70">{subtitle}</p>}
            <p
              role="status"
              aria-live="polite"
              className="mt-4 flex items-center gap-2 text-sm text-white/70"
            >
              {waiting ? (
                <Loader2 className="h-4 w-4 animate-spin text-primary" aria-hidden />
              ) : (
                <span
                  aria-hidden
                  className={cn(
                    "h-2 w-2 rounded-full transition-colors duration-200",
                    paused ? "bg-white/50" : "bg-primary"
                  )}
                />
              )}
              <span>
                {STATE_TEXT[state]}
                {state === "connecting" ? ` to ${deviceLabel}…` : waiting ? "…" : ""}
              </span>
              {isLive && !connecting && (
                <span className="ml-1 rounded bg-primary px-1.5 py-0.5 text-[12px] font-medium leading-none text-primary-foreground">
                  LIVE
                </span>
              )}
            </p>
          </motion.div>
        </div>

        <motion.div variants={fadeUp} className="nova-glass rounded-2xl px-5 pb-4 pt-5">
          {seekable && (
            <div className="flex items-center gap-3 text-xs tabular-nums text-white/70">
              <span className="w-14 text-right">{formatTime(shownSec)}</span>
              <Slider
                value={[pct]}
                max={100}
                step={0.05}
                onValueChange={(v) => setDragSec((v[0] / 100) * (durationSec as number))}
                onValueCommit={(v) => {
                  setDragSec(null);
                  seek((v[0] / 100) * (durationSec as number));
                }}
                aria-label="Seek on the TV"
                aria-valuetext={`${formatTime(shownSec)} of ${formatTime(durationSec as number)}`}
                className="flex-1 py-2"
              />
              <span className="w-14">
                -{formatTime(Math.max(0, (durationSec as number) - shownSec))}
              </span>
            </div>
          )}

          <div className={cn("flex items-center gap-2", seekable && "mt-3")}>
            {/* Transport */}
            <div className="flex flex-1 items-center gap-2">
              {!isLive && (
                <button
                  type="button"
                  onClick={() => seek(shownSec - 10)}
                  disabled={!seekable}
                  aria-label="Back 10 seconds"
                  title="Back 10 seconds (J)"
                  className={cn(roundButton, "h-11 w-11")}
                >
                  <RotateCcw className="h-5 w-5" strokeWidth={1.5} />
                </button>
              )}
              <button
                type="button"
                onClick={onTogglePause}
                disabled={connecting}
                aria-label={paused ? "Play" : "Pause"}
                title={paused ? "Play (Space)" : "Pause (Space)"}
                className={cn(
                  roundButton,
                  "h-14 w-14 bg-primary text-primary-foreground hover:bg-primary/90 hover:text-primary-foreground"
                )}
              >
                {paused ? (
                  <Play className="ml-0.5 h-6 w-6" strokeWidth={1.5} />
                ) : (
                  <Pause className="h-6 w-6" strokeWidth={1.5} />
                )}
              </button>
              {!isLive && (
                <button
                  type="button"
                  onClick={() => seek(shownSec + 10)}
                  disabled={!seekable}
                  aria-label="Forward 10 seconds"
                  title="Forward 10 seconds (L)"
                  className={cn(roundButton, "h-11 w-11")}
                >
                  <RotateCw className="h-5 w-5" strokeWidth={1.5} />
                </button>
              )}
              {next && (
                <button
                  type="button"
                  onClick={next.onPlay}
                  disabled={connecting}
                  title={`Next: ${next.label}`}
                  className={cn(
                    roundButton,
                    "ml-2 h-11 max-w-[260px] gap-2 rounded-full px-4 text-sm"
                  )}
                >
                  <SkipForward className="h-4 w-4 shrink-0" strokeWidth={1.5} />
                  <span className="truncate">Next · {next.label}</span>
                </button>
              )}
            </div>

            {/* TV volume */}
            {volume && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={volume.onToggleMute}
                  disabled={connecting}
                  aria-label={volume.muted ? "Unmute the TV" : "Mute the TV"}
                  title={volume.muted ? "Unmute" : "Mute"}
                  className={cn(roundButton, "h-10 w-10")}
                >
                  <VolumeIcon className="h-5 w-5" strokeWidth={1.5} />
                </button>
                <Slider
                  value={[(volume.muted ? 0 : volume.level) * 100]}
                  max={100}
                  step={1}
                  disabled={connecting}
                  onValueChange={(v) => volume.onChange(v[0] / 100)}
                  aria-label="TV volume"
                  className="w-28 py-2 data-[disabled]:opacity-40"
                />
              </div>
            )}

            <button
              type="button"
              onClick={onStop}
              className={cn(
                roundButton,
                "ml-2 h-10 gap-2 rounded-full bg-white/10 px-4 text-sm font-medium text-white hover:bg-white/20"
              )}
            >
              <X className="h-4 w-4" strokeWidth={1.5} />
              {stopLabel}
            </button>
          </div>
        </motion.div>
      </motion.div>
    </div>
  );
}
