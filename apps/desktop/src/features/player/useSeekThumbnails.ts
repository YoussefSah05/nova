//! Asks the backend for seek-bar thumbnails of the item that is playing and
//! collects the tiles as they arrive. Starts once the runtime is known, stops
//! when the player closes or the media changes. Live channels get none.

import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";

import type { SeekThumbnailEvent } from "@/types/generated/SeekThumbnailEvent";

import { usePlaybackClock, type PlaybackClock } from "./playbackClock";
import { invokeSession } from "./sessionCommands";
import { NO_TILES, addTile, type ThumbnailTiles } from "./seekThumbnails";
import type { PlayMediaKind } from "./playerTypes";

/// Matches the backend's minimum; shorter items get no thumbnails.
export const MIN_THUMBNAIL_DURATION_SEC = 60;

export function useSeekThumbnails({
  profileId,
  mediaKind,
  mediaId,
  clock,
  enabled,
}: {
  profileId: string;
  mediaKind: PlayMediaKind;
  mediaId: number;
  clock: PlaybackClock;
  enabled: boolean;
}): ThumbnailTiles {
  const [tiles, setTiles] = useState<ThumbnailTiles>(NO_TILES);
  const hasDuration = usePlaybackClock(clock, (t) => t.durationSec >= MIN_THUMBNAIL_DURATION_SEC);
  // Latched per item: a rebuffer (the player leaving "ready" for a moment)
  // must not stop the set, drop its tiles and start it again.
  const mediaKey = `${profileId}:${mediaKind}:${mediaId}`;
  const [startedFor, setStartedFor] = useState<string | null>(null);
  if (enabled && hasDuration && mediaKind !== "live" && startedFor !== mediaKey) {
    setStartedFor(mediaKey);
  }
  const active = startedFor === mediaKey;

  useEffect(() => {
    setTiles(NO_TILES);
    if (!active) return;
    let cancelled = false;
    const sessionId = crypto.randomUUID();
    const unlisten = listen<SeekThumbnailEvent>("player:thumbnail", (event) => {
      const p = event.payload;
      if (cancelled || p.sessionId !== sessionId) return;
      setTiles((current) => addTile(current, p.count, p.index, p.dataUrl));
    });
    void unlisten.then(() => {
      if (cancelled) return;
      // The runtime is read once: a later estimate must not restart the set.
      invokeSession("thumbnail", "start_seek_thumbnails", {
        sessionId,
        profileId,
        mediaKind,
        mediaId,
        durationSec: clock.get().durationSec,
      }).catch(() => undefined);
    });
    return () => {
      cancelled = true;
      void unlisten.then((stop) => stop());
      invokeSession("thumbnail", "stop_seek_thumbnails").catch(() => undefined);
    };
  }, [active, clock, mediaId, mediaKind, profileId]);

  return tiles;
}
