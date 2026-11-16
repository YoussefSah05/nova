//! AirPlay UI components: the control-bar button slot the native route picker
//! overlays, and the "Playing on AirPlay" placeholder shown while engaged.
//! The handoff logic lives in `useAirPlay`.

import { useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Airplay } from "lucide-react";

import { RemotePlaybackScreen } from "./RemotePlayback";
import type { AirPlayStatus } from "./useAirPlay";

/// Control-bar slot the native `AVRoutePickerView` overlays. We render a faint
/// AirPlay glyph as a visual anchor; the native picker sits on top and handles
/// the actual click + system route sheet.
export function AirPlayButton({ slotRef }: { slotRef: React.RefObject<HTMLDivElement | null> }) {
  return (
    <div
      ref={slotRef}
      data-controls
      aria-label="AirPlay"
      title="AirPlay"
      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-white/85"
    >
      <Airplay className="h-5 w-5" />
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
