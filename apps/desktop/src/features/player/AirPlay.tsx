//! AirPlay UI components: the top-bar AirPlay button (it opens the system
//! AirPlay list) and the "Playing on AirPlay" placeholder shown while
//! engaged. The handoff logic lives in `useAirPlay`.

import { useCallback } from "react";

import { cn } from "@/lib/utils";
import { invoke } from "@tauri-apps/api/core";
import { Airplay } from "lucide-react";

import { RemotePlaybackScreen } from "./RemotePlayback";
import type { AirPlayStatus } from "./useAirPlay";

/// Top-bar AirPlay button: opens the system list of AirPlay devices.
export function AirPlayButton({
  engaged,
  onOpen,
}: {
  engaged: boolean;
  onOpen: (button: HTMLElement) => void;
}) {
  const label = engaged ? "Playing on AirPlay" : "AirPlay";
  return (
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
  );
}

/// "Playing on AirPlay" screen shown over the (paused, blanked) mpv surface
/// while engaged. Transport drives the `airplay_*` commands and reads
/// position/duration from the polled status.
export function AirPlayOverlay({
  title,
  isLive,
  status,
  onStop,
}: {
  title: string;
  isLive: boolean;
  status: AirPlayStatus | null;
  onStop: () => void;
}) {
  const seekTo = useCallback((sec: number) => {
    void invoke("airplay_seek_absolute", { positionSec: Math.max(0, sec) }).catch(() => undefined);
  }, []);

  return (
    <RemotePlaybackScreen
      icon={<Airplay className="h-16 w-16 text-white/80" />}
      label="Playing on AirPlay"
      title={title}
      isLive={isLive}
      positionSec={status?.positionSec ?? 0}
      durationSec={status?.durationSec ?? null}
      paused={status?.paused ?? false}
      stopLabel="Stop AirPlay"
      onTogglePause={() => void invoke("airplay_toggle_pause").catch(() => undefined)}
      onSeek={seekTo}
      onStop={onStop}
    />
  );
}
