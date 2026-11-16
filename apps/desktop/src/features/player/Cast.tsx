//! Google Cast UI: the top-bar Cast button with its device list, and the
//! "Playing on …" screen while a TV plays. The hand-off is `useCast`'s.

import { useEffect, useRef, useState } from "react";
import { Cast, Loader2, Tv } from "lucide-react";

import { cn } from "@/lib/utils";
import { RemotePlaybackScreen, type RemoteNext, type RemoteState } from "./RemotePlayback";
import type { CastController } from "./useCast";

/// How long the list searches before suggesting what to check.
export const CAST_HINT_DELAY_MS = 8_000;
/// How long a casting error stays next to the button.
export const CAST_ERROR_MS = 8_000;

export function CastButton({ cast }: { cast: CastController }) {
  const [open, setOpen] = useState(false);
  const [hint, setHint] = useState(false);
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const { devices, phase, deviceName, error } = cast;

  // Nothing found for a while: say what to check.
  useEffect(() => {
    if (!open || devices.length > 0) {
      setHint(false);
      return;
    }
    const timer = window.setTimeout(() => setHint(true), CAST_HINT_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [open, devices.length]);

  // Escape and clicks outside close the list.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      buttonRef.current?.focus();
    };
    const onPointer = (e: PointerEvent) => {
      if (!wrapperRef.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onPointer, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onPointer, true);
    };
  }, [open]);

  // A casting error shows next to the button for a while (the list
  // closes when a device is picked, so it can't be the only place).
  const { clearError } = cast;
  useEffect(() => {
    if (!error) return;
    const timer = window.setTimeout(clearError, CAST_ERROR_MS);
    return () => window.clearTimeout(timer);
  }, [error, clearError]);

  const toggle = () => {
    if (!open) cast.startDiscovery();
    setOpen(!open);
  };

  const label =
    phase === "connected"
      ? `Casting to ${deviceName ?? "a device"}`
      : phase === "connecting"
        ? "Connecting to a Cast device"
        : "Cast to a device";

  return (
    <div ref={wrapperRef} className="relative shrink-0" data-controls>
      <button
        ref={buttonRef}
        type="button"
        aria-label={label}
        title={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={toggle}
        className={cn(
          "flex h-9 w-9 items-center justify-center rounded-full transition-colors hover:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          phase === "connected" ? "text-primary" : "text-white/85",
          phase === "connecting" && "animate-pulse"
        )}
      >
        <Cast className="h-5 w-5" strokeWidth={phase === "connected" ? 2.5 : 2} />
      </button>

      {error && !open && (
        <p
          role="alert"
          className="nova-rise-enter absolute right-0 top-11 z-40 w-64 rounded-xl border border-white/10 bg-background/90 px-3 py-2 text-xs text-foreground shadow-2xl backdrop-blur-md"
        >
          {error}
        </p>
      )}

      {open && (
        <div
          role="dialog"
          aria-label="Play on a device"
          data-player-panel
          className="nova-rise-enter absolute right-0 top-11 z-40 w-72 rounded-xl border border-white/10 bg-background/90 p-2 text-sm text-foreground shadow-2xl backdrop-blur-md"
        >
          {phase === "connected" ? (
            <div className="p-2">
              <p className="text-xs uppercase tracking-wide text-muted-foreground">Playing on</p>
              <p className="mt-1 truncate font-medium">{deviceName}</p>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  cast.stop();
                }}
                className="mt-3 w-full rounded-lg bg-white/10 px-3 py-2 font-medium transition-colors hover:bg-white/20"
              >
                Stop casting
              </button>
            </div>
          ) : (
            <>
              <p className="px-2 pb-1 pt-1 text-xs uppercase tracking-wide text-muted-foreground">
                Play on
              </p>
              {devices.length > 0 ? (
                <ul role="list">
                  {devices.map((device) => (
                    <li key={device.id}>
                      <button
                        type="button"
                        disabled={phase === "connecting"}
                        onClick={() => {
                          setOpen(false);
                          void cast.connect(device.id);
                        }}
                        className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left transition-colors hover:bg-white/10 focus-visible:bg-white/10 focus-visible:outline-none disabled:opacity-50"
                      >
                        <Tv className="h-4 w-4 shrink-0 text-muted-foreground" />
                        <span className="min-w-0">
                          <span className="block truncate">{device.name}</span>
                          {device.model && device.model !== device.name && (
                            <span className="block truncate text-xs text-muted-foreground">
                              {device.model}
                            </span>
                          )}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="px-2 py-2">
                  <p role="status" className="flex items-center gap-2 text-muted-foreground">
                    <Loader2 className="h-4 w-4 animate-spin" /> Looking for devices…
                  </p>
                  {hint && (
                    <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                      No Cast devices found. Check that the TV is on and on the same Wi-Fi, and that
                      Nova may use the local network (System Settings › Privacy &amp; Security ›
                      Local Network).
                    </p>
                  )}
                </div>
              )}
            </>
          )}
          {error && phase !== "connected" && (
            <p role="alert" className="mx-2 mb-1 mt-2 text-xs text-destructive">
              {error}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/// The TV remote shown while a Cast device loads and plays the title.
export function CastScreen({
  cast,
  title,
  subtitle,
  posterUrl,
  isLive,
  next,
}: {
  cast: CastController;
  title: string;
  subtitle?: string | null;
  posterUrl?: string | null;
  isLive: boolean;
  next?: RemoteNext | null;
}) {
  const { status, deviceName } = cast;
  const state: RemoteState =
    cast.phase === "connecting"
      ? "connecting"
      : status?.state === "loading" || status?.state === "idle"
        ? "loading"
        : status?.state === "buffering"
          ? "buffering"
          : status?.state === "paused"
            ? "paused"
            : "playing";
  return (
    <RemotePlaybackScreen
      icon={<Cast />}
      deviceLabel={deviceName ?? "a Cast device"}
      title={title}
      subtitle={subtitle}
      posterUrl={posterUrl}
      isLive={isLive}
      state={state}
      positionSec={status?.positionSec ?? 0}
      durationSec={status?.durationSec ?? null}
      volume={
        status
          ? {
              level: status.volume,
              muted: status.muted,
              onChange: cast.setVolume,
              onToggleMute: cast.toggleMute,
            }
          : null
      }
      next={next}
      stopLabel={cast.phase === "connecting" ? "Cancel" : "Stop casting"}
      onTogglePause={cast.togglePause}
      onSeek={cast.seekTo}
      onStop={cast.stop}
    />
  );
}
