//! Shapes shared by the player modal and its parts.

export type PlayMediaKind = "live" | "vod" | "episode";

export interface PlayMedia {
  kind: PlayMediaKind;
  /// `channels.id` / `vod_items.id` / `series_episodes.id`.
  id: number;
  /// Display title in the player overlay.
  title: string;
  subtitle?: string | null;
  posterUrl?: string | null;
  /// Live context for cinema mode (layer 1 = brand bundle, layer 2 = same type).
  liveChannelKey?: string;
  liveVariantKey?: string;
  channelGroup?: string | null;
  category?: string | null;
  region?: string | null;
  /// Start here (seconds) instead of the saved position: a dialogue moment.
  startSec?: number | null;
}

export interface ResolvedStream {
  /// URL the player should consume. For `kind === "hls"` it's a master.m3u8
  /// served by the local proxy; for `kind === "file"` it's a direct-MP4
  /// passthrough URL with byte-range support.
  url: string;
  kind: "hls" | "file";
  route: PlaybackRoute;
  /// Session token; passed to `stop_playback` on unmount so the proxy can
  /// release any ffmpeg remux subprocess.
  token: string;
  supportsSeek: boolean;
  durationSec: number | null;
  sourceLang: string | null;
  container: string | null;
  videoCodec: string | null;
  audioCodec: string | null;
  width: number | null;
  height: number | null;
  fallbackReason: string | null;
  captionState: CaptionState;
}

export type NativePlayerPhase = "opening" | "buffering" | "playing" | "paused" | "ended" | "error";

export interface NativeTrack {
  id: number;
  kind: "audio" | "video" | "sub" | string;
  title: string | null;
  lang: string | null;
  selected: boolean;
  /// Absent from engines older than these flags.
  default?: boolean;
  forced?: boolean;
  codec?: string | null;
  /// Added from another file or URL (the AI dub), not one of the title's own.
  external?: boolean;
}

export interface NativeChapter {
  timeSec: number;
  title: string | null;
}

export interface NativePlayerState {
  token: string | null;
  engine: "mpv";
  phase: NativePlayerPhase;
  positionSec: number;
  durationSec: number | null;
  volume: number;
  muted: boolean;
  seekable: boolean;
  speed: number;
  audioTrackId: number | null;
  subTrackId: number | null;
  videoTrackId: number | null;
  videoWidth?: number | null;
  videoHeight?: number | null;
  tracks: NativeTrack[];
  /// Absent from engines older than chapter support.
  chapters?: NativeChapter[];
  audioDelaySec?: number;
  subDelaySec?: number;
  error: string | null;
}

export type PlaybackRoute = "hls_passthrough" | "file_passthrough" | "remux_hls" | "transcode_hls";
export type PlaybackRouteOverride = "remux_hls" | "transcode_hls";

type CaptionAssetState = "unavailable" | "pending" | "ready";

interface CaptionState {
  source: CaptionAssetState;
  translation: CaptionAssetState;
}

export type LoadingPhase = "resolving" | "connecting" | "manifest" | "buffering" | "ready";

/// Same tracks in the same order with the same fields. The native player
/// resends its whole track list with every state report; keeping the previous
/// array when nothing changed stops dependents from recomputing each time.
/// Compares every `NativeTrack` field: a field added there must be added here.
export function sameTracks(a: NativeTrack[], b: NativeTrack[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return a.every((t, i) => {
    const o = b[i];
    return (
      t.id === o.id &&
      t.kind === o.kind &&
      t.title === o.title &&
      t.lang === o.lang &&
      t.selected === o.selected &&
      t.default === o.default &&
      t.forced === o.forced &&
      t.codec === o.codec &&
      t.external === o.external
    );
  });
}

/// Same chapters in the same order; see `sameTracks` for why.
export function sameChapters(a: NativeChapter[], b: NativeChapter[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return a.every((c, i) => c.timeSec === b[i].timeSec && c.title === b[i].title);
}

/// The chapter a time falls in (the last one starting at or before it).
export function chapterAt(chapters: NativeChapter[], sec: number): NativeChapter | null {
  let found: NativeChapter | null = null;
  for (const c of chapters) {
    if (c.timeSec <= sec) found = c;
    else break;
  }
  return found;
}
