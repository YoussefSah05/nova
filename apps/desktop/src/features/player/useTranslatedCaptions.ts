//! Translated captions from the backend translation stage (an AI job on top of
//! the caption session). The stage picks the lines around the playhead and
//! sends every translated line it keeps; this hook only shows them.

import { useCallback, useEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import type { AiJobAccepted } from "@/types/generated/AiJobAccepted";
import type { AiJobEvent } from "@/types/generated/AiJobEvent";
import type { AiService } from "@/types/generated/AiService";
import type { CaptionCue } from "@/types/generated/CaptionCue";
import type { SourceCaptionsState } from "./useSourceCaptions";

/// While translating, the stage gets the playhead this often (the caption
/// session's own push is slower), so a seek is followed as quickly as before.
const PLAYHEAD_PUSH_MS = 300;
const SERVICES: AiService[] = ["translate"];

interface TranslationState {
  key: string;
  cues: CaptionCue[];
  note: string | null;
  failed: boolean;
}

function errorMessage(error: unknown): string {
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    return error.message;
  }
  return "Translation unavailable — source captions remain available";
}

export function useTranslatedCaptions(
  profileId: string,
  source: SourceCaptionsState,
  active: boolean,
  targetLang: string,
  getPlayhead: () => number
) {
  const [retryCount, setRetryCount] = useState(0);
  const [state, setState] = useState<TranslationState>({
    key: "",
    cues: [],
    note: null,
    failed: false,
  });
  const playheadRef = useRef(getPlayhead);
  playheadRef.current = getPlayhead;
  const sessionId = source.sessionId;
  const transcriptId = source.transcriptId;
  const key = `${profileId}:${sessionId}:${transcriptId}:${targetLang}:${active}:${retryCount}`;
  const retry = useCallback(() => setRetryCount((n) => n + 1), []);

  useEffect(() => {
    if (!active || !sessionId || !transcriptId) return;
    let cancelled = false;
    let jobId: string | null = null;
    setState({ key, cues: [], note: "Preparing translation…", failed: false });

    const output = new Channel<AiJobEvent>();
    output.onmessage = (event) => {
      if (cancelled) return;
      if (event.kind === "translated") {
        setState({ key, cues: event.cues, note: null, failed: false });
      } else {
        setState((s) => ({
          key,
          cues: s.key === key ? s.cues : [],
          note: event.note,
          failed: true,
        }));
      }
    };
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const submit = () => {
      invoke<AiJobAccepted>("ai_job_submit", {
        profileId,
        sessionId,
        services: SERVICES,
        targetLang,
        output,
      })
        .then((accepted) => {
          if (cancelled) {
            void invoke("ai_job_cancel", { jobId: accepted.jobId }).catch(() => undefined);
          } else {
            jobId = accepted.jobId;
          }
        })
        .catch((error: unknown) => {
          if (cancelled) return;
          // The caption session is being replaced or adopted: try again
          // shortly, as the player always has.
          if (
            typeof error === "object" &&
            error !== null &&
            "kind" in error &&
            error.kind === "Conflict"
          ) {
            retryTimer = setTimeout(submit, PLAYHEAD_PUSH_MS);
            return;
          }
          setState({ key, cues: [], note: errorMessage(error), failed: true });
        });
    };
    submit();

    const interval = window.setInterval(() => {
      void invoke("set_caption_playhead", { sec: playheadRef.current() }).catch(() => undefined);
    }, PLAYHEAD_PUSH_MS);

    return () => {
      cancelled = true;
      clearTimeout(retryTimer);
      window.clearInterval(interval);
      if (jobId) void invoke("ai_job_cancel", { jobId }).catch(() => undefined);
    };
  }, [active, profileId, sessionId, transcriptId, targetLang, key]);

  // Clear old target/media text on the render that changes the key, before
  // effects have run, so stale translations can never flash over new media.
  const current = state.key === key;
  return {
    cues: current ? state.cues : [],
    note: active && current ? state.note : null,
    failed: current && state.failed,
    retry,
  };
}
