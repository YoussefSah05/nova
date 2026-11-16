//! AirPlay UI components: the top-bar AirPlay button (it opens the system
//! AirPlay list) and the "Playing on AirPlay" placeholder shown while
//! engaged. The handoff logic lives in `useAirPlay`.

import { useEffect } from "react";

import { cn } from "@/lib/utils";
import { Airplay } from "lucide-react";

import { RemotePlaybackScreen } from "./RemotePlayback";
import type { AirPlayStatus } from "./useAirPlay";

/// Top-bar AirPlay button: opens the system list of AirPlay devices.
/// How long an AirPlay error stays next to the button.
export const AIRPLAY_ERROR_MS = 8_000;

export function AirPlayButton({
  engaged,
  onOpen,
  error,
  onClearError,
}: {
  engaged: boolean;
  onOpen: (button: HTMLElement) => void;
  error?: string | null;
  onClearError?: () => void;
}) {
  const label = engaged ? "Playing on AirPlay" : "AirPlay";
  useEffect(() => {
    if (!error || !onClearError) return;
    const timer = window.setTimeout(onClearError, AIRPLAY_ERROR_MS);
    return () => window.clearTimeout(timer);
  }, [error, onClearError]);
  return (
    <div className="relative shrink-0">
      <button
        type="button"
        data-controls
        aria-label={label}
        title={label}
        aria-haspopup="dialog"
        onClick={(e) => onOpen(e.currentTarget)}
        className={cn(
          "flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          engaged ? "text-primary" : "text-white/85"
        )}
      >
        <Airplay className="h-5 w-5" strokeWidth={engaged ? 2.5 : 2} />
      </button>
      {error && (
        <p
          role="alert"
          className="nova-rise-enter absolute right-0 top-11 z-40 w-72 rounded-xl border border-white/10 bg-background/90 px-3 py-2 text-xs text-foreground shadow-2xl backdrop-blur-md"
        >
          {error}
        </p>
      )}
    </div>
  );
}

/// "Playing on AirPlay" screen shown over the (paused, blanked) mpv surface
/// while engaged. Transport drives the `airplay_*` commands and reads
/// position/duration from the polled status.
export function AirPlayOverlay({
  title,
  isLive,
  status,
  connecting = false,
  onStop,
  onTogglePause,
  onSeek,
}: {
  title: string;
  isLive: boolean;
  status: AirPlayStatus | null;
  /// Picked a device; the TV hasn't taken the title yet.
  connecting?: boolean;
  onStop: () => void;
  onTogglePause: () => void;
  onSeek: (positionSec: number) => void;
}) {
  return (
    <RemotePlaybackScreen
      icon={<Airplay className="h-16 w-16 text-white/80" />}
      label="Playing on AirPlay"
      title={title}
      isLive={isLive}
      positionSec={status?.positionSec ?? 0}
      durationSec={status?.durationSec ?? null}
      paused={status?.paused ?? false}
      note={connecting ? "Connecting to the TV…" : null}
      stopLabel={connecting ? "Cancel" : "Stop AirPlay"}
      onTogglePause={onTogglePause}
      onSeek={onSeek}
      onStop={onStop}
    />
  );
}
