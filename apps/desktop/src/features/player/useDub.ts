import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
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

/// The AI dub of the playing title: the languages offered (none when the dub
/// environment is not installed, or for live channels), the session's status,
/// and starting it. Starting adds the dub to the player's audio tracks and
/// switches to it; the original plays wherever the dub is not made yet.
export function useDub(enabled: boolean, target: DubTarget, durationSec: () => number | null) {
  const [languages, setLanguages] = useState<DubLanguage[]>([]);
  const [status, setStatus] = useState<DubStatus | null>(null);
  const { token, profileId, mediaKind, mediaId, audioTrackIndex, trackLang } = target;

  useEffect(() => {
    if (!enabled) {
      setLanguages([]);
      return;
    }
    let live = true;
    invoke<DubLanguage[]>("dub_languages", { trackLang })
      .then((list) => {
        if (live) setLanguages(list);
      })
      .catch(() => {
        if (live) setLanguages([]);
      });
    return () => {
      live = false;
    };
  }, [enabled, trackLang]);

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

  return { languages, status, start };
}
