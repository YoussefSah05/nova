//! The episode after the one playing, asked from the backend once per item.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

import type { SeriesEpisode } from "@/types";

import type { PlayMediaKind } from "./playerTypes";

export function useNextEpisode(
  profileId: string,
  mediaKind: PlayMediaKind,
  mediaId: number
): SeriesEpisode | null {
  const key = JSON.stringify([profileId, mediaKind, mediaId]);
  const [result, setResult] = useState<{ key: string; episode: SeriesEpisode | null } | null>(null);
  useEffect(() => {
    if (mediaKind !== "episode") return;
    let cancelled = false;
    invoke<SeriesEpisode | null>("get_next_episode", { profileId, episodeId: mediaId })
      .then((episode) => !cancelled && setResult({ key, episode: episode ?? null }))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [profileId, mediaKind, mediaId, key]);
  return result?.key === key ? result.episode : null;
}

/** The button and shortcut share one gate until the current item changes. */
export function useEpisodeAdvance(
  resetKey: string,
  onAdvance?: () => void
): (() => void) | undefined {
  const started = useRef(false);
  useLayoutEffect(() => {
    started.current = false;
  }, [resetKey]);
  const advance = useCallback(() => {
    if (started.current || !onAdvance) return;
    started.current = true;
    onAdvance();
  }, [onAdvance]);
  return onAdvance ? advance : undefined;
}
