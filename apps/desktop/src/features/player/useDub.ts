import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useQuery } from "@tanstack/react-query";
import { useDubSetup } from "@/features/dub/useDubSetup";
import { useModelQueue } from "@/features/model-downloads/useModelQueue";
import type { DubLanguage } from "@/types/generated/DubLanguage";
import type { DubStatus } from "@/types/generated/DubStatus";

/// What the dub needs to know about the title playing on the native player.
export interface DubTarget {
  token: string | null;
  profileId: string;
  mediaKind: string;
  mediaId: number;
  /// The title's own audio track the dub is made from (0-based among audio tracks).
  audioTrackIndex: number;
  trackLang: string | null;
}

/// The AI dub of the playing title: whether it is set up (for the audio menu's
/// "Set up AI dub" entry), the languages offered (none until it is, and never for
/// live channels), the session's status, warm-up and starting it. Starting adds
/// the dub to the player's audio tracks and switches to it; the original plays
/// wherever the dub is not made yet.
export function useDub(enabled: boolean, target: DubTarget, durationSec: () => number | null) {
  const [status, setStatus] = useState<DubStatus | null>(null);
  const { token, profileId, mediaKind, mediaId, audioTrackIndex, trackLang } = target;
  const { status: setup } = useDubSetup(enabled);
  const queue = useModelQueue();
  /// A dub part downloading or waiting in the models queue.
  const downloading = enabled
    ? queue.summary.active.find((item) => item.id.startsWith("dub:"))
    : undefined;
  const ready = enabled && setup?.state === "ready";

  const languagesQuery = useQuery({
    queryKey: ["dub", "languages", trackLang],
    queryFn: async () => {
      const list = await invoke<DubLanguage[] | null>("dub_languages", { trackLang });
      return Array.isArray(list) ? list : [];
    },
    enabled: ready,
  });
  const languages = ready ? (languagesQuery.data ?? []) : [];

  useEffect(() => {
    const unlisten = listen<DubStatus>("dub:progress", (event) => setStatus(event.payload));
    return () => {
      void unlisten.then((stop) => stop());
    };
  }, []);

  const start = useCallback(
    async (lang: string): Promise<string> => {
      const duration = durationSec();
      if (!token || !duration) throw new Error("The dub needs a film or episode that is playing");
      setStatus(null);
      return invoke<string>("start_dub", {
        token,
        profileId,
        mediaKind,
        mediaId,
        audioTrackIndex,
        trackLang,
        lang,
        durationSec: duration,
      });
    },
    [token, profileId, mediaKind, mediaId, audioTrackIndex, trackLang, durationSec]
  );

  // Warm-up on intent: the audio menu opening loads the dub worker, at most
  // once a minute (the backend keeps one warm worker and pushes its idle stop).
  const lastWarm = useRef<{ lang: string; at: number } | null>(null);
  const prewarm = useCallback(
    (lang: string) => {
      if (!ready) return;
      const now = Date.now();
      const last = lastWarm.current;
      if (last && last.lang === lang && now - last.at < 60_000) return;
      lastWarm.current = { lang, at: now };
      void invoke("prewarm_dub", { lang }).catch(() => undefined);
    },
    [ready]
  );

  return {
    enabled,
    setup: enabled ? (setup ?? null) : null,
    downloading,
    languages,
    status,
    start,
    prewarm,
  };
}
