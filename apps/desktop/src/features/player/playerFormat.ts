//! Text and route helpers for the player.

import type { ErrorData } from "hls.js";
import type { DubStatus } from "@/types/generated/DubStatus";

import type {
  LoadingPhase,
  NativeTrack,
  PlaybackRoute,
  PlaybackRouteOverride,
  ResolvedStream,
} from "./playerTypes";

export function loadingCap(phase: LoadingPhase): number {
  switch (phase) {
    case "resolving":
      return 42;
    case "connecting":
      return 58;
    case "manifest":
      return 72;
    case "buffering":
      return 94;
    case "ready":
      return 100;
  }
}

export function loadingTitle(phase: LoadingPhase, stream: ResolvedStream | null): string {
  if (!stream) return "Preparing stream";
  switch (phase) {
    case "resolving":
      return "Preparing stream";
    case "connecting":
      return "Opening local stream";
    case "manifest":
      return "Loading stream manifest";
    case "buffering":
      return "Buffering video";
    case "ready":
      return "Ready";
  }
}

export function nativeLoadingTitle(phase: LoadingPhase): string {
  switch (phase) {
    case "resolving":
    case "connecting":
    case "manifest":
      return "Opening player";
    case "buffering":
      return "Buffering stream";
    case "ready":
      return "Ready";
  }
}

export function playbackDetail(
  stream: ResolvedStream,
  bufferedAheadSec: number,
  isRebuffering: boolean
): string {
  if (isRebuffering) {
    return `${formatSeconds(bufferedAheadSec)} buffered ahead`;
  }
  const route = stream.route.replaceAll("_", " ");
  const codecParts = [stream.videoCodec, stream.audioCodec].filter(Boolean).join(" / ");
  if (stream.fallbackReason) return `Fallback ${route}: ${stream.fallbackReason}`;
  if (codecParts) return `${route} - ${codecParts}`;
  return route;
}

export function nextFallbackRoute(route: PlaybackRoute): PlaybackRouteOverride | null {
  switch (route) {
    case "hls_passthrough":
    case "file_passthrough":
      return "remux_hls";
    case "remux_hls":
      return "transcode_hls";
    case "transcode_hls":
      return null;
  }
}

export function formatSeconds(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0.0s";
  return `${seconds.toFixed(1)}s`;
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const mm = h > 0 ? String(m).padStart(2, "0") : String(m);
  const ss = String(sec).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function formatHlsError(data: ErrorData): string {
  const parts: string[] = [];
  if (data.type) parts.push(String(data.type));
  if (data.details) parts.push(String(data.details));
  // For network errors include the HTTP status if we have one - the most
  // common silent failure today is the proxy returning 5xx and us showing
  // a generic "Stream error".
  const status = (data as { response?: { code?: number } }).response?.code;
  if (typeof status === "number") parts.push(`HTTP ${status}`);
  const reason = (data as { reason?: string }).reason;
  if (typeof reason === "string" && reason) parts.push(reason);
  return parts.join(" - ");
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "object" && err !== null && "message" in err) {
    const m = (err as { message?: unknown }).message;
    if (typeof m === "string") return m;
  }
  return String(err);
}

/// The dub's progress, beside its track in the audio menu (`null`: nothing to add).
export function dubNote(status: DubStatus | null): string | null {
  if (!status) return "starting";
  switch (status.phase) {
    case "starting":
      return "loading voices";
    case "waiting":
      return "waiting for the transcript";
    case "dubbing":
      return status.dubbedAheadSec >= 1
        ? `${Math.floor(status.dubbedAheadSec)} s ready`
        : "dubbing";
    case "done":
      return null;
    case "failed":
      return "stopped";
  }
}

export function trackLabel(t: NativeTrack): string {
  // An added track (the AI dub) is named in full by its title.
  if (t.external && t.title) return t.title;
  const lang = t.lang ? t.lang.toUpperCase() : null;
  if (t.title && lang) return `${t.title} (${lang})`;
  if (t.title) return t.title;
  if (lang) return lang;
  return `Track ${t.id}`;
}

/// Centre of the hover card in px, kept inside a bar `width` wide. A bar
/// narrower than the card centres it.
export function cardCentre(pointerX: number, width: number, cardWidth: number): number {
  const half = cardWidth / 2;
  if (width <= cardWidth) return width / 2;
  return Math.min(Math.max(pointerX, half), width - half);
}
