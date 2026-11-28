//! The screen shown while a TV plays the title (AirPlay or Cast).
//!
//! It is the remote control for the TV: what plays and where, how far the
//! hand-off has got (connect, then start on the TV), its state (starting,
//! buffering, going to a new position, paused, live), a draggable seek bar,
//! play/pause, ±10 s, next episode, the TV's volume where the route can set
//! it (or where to set it when it can't), and Stop. Artwork fills the
//! background. The local player under it stays paused.
//!
//! Responsiveness:
//! - It reads the TV's state from a `RemoteStore`, so the TV's reports
//!   re-render this screen only, and every press shows at once (the store
//!   holds it until the TV reports it).
//! - A seek shows where it's going until the TV plays from there: a far one
//!   on a film waits a few seconds for the provider.
//! - The backdrop is blurred once; the control bar is a plain translucent
//!   surface over it, not a live `backdrop-filter`, which WebKit would
//!   recompute on every time update under it.
//! - Quick ±10 s presses reach the TV as one seek (see `createSeekSender`);
//!   a released drag seeks at once.
//! - Volume drags send at most every 150 ms, and the final value on release.

import { useEffect, useRef, useState, type ReactNode } from "react";
import * as SliderPrimitive from "@radix-ui/react-slider";
import {
  Check,
  Film,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  SkipForward,
  Subtitles,
  Tv,
  Volume1,
  Volume2,
  VolumeX,
  X,
} from "@/components/icons";

import {
  DropdownMenu,
  DropdownMenuCheckItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { CaptionTextColor } from "@/types";
import { Slider } from "@/components/ui/slider";
import { artworkSrc } from "@/lib/artwork";
import { motion, AnimatePresence, fadeUp, staggerContainer, useReducedMotion } from "@/lib/motion";
import { cn } from "@/lib/utils";

import { formatTime } from "./playerFormat";
import { useRemoteState, type RemoteStore } from "./remoteStore";

/// Where the TV is in getting the title on screen.
export type RemoteState = "connecting" | "loading" | "seeking" | "buffering" | "playing" | "paused";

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
/// How long the "volume is on the TV's remote" note stays highlighted.
export const NOTE_FLASH_MS = 1_600;

const STATE_TEXT: Record<Exclude<RemoteState, "connecting" | "seeking">, string> = {
  loading: "Starting on the TV…",
  buffering: "Buffering…",
  playing: "Playing",
  paused: "Paused",
};

const roundButton = cn(
  "flex items-center justify-center rounded-full text-white/85 transition-[background-color,color,transform,opacity] duration-200 ease-[var(--ease-enter)]",
  "hover:bg-white/10 hover:text-white active:scale-95",
  "outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-[#0c0c10]",
  "disabled:pointer-events-none disabled:opacity-40"
);

/// The TV's caption tracks and which one shows (`null`: none), and the
/// look the TV can take: text colour, and a box or bare text.
export type RemoteCaptions = {
  tracks: { id: string; name: string }[];
  selected: string | null;
  onSelect: (id: string | null) => void;
  look?: {
    textColor: CaptionTextColor;
    boxed: boolean;
    onChange: (patch: { textColor?: CaptionTextColor; boxed?: boolean }) => void;
  };
};

const TV_TEXT_COLORS: [CaptionTextColor, string][] = [
  ["white", "White"],
  ["yellow", "Yellow"],
  ["cyan", "Cyan"],
];

function captionsLabel(captions: RemoteCaptions): string {
  return captions.tracks.find((t) => t.id === captions.selected)?.name ?? "Off";
}

export function RemotePlaybackScreen({
  icon,
  deviceLabel,
  title,
  subtitle,
  posterUrl,
  isLive,
  connecting,
  starting = false,
  store,
  controls,
  next,
  volumeNote,
  volumeNudge = 0,
  stopLabel,
  onStop,
  captions,
}: {
  /// The route's icon (AirPlay, Cast).
  icon: ReactNode;
  /// "Living Room TV", "AirPlay".
  deviceLabel: string;
  title: string;
  subtitle?: string | null;
  /// A poster for a title, a logo for a live channel.
  posterUrl?: string | null;
  isLive: boolean;
  /// A device was picked and hasn't taken the title yet.
  connecting: boolean;
  /// The device took it and is starting the title.
  starting?: boolean;
  store: RemoteStore;
  controls: RemoteControls;
  next?: RemoteNext | null;
  /// Where the volume is set when this route can't set it.
  volumeNote?: string;
  /// Bumped when a volume key was pressed on such a route: the note lights up.
  volumeNudge?: number;
  stopLabel: string;
  onStop: () => void;
  /// Captions on the TV, where the route carries them.
  captions?: RemoteCaptions | null;
}) {
  const reduce = useReducedMotion();
  const tv = useRemoteState(store);

  const state: RemoteState = connecting
    ? "connecting"
    : starting || !tv || tv.loading
      ? "loading"
      : tv.seekingSec !== null && !isLive
        ? "seeking"
        : tv.buffering
          ? "buffering"
          : tv.paused
            ? "paused"
            : "playing";
  const handingOff = state === "connecting" || state === "loading";
  const waiting = handingOff || state === "seeking" || state === "buffering";
  const paused = tv?.paused ?? false;
  const durationSec = tv?.durationSec ?? null;
  const seekable = !isLive && !handingOff && durationSec !== null && durationSec > 0;

  // While dragging the bar follows the pointer; the TV seeks on release.
  const [dragSec, setDragSec] = useState<number | null>(null);
  const positionSec = dragSec ?? tv?.positionSec ?? 0;
  const seek = (sec: number, now = false) =>
    controls.seekTo(Math.max(0, durationSec ? Math.min(durationSec - 1, sec) : sec), now);

  // Volume drags: shown at once, sent at most every VOLUME_SEND_MS.
  const [dragVolume, setDragVolume] = useState<number | null>(null);
  const lastSent = useRef(0);
  const canVolume = tv?.volume != null && controls.setVolume !== undefined;
  const volume = dragVolume ?? (tv?.muted ? 0 : (tv?.volume ?? 0));
  const VolumeIcon = tv?.muted || volume === 0 ? VolumeX : volume < 0.5 ? Volume1 : Volume2;

  // A volume key on a route without volume lights up where to set it.
  const [noteLit, setNoteLit] = useState(false);
  useEffect(() => {
    if (!volumeNudge) return;
    setNoteLit(true);
    const timer = window.setTimeout(() => setNoteLit(false), NOTE_FLASH_MS);
    return () => window.clearTimeout(timer);
  }, [volumeNudge]);

  // Keyboard users land on the control that matters now: the way out while
  // the hand-off runs, play/pause once the TV has the title.
  const regionRef = useRef<HTMLDivElement>(null);
  const playRef = useRef<HTMLButtonElement>(null);
  const stopRef = useRef<HTMLButtonElement>(null);
  const placedFocus = useRef<Element | null>(null);
  useEffect(() => {
    const target = handingOff ? stopRef.current : playRef.current;
    const focused = document.activeElement;
    // Move focus in, on from where this screen put it, or off a control
    // that just got disabled; never away from where the user moved it.
    if (
      target &&
      (!regionRef.current?.contains(focused) ||
        focused === placedFocus.current ||
        (focused as HTMLButtonElement | null)?.disabled)
    ) {
      target.focus({ preventScroll: true });
      placedFocus.current = target;
    }
  }, [handingOff]);

  const poster = posterUrl ? artworkSrc(posterUrl) : null;
  const status =
    state === "connecting"
      ? `Connecting to ${deviceLabel}…`
      : state === "seeking"
        ? `Going to ${formatTime(tv?.seekingSec ?? positionSec)}…`
        : STATE_TEXT[state];

  return (
    // `data-controls`: clicks here drive the TV, never the paused local
    // player under this screen (its surface gestures skip controls).
    <div
      ref={regionRef}
      data-controls
      role="region"
      aria-label={`Playing on ${deviceLabel}`}
      className="absolute inset-0 z-30 overflow-hidden bg-background text-white"
    >
      {/* Artwork backdrop: the poster, blurred once on its own layer. */}
      {poster && !isLive && (
        <img
          src={poster}
          alt=""
          aria-hidden
          className="pointer-events-none absolute inset-0 h-full w-full scale-110 transform-gpu object-cover opacity-45 blur-3xl"
        />
      )}
      <div
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-0",
          poster && !isLive
            ? "bg-gradient-to-t from-background via-background/70 to-background/40"
            : "bg-[radial-gradient(ellipse_at_30%_20%,rgba(224,163,62,0.14),transparent_60%)]"
        )}
      />

      <motion.div
        variants={staggerContainer}
        initial={reduce ? false : "hidden"}
        animate="show"
        className="relative flex h-full flex-col justify-end gap-8 px-8 pb-8 pt-20 sm:px-12"
      >
        <div className="flex min-h-0 flex-1 items-end gap-8">
          <motion.div variants={fadeUp} className="hidden shrink-0 md:block">
            <Artwork poster={poster} isLive={isLive} title={title} />
          </motion.div>
          <motion.div variants={fadeUp} className="min-w-0 max-w-2xl pb-1">
            <div className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.06] py-1.5 pl-2 pr-3 text-xs">
              <span className="flex h-5 w-5 items-center justify-center text-primary [&_svg]:h-4 [&_svg]:w-4">
                {icon}
              </span>
              <span className="text-white/60">{handingOff ? "Sending to" : "Playing on"}</span>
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
              <span
                aria-hidden
                className={cn(
                  "h-2 w-2 rounded-full transition-colors duration-200",
                  waiting
                    ? "bg-primary motion-safe:animate-pulse"
                    : paused
                      ? "bg-white/50"
                      : "bg-primary"
                )}
              />
              <span className={cn(state === "seeking" && "tabular-nums text-white")}>{status}</span>
              {isLive && !handingOff && (
                <span className="ml-1 rounded bg-primary px-1.5 py-0.5 text-[12px] font-medium leading-none text-primary-foreground">
                  LIVE
                </span>
              )}
            </p>
            <AnimatePresence initial={false}>
              {handingOff && (
                <motion.div
                  key="steps"
                  initial={reduce ? false : { opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={reduce ? undefined : { opacity: 0, transition: { duration: 0.15 } }}
                >
                  <HandOffSteps current={state === "connecting" ? 0 : 1} device={deviceLabel} />
                </motion.div>
              )}
            </AnimatePresence>
          </motion.div>
        </div>

        <motion.div
          variants={fadeUp}
          className="rounded-2xl border border-white/10 bg-[rgba(12,12,16,0.78)] px-5 pb-4 pt-5 shadow-[var(--shadow-elev-2)] [contain:layout_paint]"
        >
          {!isLive && (
            <SeekBar
              positionSec={positionSec}
              durationSec={durationSec}
              enabled={seekable}
              pending={state === "seeking"}
              dragging={dragSec !== null}
              onDrag={setDragSec}
              onCommit={(sec) => {
                setDragSec(null);
                seek(sec, true);
              }}
            />
          )}

          <div className={cn("flex items-center gap-2", !isLive && "mt-3")}>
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
                ref={playRef}
                type="button"
                onClick={() => controls.setPaused(!paused)}
                disabled={handingOff}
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
                  disabled={handingOff}
                  title={`Next: ${next.label}`}
                  className={cn(roundButton, "ml-2 h-11 max-w-[260px] gap-2 px-4 text-sm")}
                >
                  <SkipForward className="h-4 w-4 shrink-0" strokeWidth={1.5} />
                  <span className="truncate">Next · {next.label}</span>
                </button>
              )}
            </div>

            {canVolume ? (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={controls.toggleMute}
                  disabled={handingOff || !controls.toggleMute}
                  aria-label={tv?.muted ? "Unmute the TV" : "Mute the TV"}
                  title={tv?.muted ? "Unmute (M)" : "Mute (M)"}
                  className={cn(roundButton, "h-10 w-10")}
                >
                  <VolumeIcon className="h-5 w-5" strokeWidth={1.5} />
                </button>
                <Slider
                  value={[volume * 100]}
                  max={100}
                  step={1}
                  disabled={handingOff}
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
            ) : (
              volumeNote && (
                <p
                  data-lit={noteLit || undefined}
                  className={cn(
                    "hidden items-center gap-2 rounded-full px-3 py-1.5 text-xs transition-colors duration-200 ease-[var(--ease-enter)] lg:flex",
                    noteLit ? "bg-primary/15 text-white" : "text-white/50"
                  )}
                >
                  <Volume2
                    aria-hidden
                    className={cn("h-4 w-4", noteLit && "text-primary")}
                    strokeWidth={1.5}
                  />
                  {volumeNote}
                </p>
              )
            )}

            {captions && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    disabled={handingOff}
                    aria-label={`Captions on the TV: ${captionsLabel(captions)}`}
                    title="Captions on the TV"
                    className={cn(
                      roundButton,
                      "ml-2 h-10 w-10",
                      captions.selected !== null &&
                        "bg-primary/15 text-primary hover:bg-primary/25 hover:text-primary"
                    )}
                  >
                    <Subtitles className="h-5 w-5" strokeWidth={1.5} />
                  </button>
                </DropdownMenuTrigger>
                {/* Portalled, so it carries the marker that keeps its clicks
                    off the local player underneath. */}
                <DropdownMenuContent
                  data-controls
                  align="end"
                  side="top"
                  className="max-h-[70vh] w-48 overflow-auto"
                >
                  <DropdownMenuLabel>Captions on the TV</DropdownMenuLabel>
                  <DropdownMenuCheckItem
                    checked={captions.selected === null}
                    onSelect={() => captions.onSelect(null)}
                  >
                    Off
                  </DropdownMenuCheckItem>
                  {captions.tracks.map((track) => (
                    <DropdownMenuCheckItem
                      key={track.id}
                      checked={captions.selected === track.id}
                      onSelect={() => captions.onSelect(track.id)}
                    >
                      {track.name}
                    </DropdownMenuCheckItem>
                  ))}
                  {captions.look && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuLabel>Text</DropdownMenuLabel>
                      {TV_TEXT_COLORS.map(([color, label]) => (
                        <DropdownMenuCheckItem
                          key={color}
                          checked={captions.look?.textColor === color}
                          // The menu stays open to try another look.
                          onSelect={(e) => {
                            e.preventDefault();
                            captions.look?.onChange({ textColor: color });
                          }}
                        >
                          {label}
                        </DropdownMenuCheckItem>
                      ))}
                      <DropdownMenuSeparator />
                      <DropdownMenuLabel>Background</DropdownMenuLabel>
                      <DropdownMenuCheckItem
                        checked={captions.look.boxed}
                        onSelect={(e) => {
                          e.preventDefault();
                          captions.look?.onChange({ boxed: true });
                        }}
                      >
                        Box
                      </DropdownMenuCheckItem>
                      <DropdownMenuCheckItem
                        checked={!captions.look.boxed}
                        onSelect={(e) => {
                          e.preventDefault();
                          captions.look?.onChange({ boxed: false });
                        }}
                      >
                        No box
                      </DropdownMenuCheckItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}

            <button
              ref={stopRef}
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

/// The poster, a channel's logo on a tile, or a designed tile without art.
function Artwork({
  poster,
  isLive,
  title,
}: {
  poster: string | null;
  isLive: boolean;
  title: string;
}) {
  const [failed, setFailed] = useState(false);
  const shown = poster && !failed ? poster : null;
  if (isLive) {
    return (
      <div className="flex aspect-square w-[min(220px,30vh)] items-center justify-center rounded-2xl bg-white/[0.06] p-6 shadow-2xl ring-1 ring-white/10">
        {shown ? (
          <img
            src={shown}
            alt=""
            onError={() => setFailed(true)}
            className="max-h-full max-w-full object-contain"
          />
        ) : (
          <Tv aria-hidden className="h-12 w-12 text-muted-foreground" strokeWidth={1.5} />
        )}
      </div>
    );
  }
  return shown ? (
    <img
      src={shown}
      alt=""
      onError={() => setFailed(true)}
      className="aspect-[2/3] max-h-[min(360px,50vh)] w-auto rounded-xl object-cover shadow-2xl ring-1 ring-white/10"
    />
  ) : (
    <div
      aria-hidden
      className="flex aspect-[2/3] h-[min(360px,50vh)] flex-col justify-between rounded-xl bg-gradient-to-br from-white/[0.08] to-white/[0.02] p-5 shadow-2xl ring-1 ring-white/10"
    >
      <Film className="h-6 w-6 text-primary" strokeWidth={1.5} />
      <span className="font-display line-clamp-4 text-[22px] font-medium leading-tight text-white/80">
        {title}
      </span>
    </div>
  );
}

/// Connect, then start on the TV: where the hand-off has got.
function HandOffSteps({ current, device }: { current: 0 | 1; device: string }) {
  const steps = [`Connect to ${device}`, "Start on the TV"];
  return (
    <ol aria-label="Hand-off" className="mt-4 flex items-center gap-3 text-xs">
      {steps.map((label, i) => {
        const done = i < current;
        const active = i === current;
        return (
          <li
            key={label}
            aria-current={active ? "step" : undefined}
            className="flex items-center gap-2"
          >
            {i > 0 && (
              <span
                aria-hidden
                className={cn(
                  "h-px w-6 transition-colors duration-200",
                  done || active ? "bg-primary/60" : "bg-white/15"
                )}
              />
            )}
            <span
              aria-hidden
              className={cn(
                "flex h-5 w-5 items-center justify-center rounded-full text-[12px] font-medium transition-colors duration-200",
                done
                  ? "bg-primary text-primary-foreground"
                  : active
                    ? "bg-primary/20 text-primary ring-1 ring-primary/60"
                    : "bg-white/10 text-white/50"
              )}
            >
              {done ? <Check className="h-3 w-3" strokeWidth={2} /> : i + 1}
            </span>
            <span
              className={cn(
                "max-w-[200px] truncate",
                active ? "text-white" : done ? "text-white/60" : "text-muted-foreground"
              )}
            >
              {label}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/// The seek bar: drag to scrub (a time bubble follows), release to seek.
/// While a seek is on its way the fill pulses at the target.
function SeekBar({
  positionSec,
  durationSec,
  enabled,
  pending,
  dragging,
  onDrag,
  onCommit,
}: {
  positionSec: number;
  durationSec: number | null;
  enabled: boolean;
  pending: boolean;
  dragging: boolean;
  onDrag: (sec: number) => void;
  onCommit: (sec: number) => void;
}) {
  const total = durationSec && durationSec > 0 ? durationSec : 0;
  const pct = total ? Math.min(100, Math.max(0, (positionSec / total) * 100)) : 0;
  const toSec = (v: number) => (v / 100) * total;
  return (
    <div className="flex items-center gap-3 text-xs tabular-nums text-white/70">
      <span
        className={cn(
          "w-14 text-right transition-colors duration-200",
          (pending || dragging) && "text-primary"
        )}
      >
        {total ? formatTime(positionSec) : "--:--"}
      </span>
      <div className="relative flex-1">
        {dragging && total > 0 && (
          <span
            aria-hidden
            className="pointer-events-none absolute -top-8 -translate-x-1/2 rounded-md bg-white px-2 py-1 text-xs font-medium text-[#0a0a0c] shadow-[var(--shadow-elev-2)]"
            style={{ left: `${pct}%` }}
          >
            {formatTime(positionSec)}
          </span>
        )}
        <SliderPrimitive.Root
          value={[pct]}
          max={100}
          step={0.05}
          disabled={!enabled}
          onValueChange={(v) => onDrag(toSec(v[0]))}
          onValueCommit={(v) => onCommit(toSec(v[0]))}
          aria-label="Seek on the TV"
          className="group/seek relative flex w-full touch-none select-none items-center py-2"
        >
          <SliderPrimitive.Track className="relative h-1 w-full grow overflow-hidden rounded-full bg-white/20 transition-[height] duration-200 ease-[var(--ease-enter)] group-hover/seek:h-1.5 group-data-[disabled]/seek:h-1">
            <SliderPrimitive.Range
              className={cn(
                "absolute h-full bg-primary",
                pending && "motion-safe:animate-pulse",
                !total && "opacity-0"
              )}
            />
          </SliderPrimitive.Track>
          <SliderPrimitive.Thumb
            aria-label="Seek on the TV"
            aria-valuetext={
              total ? `${formatTime(positionSec)} of ${formatTime(total)}` : "Not ready"
            }
            className={cn(
              "block h-3.5 w-3.5 rounded-full bg-primary shadow-[var(--shadow-elev-1)] transition-transform duration-200 ease-[var(--ease-enter)]",
              "outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-[#0c0c10]",
              "group-hover/seek:scale-110 data-[disabled]:scale-0",
              dragging && "scale-125"
            )}
          />
        </SliderPrimitive.Root>
      </div>
      <span className="w-14">
        {total ? `-${formatTime(Math.max(0, total - positionSec))}` : "--:--"}
      </span>
    </div>
  );
}
