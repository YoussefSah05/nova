//! AirPlay UI: the top-bar AirPlay button (it opens the system device list)
//! and the TV remote shown while AirPlay connects and plays. The hand-off
//! lives in `useAirPlay`.

import { useEffect } from "react";

import { cn } from "@/lib/utils";
import { Airplay } from "@/components/icons";

import { RemotePlaybackScreen, type RemoteCaptions, type RemoteNext } from "./RemotePlayback";
import type { RemoteStore } from "./remoteStore";
import type { AirPlayPhase } from "./useAirPlay";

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

/// The TV remote shown while AirPlay connects and plays. No volume: the
/// TV plays the stream itself and its own remote sets the volume (see
/// `useAirPlay`), which the screen says.
export function AirPlayOverlay({
  title,
  subtitle,
  posterUrl,
  isLive,
  phase,
  store,
  next,
  volumeNudge,
  onStop,
  onSetPaused,
  onSeek,
  captions,
}: {
  title: string;
  subtitle?: string | null;
  posterUrl?: string | null;
  isLive: boolean;
  /// "checking": confirming a TV was picked; "starting": the TV is loading.
  phase: AirPlayPhase;
  store: RemoteStore;
  next?: RemoteNext | null;
  /// Bumped by a volume key: the screen points at the TV's remote.
  volumeNudge?: number;
  onStop: () => void;
  onSetPaused: (paused: boolean) => void;
  onSeek: (positionSec: number, now?: boolean) => void;
  /// Captions on the TV, when its stream carries them (films and live
  /// channels).
  captions?: RemoteCaptions | null;
}) {
  const connecting = phase === "checking";
  return (
    <RemotePlaybackScreen
      icon={<Airplay />}
      deviceLabel="AirPlay"
      title={title}
      subtitle={subtitle}
      posterUrl={posterUrl}
      isLive={isLive}
      connecting={connecting}
      starting={phase === "starting"}
      store={store}
      controls={{ setPaused: onSetPaused, seekTo: onSeek }}
      next={next}
      volumeNote="Volume: use the TV's remote"
      volumeNudge={volumeNudge}
      stopLabel={connecting || phase === "starting" ? "Cancel" : "Stop AirPlay"}
      onStop={onStop}
      captions={captions}
    />
  );
}
