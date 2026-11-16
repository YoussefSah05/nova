//! The screen shown while a TV plays the title (AirPlay or Cast).
//!
//! It is the remote control for the TV: what plays and where, its state
//! (connecting, loading, buffering, paused, live), a draggable seek bar,
//! play/pause, ±10 s, next episode, the TV's volume where the route can set
//! it, and Stop. Artwork fills the background. The local player under it
//! stays paused.
//!
//! Responsiveness:
//! - It reads the TV's state from a `RemoteStore`, so the TV's reports
//!   re-render this screen only, and every press shows at once (the store
//!   holds it until the TV reports it).
//! - The backdrop is blurred once; the control bar is a plain translucent
//!   surface over it, not a live `backdrop-filter`, which WebKit would
//!   recompute on every time update under it.
//! - Quick ±10 s presses reach the TV as one seek (see `createSeekSender`);
//!   a released drag seeks at once.
//! - Volume drags send at most every 150 ms, and the final value on release.

import { useRef, useState, type ReactNode } from "react";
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
import { useRemoteState, type RemoteStore } from "./remoteStore";

/// Where the TV is in getting the title on screen.
export type RemoteState = "connecting" | "loading" | "buffering" | "playing" | "paused";

export interface RemoteControls {
  setPaused: (paused: boolean) => void;
  /// `now`: send at once (a released drag) instead of after quick skips.
  seekTo: (positionSec: number, now?: boolean) => void;
  /// Only for routes that can set the TV's volume.
  setVolume?: (level: number) => void;
  toggleMute?: () => void;
}

export interface RemoteNext {
  /// "S02E05 — The Return".
  label: string;
  onPlay: () => void;
}

/// How often a volume drag reaches the TV.
export const VOLUME_SEND_MS = 150;
const SKIP_SEC = 10;

const STATE_TEXT: Record<RemoteState, string> = {
  connecting: "Connecting",
  loading: "Loading on the TV",
  buffering: "Buffering",
  playing: "Playing",
  paused: "Paused",
};

const roundButton = cn(
  "flex items-center justify-center rounded-full text-white/85 transition-[background-color,color,transform] duration-200 ease-[var(--ease-enter)]",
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
  connecting,
  store,
  controls,
  next,
  stopLabel,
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
  /// A device was picked and hasn't taken the title yet.
  connecting: boolean;
  store: RemoteStore;
  controls: RemoteControls;
  next?: RemoteNext | null;
  stopLabel: string;
  onStop: () => void;
}) {
  const reduce = useReducedMotion();
  const tv = useRemoteState(store);

  const state: RemoteState = connecting
    ? "connecting"
    : !tv || tv.loading
      ? "loading"
      : tv.buffering
        ? "buffering"
        : tv.paused
          ? "paused"
          : "playing";
  const starting = state === "connecting" || state === "loading";
  const waiting = starting || state === "buffering";
  const paused = tv?.paused ?? false;
  const durationSec = tv?.durationSec ?? null;
  const seekable = !isLive && !starting && durationSec !== null && durationSec > 0;

  // While dragging the bar follows the pointer; the TV seeks on release.
  const [dragSec, setDragSec] = useState<number | null>(null);
  const positionSec = dragSec ?? tv?.positionSec ?? 0;
  const pct = seekable ? Math.min(100, (positionSec / (durationSec as number)) * 100) : 0;
  const seek = (sec: number, now = false) =>
    controls.seekTo(Math.max(0, durationSec ? Math.min(durationSec - 1, sec) : sec), now);

  // Volume drags: shown at once, sent at most every VOLUME_SEND_MS.
  const [dragVolume, setDragVolume] = useState<number | null>(null);
  const lastSent = useRef(0);
  const canVolume = tv?.volume != null && controls.setVolume !== undefined;
  const volume = dragVolume ?? (tv?.muted ? 0 : (tv?.volume ?? 0));
  const VolumeIcon = tv?.muted || volume === 0 ? VolumeX : volume < 0.5 ? Volume1 : Volume2;

  const poster = posterUrl ? artworkSrc(posterUrl) : null;

  return (
    // `data-controls`: clicks here drive the TV, never the paused local
    // player under this screen (its surface gestures skip controls).
    <div
      data-controls
      role="region"
      aria-label={`Playing on ${deviceLabel}`}
      className="absolute inset-0 z-30 overflow-hidden bg-background text-white"
    >
      {/* Artwork backdrop: the poster, blurred once on its own layer. */}
      {poster && (
        <img
          src={poster}
          alt=""
          aria-hidden
          className="pointer-events-none absolute inset-0 h-full w-full scale-110 transform-gpu object-cover opacity-45 blur-3xl"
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
            <div className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.06] py-1.5 pl-2 pr-3 text-xs">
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
              {isLive && !starting && (
                <span className="ml-1 rounded bg-primary px-1.5 py-0.5 text-[12px] font-medium leading-none text-primary-foreground">
                  LIVE
                </span>
              )}
            </p>
          </motion.div>
        </div>

        <motion.div
          variants={fadeUp}
          className="rounded-2xl border border-white/10 bg-[rgba(12,12,16,0.78)] px-5 pb-4 pt-5 shadow-[var(--shadow-elev-2)] [contain:layout_paint]"
        >
          {seekable && (
            <div className="flex items-center gap-3 text-xs tabular-nums text-white/70">
              <span className="w-14 text-right">{formatTime(positionSec)}</span>
              <Slider
                value={[pct]}
                max={100}
                step={0.05}
                onValueChange={(v) => setDragSec((v[0] / 100) * (durationSec as number))}
                onValueCommit={(v) => {
                  setDragSec(null);
                  seek((v[0] / 100) * (durationSec as number), true);
                }}
                aria-label="Seek on the TV"
                className="flex-1 py-2"
              />
              <span className="w-14">
                -{formatTime(Math.max(0, (durationSec as number) - positionSec))}
              </span>
            </div>
          )}

          <div className={cn("flex items-center gap-2", seekable && "mt-3")}>
            <div className="flex flex-1 items-center gap-2">
              {!isLive && (
                <button
                  type="button"
                  onClick={() => seek(positionSec - SKIP_SEC)}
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
                onClick={() => controls.setPaused(!paused)}
                disabled={starting}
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
                  onClick={() => seek(positionSec + SKIP_SEC)}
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
                  disabled={starting}
                  title={`Next: ${next.label}`}
                  className={cn(roundButton, "ml-2 h-11 max-w-[260px] gap-2 px-4 text-sm")}
                >
                  <SkipForward className="h-4 w-4 shrink-0" strokeWidth={1.5} />
                  <span className="truncate">Next · {next.label}</span>
                </button>
              )}
            </div>

            {canVolume && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={controls.toggleMute}
                  disabled={starting || !controls.toggleMute}
                  aria-label={tv?.muted ? "Unmute the TV" : "Mute the TV"}
                  title={tv?.muted ? "Unmute" : "Mute"}
                  className={cn(roundButton, "h-10 w-10")}
                >
                  <VolumeIcon className="h-5 w-5" strokeWidth={1.5} />
                </button>
                <Slider
                  value={[volume * 100]}
                  max={100}
                  step={1}
                  disabled={starting}
                  onValueChange={(v) => {
                    const level = v[0] / 100;
                    setDragVolume(level);
                    const now = Date.now();
                    if (now - lastSent.current >= VOLUME_SEND_MS) {
                      lastSent.current = now;
                      controls.setVolume?.(level);
                    }
                  }}
                  onValueCommit={(v) => {
                    setDragVolume(null);
                    lastSent.current = Date.now();
                    controls.setVolume?.(v[0] / 100);
                  }}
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
                "ml-2 h-10 gap-2 bg-white/10 px-4 text-sm font-medium text-white hover:bg-white/20"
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
