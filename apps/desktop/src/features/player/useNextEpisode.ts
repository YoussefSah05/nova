//! The episode after the one playing, asked from the backend once per item.

import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

import type { SeriesEpisode } from "@/types";

import type { PlayMediaKind } from "./playerTypes";

export function useNextEpisode(
  profileId: string,
  mediaKind: PlayMediaKind,
  mediaId: number
): SeriesEpisode | null {
  const [next, setNext] = useState<SeriesEpisode | null>(null);
  useEffect(() => {
    setNext(null);
    if (mediaKind !== "episode") return;
    let cancelled = false;
    invoke<SeriesEpisode | null>("get_next_episode", { profileId, episodeId: mediaId })
      .then((episode) => !cancelled && setNext(episode ?? null))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [profileId, mediaKind, mediaId]);
  return next;
}
