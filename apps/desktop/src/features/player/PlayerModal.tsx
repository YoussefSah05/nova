import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { openNativePlayback, closeNativePlayback } from "./nativePlayback";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type Hls from "hls.js";
import type { ErrorData } from "hls.js";
import {
  Captions,
  Sparkles,
  Clapperboard,
  LayoutList,
  ListVideo,
  Maximize,
  Minimize,
  Pause,
  PictureInPicture,
  Play,
  Settings2,
  SkipBack,
  SkipForward,
  X,
} from "@/components/icons";

import { cn } from "@/lib/utils";
import type { CaptionTextColor, LiveChannelSummary } from "@/types";
import { useProfileSettings } from "@/features/settings/useProfileSettings";

import { CaptionOverlay, type CaptionMode, type Cue } from "./CaptionOverlay";
import { CaptionChoices } from "./CaptionChoices";
import { SyncControls } from "./SyncControls";
import { PlayerActions, SkipChapterButton, UpNextCard } from "./UpNextCard";
import { useEpisodeAdvance, useNextEpisode } from "./useNextEpisode";
import { useChannelZap, useLiveVariantSwitch } from "./liveChannelMedia";
import { CAPTION_MODE_LABEL, formatDelay, stepDelay, subtitleTrackLabel } from "./subtitleSync";
import { PlayerCompanion, type CompanionTab } from "./PlayerCompanion";
import { CaptionStyleControls } from "./CaptionStyleControls";
import { LiveVariantOptions } from "./LiveVariantOptions";
import { PlayerPanel, PanelOptions, type PanelRow } from "./PlayerPanel";
import { episodeLabel, episodeToMedia } from "./episodeMedia";
import { usePlaybackEnded, usePlaybackRecover } from "./usePlaybackEnded";
import { sourceCaptionNote, useSourceCaptions } from "./useSourceCaptions";
import { useTranslatedCaptions } from "./useTranslatedCaptions";
import { useCaptionStartup } from "./useCaptionStartup";
import { useAudioStartup } from "./useAudioStartup";
import { initialCaptionMode, type PlaybackLaunchOptions } from "./playbackLaunch";
import { useCaptionStyle } from "./useCaptionStyle";
import { tvCaptionTrack, useAirPlay } from "./useAirPlay";
import { AirPlayButton, AirPlayOverlay } from "./AirPlay";
import { CastButton, CastScreen } from "./Cast";
import { useCast } from "./useCast";
import { useChannelGuide } from "@/features/browse/guide";
import { GuideSummary } from "@/features/browse/GuideViews";
import { CinemaPanel } from "./CinemaPanel";
import { IconButton, VolumeControl } from "./PlayerChrome";
import { LoadingBanner, NativePlaybackBackdrop, PlaybackErrorView } from "./PlayerStatus";
import { LiveBar, PlaybackTimeLabel } from "./SeekBar";
import { createPlaybackClock, usePlaybackClock, type PlaybackClock } from "./playbackClock";
import { useControlsAutoHide } from "./useControlsAutoHide";
import { ACTIONS_LIFT_VAR, BOTTOM_INSET_VAR, useBottomInset } from "./useBottomInset";
import { useSeekPreview } from "./useSeekPreview";
import { ThumbnailSeekBar } from "./ThumbnailSeekBar";
import { ChannelSwitchError, PlayerNotice } from "./PlayerNotice";
import { usePlayerNotice } from "./usePlayerNotice";
import { useDub } from "./useDub";
import { requestSettings } from "@/lib/settingsRequests";
import type { DownloadItem } from "@/types/generated/DownloadItem";
import { PlayerDownloads } from "@/features/model-downloads/DownloadsIndicator";
import type { DubSetupStatus } from "@/types/generated/DubSetupStatus";
import { PlayerShortcutsSheet } from "./PlayerShortcutsSheet";
import "./player.css";
import { PlayerGuide } from "./PlayerGuide";
import { SHORTCUT_HINT } from "./playerShortcuts";
import {
  HOLD_SPEED,
  WHEEL_SEEK_SECONDS,
  WHEEL_VOLUME_STEP,
  createWheelAccumulator,
  useHoldToSpeed,
  type WheelZone,
} from "./playerGestures";
import { SKIP_SECONDS, usePlayerKeyboard } from "./usePlayerKeyboard";
import {
  dubNote,
  errorMessage,
  formatHlsError,
  loadingCap,
  loadingTitle,
  nativeLoadingTitle,
  nextFallbackRoute,
  playbackDetail,
  trackLabel,
} from "./playerFormat";
import {
  sameChapters,
  sameTracks,
  type LoadingPhase,
  type NativeChapter,
  type NativePlayerState,
  type NativeTrack,
  type PlayMedia,
  type PlaybackRouteOverride,
  type ResolvedStream,
} from "./playerTypes";

export type { PlayMedia, PlayMediaKind } from "./playerTypes";

interface PlayerModalProps {
  profileId: string;
  media: PlayMedia;
  launchOptions?: PlaybackLaunchOptions;
  onClose: () => void;
  /// Refresh progress views only after the player's final write has settled.
  onProgressSaved?: () => void;
  /// Active source — enables the cinema-mode live channel strip.
  sourceId?: number | null;
  /// Switch the player to other media (used by the cinema live channel strip).
  onPlayMedia?: (media: PlayMedia) => void;
}

interface ResumeInfo {
  positionSec: number;
  durationSec: number | null;
  completed: boolean;
}

const PROGRESS_INTERVAL_MS = 5_000;
const COMPLETED_THRESHOLD = 0.95;
const DOUBLE_TAP_WINDOW_MS = 280;
const BUFFER_TARGET_SECONDS = 8;
const USE_MPV_ENGINE = true;
const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2];

const CAPTION_MODE_NOTICE: Record<CaptionMode, string> = {
  off: "Captions off",
  source: "Captions: source language",
  translation: "Captions: translation",
  dual: "Captions: source + translation",
};

function speedLabel(rate: number): string {
  return Math.abs(rate - 1) < 0.01 ? "Normal speed" : `Speed ${rate}×`;
}

/// Index of the speed option closest to `rate`.
function nearestSpeedIndex(rate: number): number {
  let best = 0;
  SPEED_OPTIONS.forEach((option, i) => {
    if (Math.abs(option - rate) < Math.abs(SPEED_OPTIONS[best] - rate)) best = i;
  });
  return best;
}

// hls.js tuning notes:
//  * `lowLatencyMode: false` - IPTV providers rarely ship LL-HLS playlists
//    and enabling it on a non-LL stream slows startup.
//  * `backBufferLength: 15` - keep a short tail for quick re-seek without
//    pinning the entire session in memory.
//  * `*MaxRetry` is intentionally generous since IPTV CDNs flap.
//  * `abrEwmaDefaultEstimate` seeds the bitrate estimator at ~2.5 Mbps so
//    the very first segment isn't forced to the lowest rendition.
const HLS_CONFIG = {
  lowLatencyMode: false,
  enableWorker: true,
  startFragPrefetch: true,
  testBandwidth: false,
  backBufferLength: 15,
  maxBufferLength: 12,
  maxMaxBufferLength: 30,
  liveSyncDurationCount: 2,
  liveMaxLatencyDurationCount: 10,
  manifestLoadingTimeOut: 15_000,
  manifestLoadingMaxRetry: 4,
  levelLoadingTimeOut: 15_000,
  levelLoadingMaxRetry: 4,
  fragLoadingTimeOut: 25_000,
  fragLoadingMaxRetry: 6,
  abrEwmaDefaultEstimate: 2_500_000,
} as const;

type PiPVideoElement = HTMLVideoElement & {
  requestPictureInPicture?: () => Promise<unknown>;
  disablePictureInPicture?: boolean;
};

type PiPDocument = Document & {
  pictureInPictureEnabled?: boolean;
  pictureInPictureElement?: Element | null;
  exitPictureInPicture?: () => Promise<unknown>;
};

export function PlayerModal({
  profileId,
  media,
  launchOptions,
  onClose,
  onProgressSaved,
  sourceId,
  onPlayMedia,
}: PlayerModalProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRegionRef = useRef<HTMLDivElement | null>(null);
  const bottomBarRef = useRef<HTMLDivElement | null>(null);
  const actionsRef = useRef<HTMLDivElement | null>(null);
  /// The pointer is over the seek bar, whose preview card shares the bottom right.
  const [seekHover, setSeekHover] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const progressSavedRef = useRef(onProgressSaved);
  useEffect(() => {
    progressSavedRef.current = onProgressSaved;
  }, [onProgressSaved]);

  const isLive = media.kind === "live";
  const [videoResolution, setVideoResolution] = useState<string | null>(null);
  const guide = useChannelGuide(media.id, { profileId, enabled: isLive });

  // -- playback / stream state --------------------------------------------
  const [resolved, setResolved] = useState<ResolvedStream | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [channelError, setChannelError] = useState<{ key: string; message: string } | null>(null);

  const [playing, setPlaying] = useState(false);
  const [buffering, setBuffering] = useState(true);
  // Position, duration and buffered end change many times a second; they live
  // in the clock so only the components that show them re-render.
  const clockRef = useRef<PlaybackClock | null>(null);
  clockRef.current ??= createPlaybackClock();
  const clock = clockRef.current;
  const [bufferedAheadSec, setBufferedAheadSec] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [cinema, setCinema] = useState(false);
  const [pipActive, setPipActive] = useState(false);
  const [pipSupported, setPipSupported] = useState(false);
  const [loadingPhase, setLoadingPhase] = useState<LoadingPhase>("resolving");
  // Set while the playback coordinator recovers from a failure.
  const [recoveryNote, setRecoveryNote] = useState<string | null>(null);
  // Bumped to reopen the same item (a recovery retry).
  const [reopenNonce, setReopenNonce] = useState(0);
  // The next open was asked for by recovery (keep its note); any other open
  // is the user's and clears it.
  const recoveringRef = useRef(false);
  const [loadingProgress, setLoadingProgress] = useState(8);
  const [forceHlsJs, setForceHlsJs] = useState(false);
  const [nativeToken, setNativeToken] = useState<string | null>(null);
  // Mirrors `nativeToken` so the stale-event guard and the unmount-only close
  // always see the latest token, even during the async open window.
  const nativeTokenRef = useRef<string | null>(null);
  const nativeOpeningRef = useRef(false);
  const [nativeEmbedded, setNativeEmbedded] = useState(false);
  // False until the current load paints its first frame. Drives an opaque
  // cover so the previous file's frame can't show during a switch, while still
  // keeping the last frame visible during mid-stream rebuffering.
  const [hasPainted, setHasPainted] = useState(false);
  const mediaKey = `${profileId}:${media.kind}:${media.id}`;
  const [routeOverride, setRouteOverride] = useState<{
    mediaKey: string;
    route: PlaybackRouteOverride;
  } | null>(null);
  const activeRouteOverride = routeOverride?.mediaKey === mediaKey ? routeOverride.route : null;

  // -- transient overlay state (skip indicator, controls visibility) ------
  const [skipIndicator, setSkipIndicator] = useState<{ dir: -1 | 1; key: number } | null>(null);
  const lastTapRef = useRef<{ t: number; x: number } | null>(null);

  // -- caption state (Phase 5: inert; Phase 6/7 will populate the cue arrays) --
  const [captionMode, setCaptionMode] = useState<CaptionMode>(launchOptions?.captionMode ?? "off");
  const [translationTarget, setTranslationTarget] = useState<string>(
    launchOptions?.translationTarget ?? "en"
  );
  /// The open control panel and its sub-page; one at a time.
  const [panel, setPanel] = useState<{ id: "settings" | "audio"; page: string | null } | null>(
    null
  );
  const [helpOpen, setHelpOpen] = useState(false);
  const [companionTab, setCompanionTab] = useState<CompanionTab | null>(null);
  const companionTriggerRef = useRef<HTMLButtonElement>(null);
  const companionOpen = companionTab !== null;
  const closeCompanion = useCallback(() => {
    setCompanionTab(null);
    companionTriggerRef.current?.focus();
  }, []);
  const captionStyleState = useCaptionStyle(profileId);
  // The live guide belongs to the channel it was opened on: another channel
  // (switched from the guide or otherwise) closes it.
  const [guideFor, setGuideFor] = useState<string | null>(null);
  const guideOpen = guideFor === mediaKey;
  const guideAvailable = media.kind === "live" && sourceId != null && !!onPlayMedia;
  const toggleGuide = useCallback(
    () => setGuideFor((open) => (open === mediaKey ? null : mediaKey)),
    [mediaKey]
  );
  const closeGuide = useCallback(() => setGuideFor(null), []);
  // Also forget it, so coming back to that channel doesn't reopen it.
  useEffect(() => setGuideFor(null), [mediaKey]);
  // The guide and the companion take turns.
  useEffect(() => {
    if (guideOpen) setCompanionTab(null);
  }, [guideOpen]);
  useEffect(() => {
    if (companionOpen) setGuideFor(null);
  }, [companionOpen]);

  // -- track / speed state (driven by mpv:state) -------------------------
  const [tracks, setTracks] = useState<NativeTrack[]>([]);
  const [chapters, setChapters] = useState<NativeChapter[]>([]);
  const [audioTrackId, setAudioTrackId] = useState<number | null>(null);
  const [videoTrackId, setVideoTrackId] = useState<number | null>(null);
  const [speed, setSpeed] = useState(1);
  const [subTrackId, setSubTrackId] = useState<number | null>(null);
  /// A subtitle pick not yet confirmed by an `mpv:state` report.
  const pendingSubRef = useRef<{ id: number | null; until: number } | null>(null);
  /// Offsets in seconds, per item: they reset when the media changes.
  const [subDelay, setSubDelay] = useState(0);
  const [audioDelay, setAudioDelay] = useState(0);
  const audioTracks = tracks.filter((t) => t.kind === "audio");
  // The title's own audio tracks: not an added one (the AI dub).
  const fileAudioTracks = useMemo(
    () => tracks.filter((t) => t.kind === "audio" && !t.external),
    [tracks]
  );
  // The own track last selected: what captions and the dub are made from, also
  // while the dub plays.
  const [lastFileAudioId, setLastFileAudioId] = useState<number | null>(null);
  const audioIsFile = fileAudioTracks.some((t) => t.id === audioTrackId);
  useEffect(() => {
    if (audioIsFile) setLastFileAudioId(audioTrackId);
  }, [audioIsFile, audioTrackId]);
  const videoTracks = tracks.filter((t) => t.kind === "video");
  const playingRef = useRef(false);
  // Mirror the caption selection into a ref so the watch-progress interval
  // (which captures its closure once) always records the current mode.
  const captionModeRef = useRef<CaptionMode>("off");
  const translationTargetRef = useRef(translationTarget);
  translationTargetRef.current = translationTarget;

  useEffect(() => {
    playingRef.current = playing;
  }, [playing]);

  // -- Controls visibility (auto-hide while playing) ----------------------
  const menuOpen = panel !== null || helpOpen || companionOpen || guideOpen;
  const isPlayingNow = useCallback(
    () => (USE_MPV_ENGINE ? playing : !videoRef.current?.paused),
    [playing]
  );
  const { controlsVisible, revealControls } = useControlsAutoHide({
    playing,
    menuOpen,
    containerRef,
    isPlayingNow,
  });

  const profileSettings = useProfileSettings(profileId);
  const audioStartup = useAudioStartup({
    mediaKind: media.kind,
    mediaId: media.id,
    token: nativeToken,
    ready,
    tracks: audioTracks,
    selectedId: audioTrackId,
    requested: launchOptions?.audioTrack,
    profileLoaded: profileSettings.loaded,
    preferredLanguage: profileSettings.settings.preferredAudioLang ?? null,
  });

  const resumeSettled = useCaptionStartup(nativeToken, USE_MPV_ENGINE && ready, (position) => {
    clock.set({ positionSec: position });
  });

  // Source-language captions (Phase 6): a streaming session transcribes ~30s
  // windows at the playhead and emits cues, rendered through CaptionOverlay.
  // The selected audio track as a 0-based index among audio tracks (ffmpeg
  // `0:a:<index>`) + its language, so captions transcribe the track the viewer
  // is hearing and re-target when they switch it.
  const fileAudioId = audioIsFile ? audioTrackId : lastFileAudioId;
  const selectedAudioTrack = useMemo(() => {
    const idx = fileAudioTracks.findIndex((t) => t.id === fileAudioId);
    const i = idx >= 0 ? idx : 0;
    return { index: i, lang: fileAudioTracks[i]?.lang ?? null };
  }, [fileAudioTracks, fileAudioId]);

  // The source-caption session is active whenever captions are on (the hook
  // ignores live).
  // While a TV plays the title, captions follow the TV, not the paused
  // local player (set once `airplay` exists, below).
  const tvPositionRef = useRef<(() => number | null) | null>(null);
  // The AI dub: films and episodes on the native player, from the title's own track.
  const dub = useDub(
    USE_MPV_ENGINE && !isLive && !!nativeToken && audioStartup.settled && audioStartup.hasAudio,
    {
      token: nativeToken,
      profileId,
      mediaKind: media.kind,
      mediaId: media.id,
      audioTrackIndex: selectedAudioTrack.index,
      trackLang: selectedAudioTrack.lang,
    },
    useCallback(() => clock.get().durationSec, [clock])
  );
  // Opening the audio menu is the intent to change audio: warm the dub worker
  // for the language this viewer translates into (else the first offered).
  const audioMenuOpen = panel?.id === "audio";
  const dubHint =
    dub.languages.find((l) => l.code === translationTarget)?.code ?? dub.languages[0]?.code ?? null;
  const { prewarm: prewarmDub } = dub;
  // The backend skips it while a dub runs.
  useEffect(() => {
    if (audioMenuOpen && dubHint) prewarmDub(dubHint);
  }, [audioMenuOpen, dubHint, prewarmDub]);

  const sourceCaptions = useSourceCaptions(
    profileId,
    { kind: media.kind, id: media.id },
    captionMode !== "off" &&
      (USE_MPV_ENGINE ? resumeSettled && audioStartup.settled && audioStartup.hasAudio : ready),
    () => tvPositionRef.current?.() ?? clock.get().positionSec,
    () => clock.get().durationSec,
    selectedAudioTrack
  );
  const sourceCues: Cue[] = sourceCaptions.cues;
  const translatedCaptions = useTranslatedCaptions(
    profileId,
    sourceCaptions,
    !isLive && (captionMode === "translation" || captionMode === "dual"),
    translationTarget,
    () => clock.get().positionSec
  );

  useEffect(() => {
    captionModeRef.current = captionMode;
  }, [captionMode]);

  // -- per-profile settings + autoplay-next-episode -----------------------

  // Autoplay: the Rust playback coordinator decides the media ended, looks up
  // the next episode and reads the profile's autoplay setting; the player only
  // opens what it is handed, for its own session.
  const onPlayMediaRef = useRef(onPlayMedia);
  onPlayMediaRef.current = onPlayMedia;
  usePlaybackEnded(USE_MPV_ENGINE, nativeToken, (next) =>
    onPlayMediaRef.current?.(episodeToMedia(next, media.posterUrl, media.title))
  );
  usePlaybackRecover(USE_MPV_ENGINE, nativeToken, (attempt) => {
    recoveringRef.current = true;
    setError(null);
    setRecoveryNote(
      attempt.reason === "wake"
        ? "Reconnecting…"
        : attempt.otherSource
          ? "Trying another source…"
          : "Retrying…"
    );
    if (attempt.mediaKind === media.kind && attempt.mediaId === media.id) {
      setReopenNonce((n) => n + 1);
    } else if (attempt.mediaKind === "live") {
      void invoke<LiveChannelSummary | null>("get_live_channel", {
        profileId,
        channelId: attempt.mediaId,
      })
        .then((channel) => {
          if (nativeTokenRef.current !== attempt.token) return;
          const variant = channel?.variants.find((v) => v.channelId === attempt.mediaId);
          setRecoveryNote(`Trying ${variant?.quality ?? "another variant"}…`);
          onPlayMediaRef.current?.({
            ...media,
            id: attempt.mediaId,
            title: channel?.title ?? media.title,
            subtitle: channel?.edition ?? media.subtitle,
            liveChannelKey: channel?.key,
            liveVariantKey: variant?.variantKey,
          });
        })
        .catch(() => setError("Could not resolve the alternate channel. Retry playback."));
    } else {
      onPlayMediaRef.current?.({
        ...media,
        kind: attempt.mediaKind as PlayMedia["kind"],
        id: attempt.mediaId,
      });
    }
  });

  // Apply the profile's default caption mode once, when the player opens (not on
  // every episode switch, so a mid-session manual toggle isn't overridden).
  const defaultCaptionApplied = useRef(false);
  useEffect(() => {
    if (!profileSettings.loaded || defaultCaptionApplied.current) return;
    defaultCaptionApplied.current = true;
    if (media.kind !== "live") {
      const mode = initialCaptionMode(launchOptions, profileSettings.settings.defaultCaptionMode);
      setCaptionMode(mode);
      // Captions start only after the audio track and resume seek are
      // confirmed; start the speech model meanwhile.
      if (mode !== "off")
        void Promise.resolve()
          .then(() => invoke("prewarm_captions"))
          .catch(() => undefined);
    }
  }, [
    profileSettings.loaded,
    profileSettings.settings.defaultCaptionMode,
    media.kind,
    launchOptions,
  ]);

  // -- Google Cast ---------------------------------------------------------
  // The TV plays the stream from Nova's proxy; local playback pauses while it
  // does and resumes at the TV's position when casting ends.
  const pauseLocal = () => {
    if (nativeTokenRef.current && playingRef.current) {
      void invoke("mpv_toggle_pause", { token: nativeTokenRef.current }).catch(() => undefined);
    }
  };
  const resumeLocal = (positionSec: number, wasPlaying: boolean) => {
    const token = nativeTokenRef.current;
    if (!token) return;
    // A live channel resumes at its edge, and a title that never reached the
    // remote device stays where local playback has it.
    if (media.kind !== "live" && positionSec > 0) {
      void invoke("mpv_seek_absolute", { token, positionSec }).catch(() => undefined);
    }
    if (wasPlaying && !playingRef.current) {
      void invoke("mpv_toggle_pause", { token }).catch(() => undefined);
    }
  };
  const cast = useCast({
    enabled: USE_MPV_ENGINE,
    profileId,
    mediaKind: media.kind,
    mediaId: media.id,
    title: media.title,
    subtitle: media.subtitle ?? null,
    getPosition: () => clock.get().positionSec,
    getPlaying: () => playingRef.current,
    getVideoCodec: () =>
      tracks.find((t) => t.kind === "video" && t.selected)?.codec ??
      tracks.find((t) => t.kind === "video")?.codec ??
      null,
    onEngage: pauseLocal,
    onDisengage: resumeLocal,
  });

  // -- AirPlay (parallel AVPlayer route) ----------------------------------
  // When an AirPlay device is selected, the backend AVPlayer streams the proxy
  // HLS to it; we pause mpv while engaged and resume locally on disconnect.
  const airplay = useAirPlay({
    enabled: USE_MPV_ENGINE,
    profileId,
    mediaKind: media.kind,
    mediaId: media.id,
    title: media.title,
    getPosition: () => clock.get().positionSec,
    getDuration: () => clock.get().durationSec,
    getPlaying: () => playingRef.current,
    getAudioTrack: () => selectedAudioTrack.index,
    getCaptions: () =>
      tvCaptionTrack(
        captionModeRef.current,
        translationTargetRef.current,
        // Before the TV's tracks are known every language is offered.
        [{ id: translationTargetRef.current, name: "" }]
      ),
    onEngage: pauseLocal,
    onDisengage: resumeLocal,
  });
  tvPositionRef.current = airplay.engaged ? () => airplay.remote.get()?.positionSec ?? null : null;
  // The TV shows the captions chosen here: the original or a translation.
  const tvCaptions = tvCaptionTrack(captionMode, translationTarget, airplay.captionTracks);
  const tvCaptionIndex = airplay.captionTracks.findIndex((t) => t.id === tvCaptions);
  useEffect(() => {
    if (!airplay.engaged || airplay.captionTracks.length === 0) return;
    void invoke("airplay_set_captions", {
      track: tvCaptionIndex >= 0 ? tvCaptionIndex : null,
    }).catch(() => undefined);
  }, [airplay.engaged, airplay.captionTracks.length, tvCaptionIndex]);
  // The TV's caption look is the profile's caption style; once stored, the
  // TV fetches its captions again to show it.
  const saveCaptionStyle = captionStyleState.saveStyle;
  const changeTvLook = useCallback(
    (patch: { textColor?: CaptionTextColor; boxed?: boolean }) => {
      void saveCaptionStyle({
        ...(patch.textColor ? { textColor: patch.textColor } : {}),
        ...(patch.boxed === undefined ? {} : { background: patch.boxed ? "box" : "shadow" }),
      })
        .then(() => invoke("airplay_reload_captions"))
        .catch(() => undefined);
    },
    [saveCaptionStyle]
  );
  const chooseTvCaptions = useCallback(
    (id: string | null) => {
      if (id === null) setCaptionMode("off");
      else if (id === "source") setCaptionMode("source");
      else {
        setTranslationTarget(id);
        setCaptionMode((mode) => (mode === "dual" ? "dual" : "translation"));
      }
    },
    [setCaptionMode]
  );

  // -- Native libmpv playback path ---------------------------------------
  useEffect(() => {
    if (!USE_MPV_ENGINE) return;

    let cancelled = false;
    nativeOpeningRef.current = true;
    if (!recoveringRef.current) setRecoveryNote(null);
    recoveringRef.current = false;
    setNativeToken(null);
    setNativeEmbedded(false);
    setHasPainted(false);
    clock.set({ positionSec: 0, durationSec: 0, bufferedEndSec: 0 });
    setChapters([]);
    setResolved(null);
    setReady(false);
    setBuffering(true);
    setError(null);
    setLoadingPhase("resolving");
    setLoadingProgress(12);

    void (async () => {
      try {
        // The engine reuses the live session and swaps files via `loadfile
        // replace`, so switching content is one call — no close/teardown here.
        const result = await openNativePlayback(
          {
            profileId,
            mediaKind: media.kind,
            mediaId: media.id,
            title: media.title,
            startSec: media.startSec,
          },
          () => cancelled
        );
        if (cancelled || !result) {
          progressSavedRef.current?.();
          return;
        }
        nativeOpeningRef.current = false;
        nativeTokenRef.current = result.token;
        setNativeToken(result.token);
        setNativeEmbedded(result.embedded);
        setLoadingPhase("connecting");
        setLoadingProgress(45);
      } catch (e) {
        if (!cancelled) setError(errorMessage(e));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [profileId, media.kind, media.id, media.title, media.startSec, reopenNonce, clock]);

  // Tear the libmpv session down only when the player actually closes — not on
  // every content switch (those reuse the session). Uses the ref so the latest
  // token is closed regardless of which media was loaded last.
  useEffect(() => {
    if (!USE_MPV_ENGINE) return;
    return () => {
      const token = nativeTokenRef.current;
      if (token) {
        void closeNativePlayback(token)
          .catch(() => undefined)
          .then(() => progressSavedRef.current?.());
        nativeTokenRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!USE_MPV_ENGINE || !nativeEmbedded) return;
    document.documentElement.classList.add("nova-native-player-active");
    // Make the native window transparent only while the video surface is on
    // screen; opaque again on close so fast scroll can't reveal the GL layer.
    void invoke("set_player_surface_active", { active: true }).catch(() => undefined);
    return () => {
      document.documentElement.classList.remove("nova-native-player-active");
      void invoke("set_player_surface_active", { active: false }).catch(() => undefined);
    };
  }, [nativeEmbedded]);

  const applyNativeState = useCallback(
    (state: NativePlayerState) => {
      // Only apply state belonging to the current load. Drop stale tokens and
      // the no-session (token === null) snapshots so a switch never regresses
      // the UI. The ref tracks the newest token even mid-switch.
      if (
        nativeOpeningRef.current ||
        !nativeTokenRef.current ||
        state.token !== nativeTokenRef.current
      )
        return;

      clock.set({ positionSec: state.positionSec, durationSec: state.durationSec ?? 0 });
      setVolume(state.volume);
      setMuted(state.muted);
      setSpeed(state.speed);
      setTracks((previous) => (sameTracks(previous, state.tracks) ? previous : state.tracks));
      const nextChapters = state.chapters ?? [];
      setChapters((previous) => (sameChapters(previous, nextChapters) ? previous : nextChapters));
      setAudioTrackId(state.audioTrackId);
      // A report sent before mpv applied a pick would undo it for a moment.
      const pending = pendingSubRef.current;
      if (!pending || performance.now() > pending.until || state.subTrackId === pending.id) {
        pendingSubRef.current = null;
        setSubTrackId(state.subTrackId);
      }
      setVideoTrackId(state.videoTrackId);
      setVideoResolution(
        state.videoWidth && state.videoHeight ? `${state.videoWidth}×${state.videoHeight}` : null
      );

      if (state.phase === "error") {
        setReady(false);
        setBuffering(false);
        setPlaying(false);
        setError(state.error ?? "Native playback failed.");
        return;
      }

      setError(null);
      setPlaying(state.phase === "playing" || state.phase === "buffering");
      setReady(state.phase === "playing" || state.phase === "paused" || state.phase === "ended");
      setBuffering(state.phase === "opening" || state.phase === "buffering");
      // A real frame exists once libmpv reports playing/paused — reveal the
      // GL surface and keep it revealed for the rest of this load.
      if (state.phase === "playing" || state.phase === "paused") {
        setHasPainted(true);
        setRecoveryNote(null);
      }

      if (state.phase === "opening") {
        setLoadingPhase("resolving");
        setLoadingProgress((p) => Math.max(p, 28));
      } else if (state.phase === "buffering") {
        setLoadingPhase("buffering");
        setLoadingProgress((p) => Math.min(Math.max(p, 68), 88));
      } else {
        setLoadingPhase("ready");
        setLoadingProgress(100);
      }
    },
    [clock]
  );

  const snapshotNativeState = useCallback(async () => {
    // Fallback for the event stream. A transient failure here (e.g. a poll
    // racing a content switch) must NOT blank the player — real playback
    // errors arrive via the event stream as `phase === "error"`.
    try {
      const state = await invoke<NativePlayerState>("mpv_player_state", {
        token: nativeTokenRef.current,
      });
      applyNativeState(state);
    } catch {
      /* non-fatal: event stream is the source of truth for errors */
    }
  }, [applyNativeState]);

  // Subscribe to mpv:state ONCE for the modal's lifetime. Re-subscribing per
  // load (the old behavior) dropped the first events of a warm `loadfile`
  // reuse — which loads near-instantly — so the UI got stuck on "opening"
  // until the slow heartbeat caught up. The token gate handles relevance.
  useEffect(() => {
    if (!USE_MPV_ENGINE) return;
    const unlistenPromise = listen<NativePlayerState>("mpv:state", (event) => {
      applyNativeState(event.payload);
    });
    const heartbeat = window.setInterval(() => void snapshotNativeState(), 2500);
    return () => {
      window.clearInterval(heartbeat);
      void unlistenPromise.then((unlisten) => unlisten());
    };
  }, [applyNativeState, snapshotNativeState]);

  // Immediate catch-up whenever the active load changes, with a couple quick
  // retries so a missed first event self-heals in well under a second.
  useEffect(() => {
    if (!USE_MPV_ENGINE || !nativeToken) return;
    void snapshotNativeState();
    const t1 = window.setTimeout(() => void snapshotNativeState(), 250);
    const t2 = window.setTimeout(() => void snapshotNativeState(), 700);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [nativeToken, snapshotNativeState]);

  // -- 1. Resolve the playback URL through the backend --------------------
  // The backend probes the upstream codec/container, optionally starts a
  // ffmpeg remuxer, and tells us whether to attach hls.js or use the native
  // video element. The frontend never sees the raw upstream URL.
  useEffect(() => {
    if (USE_MPV_ENGINE) return;

    let cancelled = false;
    let activeToken: string | null = null;
    clock.set({ positionSec: 0, durationSec: 0, bufferedEndSec: 0 });
    setChapters([]);
    setResolved(null);
    setReady(false);
    setBuffering(true);
    setError(null);
    setLoadingPhase("resolving");
    setLoadingProgress(8);
    setForceHlsJs(false);
    void (async () => {
      try {
        const stream = await invoke<ResolvedStream>("resolve_stream", {
          profileId,
          mediaKind: media.kind,
          mediaId: media.id,
          routeOverride: activeRouteOverride,
        });
        if (cancelled) {
          void invoke("stop_playback", { token: stream.token }).catch(() => undefined);
          return;
        }
        activeToken = stream.token;
        setResolved(stream);
        setLoadingPhase("connecting");
        setLoadingProgress((p) => Math.max(p, stream.kind === "file" ? 58 : 44));
      } catch (e) {
        if (!cancelled) setError(errorMessage(e));
      }
    })();
    return () => {
      cancelled = true;
      if (activeToken) {
        void invoke("stop_playback", { token: activeToken }).catch(() => undefined);
      }
    };
    // `reopenNonce`: Try again on a failed stream reopens it.
  }, [profileId, media.kind, media.id, activeRouteOverride, clock, reopenNonce]);

  const requestPlaybackFallback = useCallback(
    (reason: string): boolean => {
      if (!resolved) return false;
      const nextRoute = nextFallbackRoute(resolved.route);
      if (!nextRoute || activeRouteOverride === nextRoute) return false;

      console.warn("[player fallback]", reason, {
        from: resolved.route,
        to: nextRoute,
      });
      hlsRef.current?.destroy();
      hlsRef.current = null;
      setRouteOverride({ mediaKey, route: nextRoute });
      setResolved(null);
      setReady(false);
      setBuffering(true);
      setError(null);
      setForceHlsJs(false);
      setLoadingPhase("resolving");
      setLoadingProgress(nextRoute === "remux_hls" ? 18 : 12);
      return true;
    },
    [activeRouteOverride, mediaKey, resolved]
  );

  // -- 2. Attach hls.js (preferred for HLS) or native source --------------
  useEffect(() => {
    if (USE_MPV_ENGINE) return;

    const video = videoRef.current;
    if (!video || !resolved) return;

    setError(null);
    setReady(false);
    setBuffering(true);

    const proxiedSrc = resolved.url;
    const useHls = resolved.kind === "hls";
    const canUseNativeHls =
      useHls && !forceHlsJs && video.canPlayType("application/vnd.apple.mpegurl").length > 0;
    setLoadingPhase(useHls ? "manifest" : "buffering");
    setLoadingProgress((p) => Math.max(p, useHls ? 50 : 62));

    let nativeFallbackTimer: number | null = null;
    let cancelled = false;
    let ownedHls: Hls | null = null;

    // Native HLS is fastest in macOS WebKit. Use hls.js only when native HLS
    // is not available so non-WebKit webviews still work.
    if (useHls && !canUseNativeHls) {
      void import("hls.js")
        .then(({ default: Hls }) => {
          if (cancelled) return;
          if (!Hls.isSupported()) {
            video.src = proxiedSrc;
            return;
          }
          const hls = new Hls(HLS_CONFIG);
          hls.on(Hls.Events.MANIFEST_LOADING, () => {
            setLoadingPhase("manifest");
            setLoadingProgress((p) => Math.max(p, 54));
          });
          hls.on(Hls.Events.MANIFEST_PARSED, () => {
            setLoadingPhase("buffering");
            setLoadingProgress((p) => Math.max(p, 68));
          });
          hls.on(Hls.Events.LEVEL_LOADED, () => {
            setLoadingProgress((p) => Math.max(p, 74));
          });
          hls.on(Hls.Events.FRAG_LOADING, () => {
            setLoadingPhase("buffering");
            setLoadingProgress((p) => Math.max(p, 80));
          });
          hls.on(Hls.Events.FRAG_BUFFERED, () => {
            setLoadingProgress((p) => Math.max(p, 90));
          });
          hls.on(Hls.Events.ERROR, (_event, data: ErrorData) => {
            // Log every error (even non-fatal) so diagnosis isn't blind.
            // hls.js drops ~10-20 NON_FATAL events per buffer hiccup; that's fine,
            // the console filter handles volume. Without this we have no signal
            // when "everything fails."
            const reason = formatHlsError(data);
            if (data.fatal) {
              console.error("[hls.js fatal]", reason, data);
            } else {
              console.warn("[hls.js]", reason);
            }
            if (!data.fatal) return;
            switch (data.type) {
              case Hls.ErrorTypes.NETWORK_ERROR:
                hls.startLoad();
                return;
              case Hls.ErrorTypes.MEDIA_ERROR:
                if (requestPlaybackFallback(reason)) return;
                hls.recoverMediaError();
                return;
              default:
                hls.destroy();
                setError(reason);
            }
          });
          hls.loadSource(proxiedSrc);
          hls.attachMedia(video);
          ownedHls = hls;
          hlsRef.current = hls;
        })
        .catch(() => {
          if (!cancelled)
            setError("The stream player couldn’t open. Close the player and try again.");
        });
    } else {
      // Native HLS is the fastest path in macOS WebKit. hls.js remains the
      // fallback for webviews that cannot play HLS directly.
      video.src = proxiedSrc;
      if (useHls && canUseNativeHls) {
        nativeFallbackTimer = window.setTimeout(() => {
          const current = videoRef.current;
          if (!current || current.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) return;
          setLoadingPhase("manifest");
          setLoadingProgress((p) => Math.min(Math.max(p, 72), 94));
          setForceHlsJs(true);
        }, 7_000);
      }
    }

    return () => {
      cancelled = true;
      if (nativeFallbackTimer !== null) window.clearTimeout(nativeFallbackTimer);
      ownedHls?.destroy();
      if (hlsRef.current === ownedHls) hlsRef.current = null;
      video.removeAttribute("src");
      video.load();
    };
  }, [forceHlsJs, requestPlaybackFallback, resolved]);

  // -- 3. PiP capability detection (must run after mount) -----------------
  useEffect(() => {
    if (USE_MPV_ENGINE) {
      setPipSupported(false);
      return;
    }

    const video = videoRef.current as PiPVideoElement | null;
    const doc = document as PiPDocument;
    setPipSupported(
      Boolean(doc.pictureInPictureEnabled) &&
        Boolean(video?.requestPictureInPicture) &&
        !video?.disablePictureInPicture
    );
  }, [resolved]);

  // -- 4. Video element event wiring --------------------------------------
  useEffect(() => {
    if (USE_MPV_ENGINE) return;

    const video = videoRef.current;
    if (!video) return;

    const updateBuffered = () => {
      const buf = video.buffered;
      if (buf.length === 0) {
        clock.set({ bufferedEndSec: 0 });
        setBufferedAheadSec(0);
        return;
      }
      // Use the buffered range that contains currentTime; fall back to last.
      let end = buf.end(buf.length - 1);
      for (let i = 0; i < buf.length; i++) {
        if (video.currentTime >= buf.start(i) && video.currentTime <= buf.end(i)) {
          end = buf.end(i);
          break;
        }
      }
      clock.set({ bufferedEndSec: end });
      setBufferedAheadSec(Math.max(0, end - video.currentTime));
    };

    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    const onWaiting = () => {
      setBuffering(true);
      setLoadingPhase("buffering");
      setLoadingProgress((p) => Math.min(Math.max(p, 72), 94));
      updateBuffered();
    };
    const onLoadedMetadata = () => {
      setLoadingProgress((p) => Math.max(p, 72));
      updateBuffered();
    };
    const onLoadedData = () => {
      setLoadingProgress((p) => Math.max(p, 86));
      updateBuffered();
    };
    const onPlaying = () => {
      setLoadingPhase("ready");
      setLoadingProgress(100);
      setBuffering(false);
    };
    const onCanPlay = () => {
      setReady(true);
      setLoadingPhase("ready");
      setLoadingProgress(100);
      setBuffering(false);
      updateBuffered();
    };
    const onTimeUpdate = () => {
      clock.set({ positionSec: video.currentTime });
      updateBuffered();
    };
    const onDurationChange = () => {
      clock.set({ durationSec: Number.isFinite(video.duration) ? video.duration : 0 });
    };
    const onVolumeChange = () => {
      setVolume(video.volume);
      setMuted(video.muted);
    };
    const onErr = () => {
      // Fall through to hls.js error handler when present; only set a
      // generic error if there's nothing else to say.
      if (hlsRef.current) return;
      const me = video.error;
      const code = me?.code;
      const codeName =
        code === 1
          ? "ABORTED"
          : code === 2
            ? "NETWORK"
            : code === 3
              ? "DECODE"
              : code === 4
                ? "SRC_NOT_SUPPORTED"
                : "UNKNOWN";
      const detail = me?.message ? `: ${me.message}` : "";
      console.error("[<video> error]", codeName, code, me);
      if ((code === 3 || code === 4) && requestPlaybackFallback(`${codeName}${detail}`)) {
        return;
      }
      setError(`Could not play this stream (${codeName}${detail}).`);
    };
    const onPipEnter = () => setPipActive(true);
    const onPipLeave = () => setPipActive(false);

    video.addEventListener("play", onPlay);
    video.addEventListener("pause", onPause);
    video.addEventListener("waiting", onWaiting);
    video.addEventListener("loadedmetadata", onLoadedMetadata);
    video.addEventListener("loadeddata", onLoadedData);
    video.addEventListener("playing", onPlaying);
    video.addEventListener("canplay", onCanPlay);
    video.addEventListener("timeupdate", onTimeUpdate);
    video.addEventListener("progress", updateBuffered);
    video.addEventListener("durationchange", onDurationChange);
    video.addEventListener("volumechange", onVolumeChange);
    video.addEventListener("error", onErr);
    video.addEventListener("enterpictureinpicture", onPipEnter);
    video.addEventListener("leavepictureinpicture", onPipLeave);

    return () => {
      video.removeEventListener("play", onPlay);
      video.removeEventListener("pause", onPause);
      video.removeEventListener("waiting", onWaiting);
      video.removeEventListener("loadedmetadata", onLoadedMetadata);
      video.removeEventListener("loadeddata", onLoadedData);
      video.removeEventListener("playing", onPlaying);
      video.removeEventListener("canplay", onCanPlay);
      video.removeEventListener("timeupdate", onTimeUpdate);
      video.removeEventListener("progress", updateBuffered);
      video.removeEventListener("durationchange", onDurationChange);
      video.removeEventListener("volumechange", onVolumeChange);
      video.removeEventListener("error", onErr);
      video.removeEventListener("enterpictureinpicture", onPipEnter);
      video.removeEventListener("leavepictureinpicture", onPipLeave);
    };
  }, [clock, requestPlaybackFallback, resolved]);

  // -- Loading progress animation ----------------------------------------
  useEffect(() => {
    if (error || (ready && !buffering)) return;
    const cap = USE_MPV_ENGINE && loadingPhase === "buffering" ? 88 : loadingCap(loadingPhase);
    const interval = window.setInterval(() => {
      setLoadingProgress((current) => {
        if (current >= cap) return current;
        const next = current + Math.max(0.35, (cap - current) * 0.075);
        return Math.min(cap, next);
      });
    }, 300);
    return () => window.clearInterval(interval);
  }, [buffering, error, loadingPhase, ready]);

  // -- 5. Resume position (web fallback path only) ------------------------
  // The native session resumes in Rust (playback coordinator).
  useEffect(() => {
    if (!ready || isLive || USE_MPV_ENGINE) return;

    const video = videoRef.current;
    if (!video) return;

    // A dialogue moment replaces resume, including a timestamp of zero.
    if (media.startSec != null && Number.isFinite(media.startSec) && media.startSec >= 0) {
      video.currentTime = Math.max(0, media.startSec - 1);
      return;
    }

    let cancelled = false;
    void (async () => {
      try {
        const info = await invoke<ResumeInfo | null>("get_resume_position", {
          profileId,
          mediaKind: media.kind,
          mediaId: media.id,
        });
        if (cancelled || !info || info.completed) return;
        if (info.positionSec > 5) {
          video.currentTime = info.positionSec;
        }
      } catch {
        /* resume is best-effort */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ready, isLive, profileId, media.kind, media.id, media.startSec]);

  // -- 6. Watch-history writes (web fallback path only) --------------------
  // The native session's progress, completion and final write are owned by
  // the Rust playback coordinator; the player reports the caption selection.
  useEffect(() => {
    if (!USE_MPV_ENGINE || !nativeToken) return;
    void invoke("playback_caption_mode", { token: nativeToken, captionMode }).catch(
      () => undefined
    );
  }, [nativeToken, captionMode]);

  useEffect(() => {
    if (USE_MPV_ENGINE) return;

    const video = videoRef.current;
    if (!video || !ready) return;

    const tick = () => {
      if (!Number.isFinite(video.currentTime)) return Promise.resolve();
      const dur = Number.isFinite(video.duration) ? video.duration : null;
      const completed = dur !== null && video.currentTime / dur >= COMPLETED_THRESHOLD;
      return invoke("record_watch_progress", {
        profileId,
        mediaKind: media.kind,
        mediaId: media.id,
        positionSec: video.currentTime,
        durationSec: dur,
        completed,
        captionMode: captionModeRef.current,
      }).catch(() => {
        /* progress writes are best-effort */
      });
    };

    const interval = window.setInterval(() => {
      if (!video.paused) tick();
    }, PROGRESS_INTERVAL_MS);
    video.addEventListener("pause", tick);
    return () => {
      window.clearInterval(interval);
      video.removeEventListener("pause", tick);
      void tick().then(() => progressSavedRef.current?.());
    };
  }, [nativeToken, ready, profileId, media.kind, media.id]);

  // -- 7. Fullscreen sync -------------------------------------------------
  // True fullscreen resizes the OS window via Tauri (the DOM Fullscreen API
  // can't resize the native mpv layer, which tracks the WKWebView bounds).
  // Seed state from the window, and nudge a layer redraw on resize so a paused
  // frame follows the new size.
  useEffect(() => {
    const win = getCurrentWindow();
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    void win
      .isFullscreen()
      .then((fs) => {
        if (!cancelled) setIsFullscreen(fs);
      })
      .catch(() => undefined);
    void win
      .onResized(() => {
        if (USE_MPV_ENGINE) void invoke("mpv_request_redraw").catch(() => undefined);
      })
      .then((un) => {
        if (cancelled) un();
        else unlisten = un;
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  // -- Cinema mode: constrain the native video to the top region ----------
  // The mpv layer normally fills the window; in cinema mode we measure the
  // video region (CSS px, window-relative) and tell the native layer to shrink
  // into it, leaving the bottom panel visible. Re-pushed on layout/resize.
  useEffect(() => {
    if (!USE_MPV_ENGINE) return;
    const el = videoRegionRef.current;
    const pushRect = () => {
      if ((!cinema && !companionOpen) || !el) {
        void invoke("mpv_set_video_rect", { rect: null }).catch(() => undefined);
        return;
      }
      const r = el.getBoundingClientRect();
      void invoke("mpv_set_video_rect", {
        rect: { x: r.x, y: r.y, width: r.width, height: r.height },
      }).catch(() => undefined);
    };

    pushRect();
    if ((!cinema && !companionOpen) || !el) return;

    const ro = new ResizeObserver(pushRect);
    ro.observe(el);
    window.addEventListener("resize", pushRect);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", pushRect);
      // Restore full-window video when leaving cinema or unmounting.
      void invoke("mpv_set_video_rect", { rect: null }).catch(() => undefined);
    };
  }, [cinema, companionOpen, nativeEmbedded]);

  // -- Imperative actions -------------------------------------------------
  /// Try again after a failure: reopen the same title from the start of its
  /// resolution (both engines' open effects depend on the nonce).
  const retryPlayback = useCallback(() => {
    recoveringRef.current = false;
    setRecoveryNote(null);
    setError(null);
    setReopenNonce((n) => n + 1);
  }, []);

  const togglePlay = useCallback(() => {
    if (USE_MPV_ENGINE) {
      if (nativeToken)
        void invoke("mpv_toggle_pause", { token: nativeToken }).catch(() => undefined);
      return;
    }

    const v = videoRef.current;
    if (!v) return;
    if (v.paused) void v.play().catch(() => undefined);
    else v.pause();
  }, [nativeToken]);

  const seekBy = useCallback(
    (delta: number) => {
      if (USE_MPV_ENGINE) {
        if (!nativeToken || isLive) return;
        void invoke("mpv_seek_relative", { token: nativeToken, deltaSec: delta }).catch(
          () => undefined
        );
        return;
      }

      const v = videoRef.current;
      if (!v || isLive) return;
      const next = Math.max(0, Math.min((v.duration || 0) - 0.1, v.currentTime + delta));
      v.currentTime = next;
    },
    [isLive, nativeToken]
  );

  const seekTo = useCallback(
    (seconds: number) => {
      if (USE_MPV_ENGINE) {
        if (!nativeToken || isLive) return;
        void invoke("mpv_seek_absolute", { token: nativeToken, positionSec: seconds }).catch(
          () => undefined
        );
        return;
      }

      const v = videoRef.current;
      if (!v || isLive || !Number.isFinite(v.duration)) return;
      v.currentTime = Math.max(0, Math.min(v.duration - 0.1, seconds));
    },
    [isLive, nativeToken]
  );

  const seekToLiveEdge = useCallback(() => {
    if (USE_MPV_ENGINE) {
      if (nativeToken)
        void invoke("mpv_seek_live_edge", { token: nativeToken }).catch(() => undefined);
      return;
    }

    const v = videoRef.current;
    if (!v) return;
    const hls = hlsRef.current;
    if (hls && hls.liveSyncPosition != null) {
      v.currentTime = hls.liveSyncPosition;
      return;
    }
    // Native HLS: seek to the end of the seekable range.
    if (v.seekable.length > 0) v.currentTime = v.seekable.end(v.seekable.length - 1);
  }, [nativeToken]);

  const setVol = useCallback(
    (next: number) => {
      const clamped = Math.max(0, Math.min(1, next));
      if (USE_MPV_ENGINE) {
        setVolume(clamped);
        if (nativeToken)
          void invoke("mpv_set_volume", { token: nativeToken, volume: clamped }).catch(
            () => undefined
          );
        if (clamped > 0 && muted) {
          setMuted(false);
          if (nativeToken)
            void invoke("mpv_set_mute", { token: nativeToken, muted: false }).catch(
              () => undefined
            );
        }
        return;
      }

      const v = videoRef.current;
      if (!v) return;
      v.volume = clamped;
      if (clamped > 0 && v.muted) v.muted = false;
    },
    [muted, nativeToken]
  );

  const toggleMute = useCallback(() => {
    if (USE_MPV_ENGINE) {
      const next = !muted;
      setMuted(next);
      if (nativeToken)
        void invoke("mpv_set_mute", { token: nativeToken, muted: next }).catch(() => undefined);
      return;
    }

    const v = videoRef.current;
    if (!v) return;
    v.muted = !v.muted;
  }, [muted, nativeToken]);

  const toggleFullscreen = useCallback(() => {
    const win = getCurrentWindow();
    void (async () => {
      try {
        const next = !(await win.isFullscreen());
        await win.setFullscreen(next);
        setIsFullscreen(next);
        // The window resize repositions the WKWebView; nudge libmpv to repaint
        // so the video follows even while paused.
        if (USE_MPV_ENGINE) void invoke("mpv_request_redraw").catch(() => undefined);
      } catch {
        /* window control is best-effort */
      }
    })();
  }, []);

  const exitFullscreenIfActive = useCallback(async (): Promise<boolean> => {
    const win = getCurrentWindow();
    try {
      if (await win.isFullscreen()) {
        await win.setFullscreen(false);
        setIsFullscreen(false);
        if (USE_MPV_ENGINE) void invoke("mpv_request_redraw").catch(() => undefined);
        return true;
      }
    } catch {
      /* best-effort */
    }
    return false;
  }, []);

  const togglePip = useCallback(() => {
    const video = videoRef.current as PiPVideoElement | null;
    const doc = document as PiPDocument;
    if (!video || !pipSupported) return;
    if (doc.pictureInPictureElement) {
      void doc.exitPictureInPicture?.().catch(() => undefined);
    } else {
      void video.requestPictureInPicture?.().catch(() => undefined);
    }
  }, [pipSupported]);

  const selectAudioTrack = useCallback(
    (id: number | "no") => {
      setAudioTrackId(id === "no" ? null : id);
      if (nativeToken)
        void invoke("mpv_set_audio_track", { token: nativeToken, id: String(id) }).catch(
          () => undefined
        );
    },
    [nativeToken]
  );

  const selectVideoTrack = useCallback(
    (id: number) => {
      setVideoTrackId(id);
      if (nativeToken)
        void invoke("mpv_set_video_track", { token: nativeToken, id: String(id) }).catch(
          () => undefined
        );
    },
    [nativeToken]
  );

  const changeSpeed = useCallback(
    (next: number) => {
      setSpeed(next);
      if (nativeToken)
        void invoke("mpv_set_speed", { token: nativeToken, speed: next }).catch(() => undefined);
    },
    [nativeToken]
  );

  const stepFrame = useCallback(
    (forward: boolean) => {
      if (nativeToken)
        void invoke("mpv_frame_step", { token: nativeToken, forward }).catch(() => undefined);
    },
    [nativeToken]
  );

  const flashSkip = useCallback((dir: -1 | 1) => {
    setSkipIndicator({ dir, key: Date.now() });
    // The indicator hides itself after the CSS animation completes; we
    // clear state shortly after so the same direction can re-trigger.
    window.setTimeout(() => setSkipIndicator(null), 600);
  }, []);

  // -- Viewer feedback, keyboard seeking and speed --------------------------
  const notice = usePlayerNotice();
  const showNotice = notice.show;
  const seekPreview = useSeekPreview({ clock, seekTo, enabled: !isLive, resetKey: mediaKey });
  const { nudge: nudgeSeek, cancel: cancelSeekPreview } = seekPreview;
  // Any other seek replaces a pending keyboard or wheel target, so the
  // delayed commit doesn't undo it.
  const seekToNow = useCallback(
    (sec: number) => {
      cancelSeekPreview();
      seekTo(sec);
    },
    [cancelSeekPreview, seekTo]
  );
  const seekByNow = useCallback(
    (deltaSec: number) => {
      cancelSeekPreview();
      seekBy(deltaSec);
    },
    [cancelSeekPreview, seekBy]
  );
  const stepFrameNow = useCallback(
    (forward: boolean) => {
      cancelSeekPreview();
      stepFrame(forward);
    },
    [cancelSeekPreview, stepFrame]
  );

  const setVolWithNotice = useCallback(
    (next: number) => {
      setVol(next);
      showNotice(`Volume ${Math.round(Math.max(0, Math.min(1, next)) * 100)}%`);
    },
    [setVol, showNotice]
  );
  const toggleMuteWithNotice = useCallback(() => {
    const nowMuted = USE_MPV_ENGINE ? !muted : !videoRef.current?.muted;
    toggleMute();
    showNotice(nowMuted ? "Muted" : "Sound on");
  }, [muted, showNotice, toggleMute]);
  const changeSpeedWithNotice = useCallback(
    (next: number) => {
      changeSpeed(next);
      showNotice(speedLabel(next));
    },
    [changeSpeed, showNotice]
  );
  const stepSpeed = useCallback(
    (dir: -1 | 1) => {
      const index = nearestSpeedIndex(speed);
      const next = SPEED_OPTIONS[Math.max(0, Math.min(SPEED_OPTIONS.length - 1, index + dir))];
      changeSpeedWithNotice(next);
    },
    [changeSpeedWithNotice, speed]
  );
  const resetSpeed = useCallback(() => changeSpeedWithNotice(1), [changeSpeedWithNotice]);
  const cycleCaptionMode = useCallback(
    (update: (mode: CaptionMode) => CaptionMode) => {
      const next = update(captionMode);
      setCaptionMode(next);
      showNotice(CAPTION_MODE_NOTICE[next]);
    },
    [captionMode, showNotice]
  );
  // A dub that stops says why; the track then plays the original audio.
  const dubFailure = dub.status?.phase === "failed" ? (dub.status.error ?? "unknown error") : null;
  useEffect(() => {
    if (dubFailure) showNotice(`The dub stopped: ${dubFailure}. The original audio plays`);
  }, [dubFailure, showNotice]);
  const selectAudioTrackWithNotice = useCallback(
    (id: number) => {
      selectAudioTrack(id);
      const track = audioTracks.find((t) => t.id === id);
      if (track) showNotice(`Audio: ${trackLabel(track)}`);
    },
    [audioTracks, selectAudioTrack, showNotice]
  );
  // The guide hides the control bar: it closes so the panel can be seen.
  const openCaptionMenu = useCallback(() => {
    setGuideFor(null);
    setPanel({ id: "audio", page: "subtitles" });
  }, []);
  const variantSwitch = useLiveVariantSwitch({
    profileId,
    media,
    onPlay: onPlayMedia,
    // Only the page that asked closes: another panel the viewer opened since stays.
    onSwitched: () => setPanel((p) => (p?.id === "settings" && p.page === "variant" ? null : p)),
  });

  // -- Up next, chapter skips and channel switching -------------------------
  const nextEpisode = useNextEpisode(profileId, media.kind, media.id);
  const playNextEpisode = useEpisodeAdvance(
    mediaKey,
    nextEpisode && onPlayMedia
      ? () => {
          cancelSeekPreview();
          onPlayMediaRef.current?.(episodeToMedia(nextEpisode, media.posterUrl, media.title));
        }
      : undefined
  );
  // Next episode from the TV remote screen: it plays on the same TV.
  const remoteNext =
    nextEpisode && playNextEpisode
      ? {
          label: episodeLabel(nextEpisode),
          onPlay: playNextEpisode,
        }
      : null;
  const { zap: zapChannel } = useChannelZap({
    profileId,
    sourceId: sourceId ?? null,
    media,
    onPlay: onPlayMedia,
    onError: (message) => setChannelError({ key: mediaKey, message }),
  });

  // -- File subtitles and sync ----------------------------------------------
  const subTracks = useMemo(() => tracks.filter((t) => t.kind === "sub"), [tracks]);
  const selectSubtitleTrack = useCallback(
    (id: number | null) => {
      setSubTrackId(id);
      pendingSubRef.current = { id, until: performance.now() + 1_000 };
      // One subtitle layer at a time: a file subtitle replaces Nova captions.
      if (id !== null) setCaptionMode("off");
      if (nativeToken)
        void invoke("mpv_set_subtitle_track", {
          token: nativeToken,
          id: id === null ? "no" : String(id),
        }).catch(() => undefined);
      const track = id === null ? null : subTracks.find((t) => t.id === id);
      showNotice(track ? `Subtitles: ${subtitleTrackLabel(track)}` : "File subtitles off");
    },
    [nativeToken, showNotice, subTracks]
  );
  // ...and Nova captions replace a file subtitle, however they were turned on
  // (menu, C key, transcript panel, launch options or mpv's own default pick).
  useEffect(() => {
    if (captionMode === "off" || subTrackId === null || !nativeToken) return;
    setSubTrackId(null);
    pendingSubRef.current = { id: null, until: performance.now() + 1_000 };
    void invoke("mpv_set_subtitle_track", { token: nativeToken, id: "no" }).catch(() => undefined);
  }, [captionMode, nativeToken, subTrackId]);

  useEffect(() => {
    setSubDelay(0);
    setAudioDelay(0);
  }, [mediaKey]);
  // The engine zeroes both offsets on every load, including a recovery
  // reopen of the same item, and a change made while opening had no token
  // to go to. Each new native session gets the current offsets.
  const delaysRef = useRef({ subDelay, audioDelay });
  delaysRef.current = { subDelay, audioDelay };
  useEffect(() => {
    if (!nativeToken) return;
    const { subDelay: sub, audioDelay: audio } = delaysRef.current;
    if (sub !== 0)
      void invoke("mpv_set_sub_delay", { token: nativeToken, seconds: sub }).catch(() => undefined);
    if (audio !== 0)
      void invoke("mpv_set_audio_delay", { token: nativeToken, seconds: audio }).catch(
        () => undefined
      );
  }, [nativeToken]);
  const changeSubDelay = useCallback(
    (sec: number) => {
      setSubDelay(sec);
      if (nativeToken)
        void invoke("mpv_set_sub_delay", { token: nativeToken, seconds: sec }).catch(
          () => undefined
        );
      showNotice(`Subtitle delay ${formatDelay(sec)}`);
    },
    [nativeToken, showNotice]
  );
  const changeAudioDelay = useCallback(
    (sec: number) => {
      if (!USE_MPV_ENGINE) return;
      setAudioDelay(sec);
      if (nativeToken)
        void invoke("mpv_set_audio_delay", { token: nativeToken, seconds: sec }).catch(
          () => undefined
        );
      showNotice(`Audio delay ${formatDelay(sec)}`);
    },
    [nativeToken, showNotice]
  );
  const stepSubDelay = useCallback(
    (dir: -1 | 1) => changeSubDelay(stepDelay(subDelay, dir)),
    [changeSubDelay, subDelay]
  );
  const stepAudioDelay = useCallback(
    (dir: -1 | 1) => changeAudioDelay(stepDelay(audioDelay, dir)),
    [audioDelay, changeAudioDelay]
  );
  const toggleHelp = useCallback(() => setHelpOpen((open) => !open), []);
  const closeHelp = useCallback(() => setHelpOpen(false), []);

  // -- Keyboard shortcuts -------------------------------------------------
  const getVolume = useCallback(
    () => (USE_MPV_ENGINE ? volume : (videoRef.current?.volume ?? 0)),
    [volume]
  );
  const getDuration = useCallback(
    () => (USE_MPV_ENGINE ? clock.get().durationSec : videoRef.current?.duration),
    [clock]
  );
  // While a TV plays, the play/pause and seek keys drive the TV; the local
  // player under the remote screen stays paused.
  const remote =
    cast.phase === "connected"
      ? {
          toggle: cast.togglePause,
          seekTo: cast.seekTo,
          position: () => cast.remote.get()?.positionSec ?? 0,
          duration: () => cast.remote.get()?.durationSec ?? undefined,
        }
      : airplay.engaged
        ? {
            toggle: airplay.togglePause,
            seekTo: airplay.seekTo,
            position: () => airplay.remote.get()?.positionSec ?? 0,
            duration: () => airplay.remote.get()?.durationSec ?? undefined,
          }
        : null;
  const castOnTv = cast.phase === "connected";
  // AirPlay has no volume the app can reach (the TV plays the stream): the
  // volume keys point at the TV's remote instead of changing the Mac's.
  const [airplayVolumeNudge, setAirplayVolumeNudge] = useState(0);
  const airplayOnTv = airplay.engaged || airplay.connecting;
  const nudgeAirplayVolume = useCallback(() => setAirplayVolumeNudge((n) => n + 1), []);
  const remoteActive = remote !== null || cast.phase !== "idle" || airplay.connecting;
  usePlayerKeyboard({
    onClose,
    togglePlay: remote ? remote.toggle : remoteActive ? () => undefined : togglePlay,
    seekStep: remote
      ? (delta: number) => remote.seekTo(remote.position() + delta)
      : remoteActive
        ? () => undefined
        : nudgeSeek,
    seekTo: remote ? remote.seekTo : remoteActive ? () => undefined : seekToNow,
    // ↑/↓ and M set the Cast TV's volume while it plays; AirPlay's is the
    // TV remote's (no API reaches it), so the screen says so.
    setVol: castOnTv ? cast.setVolume : airplayOnTv ? nudgeAirplayVolume : setVolWithNotice,
    getVolume: castOnTv ? () => cast.remote.get()?.volume ?? 0 : getVolume,
    toggleMute: castOnTv
      ? cast.toggleMute
      : airplayOnTv
        ? nudgeAirplayVolume
        : toggleMuteWithNotice,
    toggleFullscreen,
    exitFullscreenIfActive,
    cinema,
    setCinema,
    companionOpen,
    closeCompanion,
    togglePip,
    frameStep: USE_MPV_ENGINE && !remoteActive,
    stepFrame: stepFrameNow,
    flashSkip,
    revealControls,
    setCaptionMode: cycleCaptionMode,
    openCaptionMenu,
    stepSpeed,
    resetSpeed,
    stepSubDelay,
    stepAudioDelay,
    playNextEpisode,
    zapChannel,
    helpOpen,
    toggleHelp,
    closeHelp,
    guideOpen,
    toggleGuide: guideAvailable ? toggleGuide : undefined,
    closeGuide,
    isLive,
    getDuration: remote ? remote.duration : getDuration,
    playing,
  });

  // -- Surface interactions -------------------------------------------------
  // Single tap = play/pause, double tap = skip or fullscreen, press and hold =
  // double speed until release.
  const pointerDownRef = useRef(false);
  const toggleOnReleaseRef = useRef(false);
  const { start: startHold, end: endHold } = useHoldToSpeed({
    enabled: !isLive && ready && playing,
    getSpeed: () => speed,
    setSpeed: changeSpeed,
    onEngage: () => showNotice(`${HOLD_SPEED}× while held`),
  });

  const onSurfacePointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      // Menus render in portals; React still bubbles their events here.
      if (!e.currentTarget.contains(e.target as Node)) return;
      // Ignore clicks that originated on controls.
      if ((e.target as HTMLElement).closest("[data-controls]")) return;

      revealControls();
      const now = Date.now();
      const last = lastTapRef.current;
      const x = e.clientX;
      const w = e.currentTarget.clientWidth;

      if (last && now - last.t < DOUBLE_TAP_WINDOW_MS && Math.abs(last.x - x) < 60) {
        // Double tap - left third = -10, right third = +10, middle = fullscreen.
        lastTapRef.current = null;
        toggleOnReleaseRef.current = false;
        const ratio = (x - e.currentTarget.getBoundingClientRect().left) / w;
        if (ratio < 0.35 && !isLive) {
          seekByNow(-SKIP_SECONDS);
          flashSkip(-1);
        } else if (ratio > 0.65 && !isLive) {
          seekByNow(SKIP_SECONDS);
          flashSkip(1);
        } else {
          toggleFullscreen();
        }
        return;
      }
      lastTapRef.current = { t: now, x };
      pointerDownRef.current = true;
      e.currentTarget.setPointerCapture?.(e.pointerId);
      startHold();
      // Single-tap play/pause fires after the double-tap window expires so
      // it doesn't race the skip gesture. A press still held then is decided
      // on release: a hold that engaged double speed is not a tap.
      window.setTimeout(() => {
        if (lastTapRef.current?.t !== now) return;
        if (pointerDownRef.current) toggleOnReleaseRef.current = true;
        else togglePlay();
      }, DOUBLE_TAP_WINDOW_MS);
    },
    [flashSkip, isLive, revealControls, seekByNow, startHold, toggleFullscreen, togglePlay]
  );

  const onSurfacePointerUp = useCallback(() => {
    if (!pointerDownRef.current) return;
    pointerDownRef.current = false;
    const held = endHold();
    const toggle = toggleOnReleaseRef.current;
    toggleOnReleaseRef.current = false;
    if (held) {
      lastTapRef.current = null;
      return;
    }
    if (toggle) togglePlay();
  }, [endHold, togglePlay]);

  // Scroll over the video changes the volume (vertical) or seeks
  // (horizontal); over the seek bar it seeks and over the volume it changes
  // the volume. Other controls ignore it.
  const wheelRef = useRef(createWheelAccumulator());
  const onSurfaceWheel = useCallback(
    (e: ReactWheelEvent<HTMLDivElement>) => {
      if (!e.currentTarget.contains(e.target as Node)) return;
      const target = e.target as HTMLElement;
      const zone: WheelZone | null = target.closest("[data-seekbar]")
        ? "seekbar"
        : target.closest("[data-volume]")
          ? "volume"
          : target.closest("[data-controls]")
            ? null
            : "surface";
      if (!zone) return;
      const steps = wheelRef.current.add(zone, e.deltaX, e.deltaY, e.deltaMode);
      if (steps.volume) setVolWithNotice(getVolume() + steps.volume * WHEEL_VOLUME_STEP);
      if (steps.seek && !isLive) nudgeSeek(steps.seek * WHEEL_SEEK_SECONDS);
      if (steps.volume || steps.seek) revealControls();
    },
    [getVolume, isLive, nudgeSeek, revealControls, setVolWithNotice]
  );

  // -- Derived display values ---------------------------------------------
  const isAtLiveEdge = useCallback(
    (positionSec: number) => {
      if (!isLive) return false;
      if (USE_MPV_ENGINE) return true;
      const hls = hlsRef.current;
      if (hls?.liveSyncPosition != null) {
        return Math.abs(positionSec - hls.liveSyncPosition) < 4;
      }
      const v = videoRef.current;
      if (v && v.seekable.length > 0) {
        const end = v.seekable.end(v.seekable.length - 1);
        return Math.abs(positionSec - end) < 4;
      }
      return true;
    },
    [isLive]
  );

  const loadingVisible =
    !error && (USE_MPV_ENGINE ? !ready || buffering : !resolved || !ready || buffering);
  const bufferHealthPct = Math.min(
    99,
    Math.round((bufferedAheadSec / BUFFER_TARGET_SECONDS) * 100)
  );
  const visibleLoadingPct = USE_MPV_ENGINE
    ? Math.min(99, Math.round(loadingProgress))
    : ready && buffering
      ? Math.max(5, bufferHealthPct)
      : Math.min(99, Math.round(loadingProgress));
  const loadingDetail = USE_MPV_ENGINE
    ? "Opening the provider stream"
    : resolved
      ? playbackDetail(resolved, bufferedAheadSec, ready && buffering)
      : activeRouteOverride
        ? `Retrying with local ${activeRouteOverride.replace("_hls", "").replace("_", " ")}`
        : "Backend is resolving the provider stream";

  // -- Control panels -----------------------------------------------------
  const fileSubtitle = subTracks.find((t) => t.id === subTrackId);
  const audioRows: PanelRow[] = [
    {
      id: "subtitles",
      label: "Subtitles",
      value:
        captionMode !== "off"
          ? CAPTION_MODE_LABEL[captionMode]
          : fileSubtitle
            ? subtitleTrackLabel(fileSubtitle)
            : "Off",
      page: ({ back }) => (
        <CaptionChoices
          mode={captionMode}
          onChange={setCaptionMode}
          onDone={back}
          sourceNote={sourceCaptionNote(sourceCaptions)}
          targetLang={translationTarget}
          onTargetChange={setTranslationTarget}
          translationNote={translatedCaptions.note}
          translationFailed={translatedCaptions.failed}
          onRetryTranslation={translatedCaptions.retry}
          isLive={isLive}
          fileSubtitles={USE_MPV_ENGINE ? subTracks : []}
          fileSubtitleId={subTrackId}
          onFileSubtitle={selectSubtitleTrack}
        />
      ),
    },
  ];
  // Dub languages not yet added to the player (an added dub is one of its
  // tracks, under the same name).
  const dubOffers = dub.languages.filter(
    (l) => !audioTracks.some((t) => t.external && t.title === l.name)
  );
  // Films and episodes always show the AI dub: its languages once set up, else
  // the way to set it up (Settings → Models → AI dub, opened over the player).
  const dubSetupEntry =
    dub.enabled && dub.setup ? dubSetupOption(dub.setup, dub.downloading) : null;
  if (audioTracks.length >= 2 || dubOffers.length > 0 || dubSetupEntry) {
    const current = audioTracks.find((t) => t.id === audioTrackId);
    const dubbing = current?.external ? dubNote(dub.status) : null;
    audioRows.push({
      id: "audio",
      label: "Audio",
      value: current ? trackLabel(current) + (dubbing ? ` · ${dubbing}` : "") : undefined,
      page: ({ back }) => (
        <>
          <PanelOptions
            label="Audio track"
            options={audioTracks.map((t) => ({
              key: String(t.id),
              label: trackLabel(t),
              checked: audioTrackId === t.id,
            }))}
            onSelect={(key) => {
              back();
              selectAudioTrackWithNotice(Number(key));
            }}
          />
          {(dubOffers.length > 0 || dubSetupEntry) && (
            <PanelOptions
              label="AI dub"
              heading="AI dub"
              options={[
                ...dubOffers.map((l) => ({
                  key: `dub:${l.code}`,
                  label: l.name,
                  detail: "In the actors’ voices · made as you watch",
                  checked: false,
                })),
                ...(dubSetupEntry ? [dubSetupEntry] : []),
              ]}
              onSelect={(key) => {
                if (key === "dub:setup") {
                  setPanel(null);
                  requestSettings("ai-dub");
                  return;
                }
                back();
                dub
                  .start(key.slice(4))
                  .then((name) =>
                    showNotice(`Audio: ${name}. The original plays until the dub is ready`)
                  )
                  .catch((e: unknown) => showNotice(`The dub could not start: ${errorMessage(e)}`));
              }}
            />
          )}
        </>
      ),
    });
  }
  audioRows.push({
    id: "style",
    label: "Caption style",
    value: `Size ${Math.round(captionStyleState.style.fontScale * 100)}%`,
    page: () => (
      <CaptionStyleControls style={captionStyleState.style} onChange={captionStyleState.setStyle} />
    ),
  });

  const settingsRows: PanelRow[] = [];
  if (videoTracks.length >= 2) {
    const current = videoTracks.find((t) => t.id === videoTrackId);
    settingsRows.push({
      id: "quality",
      label: "Quality",
      value: current ? trackLabel(current) : "Auto",
      page: ({ back }) => (
        <PanelOptions
          label="Quality"
          options={videoTracks.map((t) => ({
            key: String(t.id),
            label: trackLabel(t),
            checked: videoTrackId === t.id,
          }))}
          onSelect={(key) => {
            selectVideoTrack(Number(key));
            back();
          }}
        />
      ),
    });
  }
  if (isLive) {
    settingsRows.push({
      id: "variant",
      label: "Stream variant",
      value: videoResolution ?? undefined,
      page: () => (
        <LiveVariantOptions
          profileId={profileId}
          media={media}
          measured={videoResolution}
          onChoose={(channel, key) => void variantSwitch.choose(channel, key)}
          error={variantSwitch.error}
        />
      ),
    });
  } else {
    settingsRows.push(
      {
        id: "speed",
        label: "Speed",
        value: Math.abs(speed - 1) < 0.01 ? "Normal" : `${speed}×`,
        page: ({ back }) => (
          <PanelOptions
            label="Playback speed"
            options={SPEED_OPTIONS.map((rate) => ({
              key: String(rate),
              label: rate === 1 ? "Normal" : `${rate}×`,
              checked: Math.abs(speed - rate) < 0.01,
            }))}
            onSelect={(key) => {
              changeSpeedWithNotice(Number(key));
              back();
            }}
          />
        ),
      },
      {
        id: "sync",
        label: "Sync",
        value:
          [
            USE_MPV_ENGINE && audioDelay !== 0 ? `Audio ${formatDelay(audioDelay)}` : null,
            subDelay !== 0 ? `Subtitles ${formatDelay(subDelay)}` : null,
          ]
            .filter(Boolean)
            .join(" · ") || "Off",
        page: () => (
          <SyncControls
            audioDelay={USE_MPV_ENGINE ? audioDelay : null}
            onAudioDelay={changeAudioDelay}
            subDelay={subDelay}
            onSubDelay={changeSubDelay}
          />
        ),
      }
    );
  }
  settingsRows.push({
    id: "shortcuts",
    label: "Keyboard shortcuts",
    value: SHORTCUT_HINT.help,
    onActivate: toggleHelp,
  });

  const settingsChanged =
    !isLive &&
    (Math.abs(speed - 1) > 0.01 || subDelay !== 0 || (USE_MPV_ENGINE && audioDelay !== 0));
  // A sub-page whose row went away (a track list shrank) is forgotten, so the
  // row coming back doesn't reopen it on its own.
  const panelRowIds = (panel?.id === "audio" ? audioRows : settingsRows).map((r) => r.id).join();
  useEffect(() => {
    setPanel((p) =>
      p?.page && !panelRowIds.split(",").includes(p.page) ? { ...p, page: null } : p
    );
  }, [panelRowIds]);

  // Captions and the action stack sit above the bar while it shows.
  const bottomInset = useBottomInset(bottomBarRef, controlsVisible && !guideOpen);
  // The action stack steps aside for an open panel and the pointer's seek
  // preview card, which open into the same corner (a keyboard seek keeps it:
  // skipping the intro is often the next key). Captions clear it while it shows.
  const actionsHidden = panel !== null || seekHover;
  const actionsHeight = useBottomInset(actionsRef, !actionsHidden);
  const actionsLift = actionsHeight > 0 ? actionsHeight + 8 : 0;

  // -- Render -------------------------------------------------------------
  return (
    <div
      ref={containerRef}
      data-player-surface
      tabIndex={-1}
      className={cn(
        "nova-native-player-shell fixed inset-0 z-50 flex flex-col select-none",
        USE_MPV_ENGINE && nativeEmbedded ? "bg-transparent" : "bg-background",
        // When controls hide we also hide the cursor.
        !controlsVisible && playing && "cursor-none"
      )}
      onPointerMove={revealControls}
      onFocusCapture={revealControls}
    >
      <div className="flex min-h-0 flex-1">
        <div
          ref={videoRegionRef}
          className="relative min-w-0 flex-1 overflow-hidden"
          style={
            {
              [BOTTOM_INSET_VAR]: `${bottomInset}px`,
              [ACTIONS_LIFT_VAR]: `${actionsLift}px`,
            } as CSSProperties
          }
          onPointerDown={onSurfacePointerDown}
          onPointerUp={onSurfacePointerUp}
          onPointerCancel={onSurfacePointerUp}
          onLostPointerCapture={onSurfacePointerUp}
          onWheel={onSurfaceWheel}
        >
          {USE_MPV_ENGINE ? (
            <NativePlaybackBackdrop
              posterUrl={media.posterUrl}
              title={media.title}
              playing={playing}
              buffering={buffering}
              embedded={nativeEmbedded}
              cover={!hasPainted}
            />
          ) : (
            <video
              ref={videoRef}
              poster={media.posterUrl ?? undefined}
              autoPlay
              playsInline
              preload="auto"
              className="absolute inset-0 h-full w-full bg-black"
            />
          )}

          {/* While a Cast device plays the title. */}
          {cast.phase !== "idle" && (
            <CastScreen
              cast={cast}
              title={media.title}
              subtitle={media.subtitle}
              posterUrl={media.posterUrl}
              isLive={isLive}
              next={remoteNext}
            />
          )}

          {/* The TV remote while AirPlay connects and plays. */}
          {(airplay.engaged || airplay.connecting) && (
            <AirPlayOverlay
              title={media.title}
              subtitle={media.subtitle}
              posterUrl={media.posterUrl}
              isLive={isLive}
              phase={airplay.phase}
              store={airplay.remote}
              next={remoteNext}
              volumeNudge={airplayVolumeNudge}
              onStop={airplay.stop}
              onSetPaused={airplay.setPaused}
              onSeek={airplay.seekTo}
              captions={
                airplay.captionTracks.length > 0
                  ? {
                      tracks: airplay.captionTracks,
                      selected: tvCaptions,
                      onSelect: chooseTvCaptions,
                      look: {
                        textColor: captionStyleState.style.textColor,
                        boxed: captionStyleState.style.background === "box",
                        onChange: changeTvLook,
                      },
                    }
                  : null
              }
            />
          )}

          {/* Caption overlay - Phase 6 source captions. */}
          <ClockedCaptionOverlay
            clock={clock}
            mode={captionMode}
            sourceCues={sourceCues}
            translatedCues={translatedCaptions.cues}
            targetLang={translationTarget}
            sourceLang={sourceCaptions.language}
            captionStyle={captionStyleState.style}
            delaySec={subDelay}
          />

          {/* Caption status banner: model-download prompt, preparing, or error.
            Hidden once cues are streaming (status "streaming" with cues). */}
          {USE_MPV_ENGINE &&
            !isLive &&
            captionMode !== "off" &&
            (!resumeSettled || !audioStartup.settled) && (
              <p
                role="status"
                className="pointer-events-none absolute left-4 top-4 z-20 rounded-md bg-black/65 px-3 py-2 text-sm text-white"
              >
                Preparing captions — confirming playback position and audio…
              </p>
            )}
          {audioStartup.note && (
            <p
              role="status"
              className="pointer-events-none absolute inset-x-0 bottom-[30%] z-10 px-6 text-center text-sm text-white/80"
            >
              {audioStartup.note}
            </p>
          )}
          {captionMode !== "off" &&
            sourceCaptions.status !== "idle" &&
            sourceCaptions.status !== "complete" &&
            !(sourceCaptions.status === "streaming" && sourceCues.length > 0) && (
              <div className="absolute inset-x-0 bottom-[22%] z-10 flex justify-center px-6">
                <div
                  className={cn(
                    "flex items-center gap-4 rounded-[10px] bg-black/60 px-4 py-1 text-sm text-white/90",
                    "backdrop-blur-sm"
                  )}
                >
                  {sourceCaptions.status === "needsModel" ? (
                    <>
                      <span>Captions need a one-time model download (~500MB)</span>
                      <button
                        type="button"
                        onClick={sourceCaptions.downloadModel}
                        className="og-action is-accent is-small"
                      >
                        Download
                      </button>
                    </>
                  ) : sourceCaptions.status === "failed" ? (
                    <>
                      <span className="text-rose-300">
                        Captions failed{sourceCaptions.error ? `: ${sourceCaptions.error}` : ""}
                      </span>
                      <button
                        type="button"
                        onClick={sourceCaptions.retry}
                        className="og-action is-small"
                      >
                        Retry
                      </button>
                    </>
                  ) : (
                    <span>
                      Preparing captions — {sourceCaptionNote(sourceCaptions) ?? "working…"}
                    </span>
                  )}
                </div>
              </div>
            )}

          {(captionMode === "translation" || captionMode === "dual") && translatedCaptions.note && (
            <div
              role="status"
              className="pointer-events-none absolute inset-x-0 bottom-[6%] z-10 px-6 text-center text-xs text-white/70"
            >
              {translatedCaptions.note}
            </div>
          )}

          <PlayerNotice notice={notice.notice} />
          {channelError?.key === mediaKey && (
            <ChannelSwitchError
              message={channelError.message}
              onDismiss={() => setChannelError(null)}
            />
          )}
          <PlayerActions hidden={actionsHidden} stackRef={actionsRef}>
            {!isLive && (
              <SkipChapterButton
                key={`skip:${mediaKey}`}
                clock={clock}
                chapters={chapters}
                controlsVisible={controlsVisible}
                onSkip={seekToNow}
              />
            )}
            {media.kind === "episode" && playNextEpisode && (
              <UpNextCard
                key={`up-next:${mediaKey}`}
                clock={clock}
                chapters={chapters}
                next={nextEpisode}
                onPlay={playNextEpisode}
                resetKey={mediaKey}
              />
            )}
          </PlayerActions>
          {guideOpen && guideAvailable && sourceId != null && onPlayMedia && (
            <PlayerGuide
              profileId={profileId}
              sourceId={sourceId}
              media={media}
              onPlay={onPlayMedia}
              onError={(message) => setChannelError({ key: mediaKey, message })}
              onClose={closeGuide}
            />
          )}
          <PlayerShortcutsSheet open={helpOpen} isLive={isLive} onClose={closeHelp} />

          {/* Skip indicator (+-10s) */}
          {skipIndicator && (
            <div
              key={skipIndicator.key}
              className={cn(
                "pointer-events-none absolute top-1/2 -translate-y-1/2 flex h-24 w-24 items-center justify-center text-white [filter:drop-shadow(0_2px_12px_rgba(0,0,0,0.7))]",
                "animate-[skip-pop_500ms_ease-out_forwards]",
                skipIndicator.dir < 0 ? "left-[18%]" : "right-[18%]"
              )}
            >
              {skipIndicator.dir < 0 ? (
                <SkipBack className="h-9 w-9" />
              ) : (
                <SkipForward className="h-9 w-9" />
              )}
            </div>
          )}

          {/* Startup / buffering banner */}
          {loadingVisible && (
            <LoadingBanner
              percent={visibleLoadingPct}
              title={
                USE_MPV_ENGINE
                  ? (recoveryNote ?? nativeLoadingTitle(loadingPhase))
                  : loadingTitle(loadingPhase, resolved)
              }
              detail={loadingDetail}
            />
          )}

          {/* Center play button when paused (gives the empty state weight) */}
          {!playing && ready && !buffering && !error && (
            <button
              data-controls
              onClick={togglePlay}
              className="player-center-play"
              aria-label="Play"
            >
              <Play />
            </button>
          )}

          {/* A stream that failed: what happened, why, and what to do. */}
          {error && <PlaybackErrorView message={error} onRetry={retryPlayback} onClose={onClose} />}

          {/* Top chrome: gradient + title + close (also the window drag handle) */}
          <div
            data-controls
            data-tauri-drag-region
            className={cn(
              "absolute inset-x-0 top-0 z-10 flex items-start justify-between gap-4 px-6 pt-5 pb-12",
              "bg-gradient-to-b from-black/85 via-black/40 to-transparent",
              "transition-opacity duration-200",
              controlsVisible ? "opacity-100" : "opacity-0 pointer-events-none"
            )}
          >
            <div className="min-w-0 flex-1">
              <p className="player-eyebrow">
                {isLive ? "Live TV" : media.kind === "episode" ? "Series" : "Movie"}
              </p>
              <p className="player-title">{media.title}</p>
              {media.subtitle && <p className="player-subtitle">{media.subtitle}</p>}
              {isLive && (
                <GuideSummary
                  guide={guide}
                  tone="overlay"
                  className="mt-2 max-w-md drop-shadow-md"
                />
              )}
            </div>
            <PlayerDownloads onOpen={() => setPanel(null)} />
            {USE_MPV_ENGINE && !airplay.engaged && <CastButton cast={cast} />}
            {USE_MPV_ENGINE && cast.phase === "idle" && (
              <AirPlayButton
                engaged={airplay.engaged}
                onOpen={airplay.openPicker}
                error={airplay.error}
                onClearError={airplay.clearError}
              />
            )}
            <button
              ref={companionTriggerRef}
              type="button"
              aria-label="Nova companion"
              aria-expanded={companionOpen}
              onClick={() => setCompanionTab(companionOpen ? null : "now")}
              className="player-companion"
            >
              <Sparkles className="h-4 w-4" strokeWidth={1.5} /> Nova
            </button>
            <button onClick={onClose} className="player-round is-framed" aria-label="Close player">
              <X className="h-5 w-5" />
            </button>
          </div>

          {/* Bottom chrome: scrubber + controls row */}
          <div
            ref={bottomBarRef}
            data-controls
            className={cn(
              "absolute inset-x-0 bottom-0 z-10 px-6 pt-12 pb-4",
              "bg-gradient-to-t from-black/90 via-black/55 to-transparent",
              "transition-opacity duration-200",
              // The guide sheet takes this space while it's open.
              controlsVisible && !guideOpen ? "opacity-100" : "opacity-0 pointer-events-none"
            )}
          >
            {isLive ? (
              <LiveBar clock={clock} isAtLiveEdge={isAtLiveEdge} onJumpToLive={seekToLiveEdge} />
            ) : (
              <div
                onPointerEnter={() => setSeekHover(true)}
                onPointerLeave={() => setSeekHover(false)}
              >
                <ThumbnailSeekBar
                  profileId={profileId}
                  mediaKind={media.kind}
                  mediaId={media.id}
                  ready={ready}
                  clock={clock}
                  previewSec={seekPreview.target}
                  chapters={chapters}
                  onSeek={seekToNow}
                />
              </div>
            )}

            <div className="mt-3 flex flex-wrap items-center gap-2 text-white">
              <IconButton
                onClick={togglePlay}
                label={playing ? "Pause" : "Play"}
                shortcut={SHORTCUT_HINT.playPause}
                primary
              >
                {playing ? <Pause /> : <Play />}
              </IconButton>

              {!isLive && (
                <>
                  <IconButton
                    onClick={() => seekByNow(-SKIP_SECONDS)}
                    label="Back 10 seconds"
                    shortcut={SHORTCUT_HINT.skipBack}
                  >
                    <SkipBack className="h-5 w-5" />
                  </IconButton>
                  <IconButton
                    onClick={() => seekByNow(SKIP_SECONDS)}
                    label="Forward 10 seconds"
                    shortcut={SHORTCUT_HINT.skipForward}
                  >
                    <SkipForward className="h-5 w-5" />
                  </IconButton>
                </>
              )}

              <VolumeControl
                volume={volume}
                muted={muted}
                onToggleMute={toggleMuteWithNotice}
                available={controlsVisible}
                onChange={setVol}
              />

              {/* Live state is the live bar's badge ("Live" / "Go live"). */}
              {!isLive && (
                <div className="text-xs tabular-nums text-white/85">
                  <PlaybackTimeLabel clock={clock} previewSec={seekPreview.target} />
                </div>
              )}

              <div className="flex-1" />

              {guideAvailable && (
                <IconButton
                  onClick={toggleGuide}
                  label={guideOpen ? "Hide guide" : "Guide"}
                  shortcut={SHORTCUT_HINT.guide}
                  active={guideOpen}
                >
                  <LayoutList className="h-5 w-5" />
                </IconButton>
              )}

              {/* Episodes: cinema mode shows the episode browser under the video. */}
              {media.kind === "episode" && onPlayMedia && (
                <IconButton
                  onClick={() => setCinema((v) => !v)}
                  label={cinema ? "Hide episodes" : "Episodes"}
                  shortcut={SHORTCUT_HINT.cinema}
                  active={cinema}
                >
                  <ListVideo className="h-5 w-5" />
                </IconButton>
              )}

              <PlayerPanel
                label="Audio & subtitles"
                icon={<Captions className="h-5 w-5" />}
                shortcut={SHORTCUT_HINT.captionsMenu}
                rows={audioRows}
                open={panel?.id === "audio"}
                page={panel?.id === "audio" ? panel.page : null}
                onOpenChange={(o) => setPanel(o ? { id: "audio", page: null } : null)}
                onPage={(page) => setPanel({ id: "audio", page })}
                active={captionMode !== "off" || subTrackId != null}
              />

              <PlayerPanel
                label="Settings"
                icon={<Settings2 className="h-5 w-5" />}
                rows={settingsRows}
                active={settingsChanged}
                open={panel?.id === "settings"}
                page={panel?.id === "settings" ? panel.page : null}
                onOpenChange={(o) => setPanel(o ? { id: "settings", page: null } : null)}
                onPage={(page) => setPanel({ id: "settings", page })}
              />

              <IconButton
                onClick={() => setCinema((v) => !v)}
                label={cinema ? "Exit cinema mode" : "Cinema mode"}
                shortcut={SHORTCUT_HINT.cinema}
                active={cinema}
              >
                <Clapperboard className="h-5 w-5" />
              </IconButton>

              {pipSupported && (
                <IconButton
                  onClick={togglePip}
                  label="Picture in Picture"
                  shortcut={SHORTCUT_HINT.pip}
                  active={pipActive}
                >
                  <PictureInPicture className="h-5 w-5" />
                </IconButton>
              )}
              <IconButton
                onClick={toggleFullscreen}
                label={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
                shortcut={SHORTCUT_HINT.fullscreen}
              >
                {isFullscreen ? <Minimize className="h-5 w-5" /> : <Maximize className="h-5 w-5" />}
              </IconButton>
            </div>
          </div>
        </div>

        <ClockedCompanion
          clock={clock}
          key={mediaKey}
          tab={companionTab}
          onTab={setCompanionTab}
          onClose={closeCompanion}
          profileId={profileId}
          media={media}
          audioTrackIndex={selectedAudioTrack.index}
          sourceCues={sourceCues}
          captionNote={sourceCaptionNote(sourceCaptions)}
          onSeek={seekTo}
          onEnableCaptions={() => setCaptionMode("source")}
          onBrowse={() => {
            setCompanionTab(null);
            setCinema(true);
          }}
        />
      </div>

      {cinema && (
        <CinemaPanel
          media={media}
          isLive={isLive}
          profileId={profileId}
          sourceId={sourceId ?? null}
          currentMediaId={media.id}
          onSelectMedia={(m) => onPlayMedia?.(m)}
        />
      )}

      <style>{`
        @keyframes skip-pop {
          0%   { opacity: 0; transform: translateY(-50%) scale(0.7); }
          25%  { opacity: 1; transform: translateY(-50%) scale(1.05); }
          100% { opacity: 0; transform: translateY(-50%) scale(1); }
        }
        @keyframes nova-notice-in {
          from { opacity: 0; transform: translateY(-6px); }
          to   { opacity: 1; transform: translateY(0); }
        }
        @keyframes nova-notice-out {
          from { opacity: 1; transform: translateY(0); }
          to   { opacity: 0; transform: translateY(-4px); }
        }
        @media (prefers-reduced-motion: reduce) {
          [class*="nova-notice-"] { animation-duration: 1ms !important; }
        }
      `}</style>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Clock subscribers
// ---------------------------------------------------------------------------

/// Captions follow the playhead, so the overlay subscribes to the clock itself.
function ClockedCaptionOverlay({
  clock,
  delaySec = 0,
  ...props
}: Omit<ComponentProps<typeof CaptionOverlay>, "currentTime"> & {
  clock: PlaybackClock;
  /// Subtitle offset: positive shows each caption later.
  delaySec?: number;
}) {
  const currentTime = usePlaybackClock(clock, (t) => t.positionSec) - delaySec;
  return <CaptionOverlay {...props} currentTime={currentTime} />;
}

/// The companion reads the playhead only while it is open; closed it renders
/// nothing but must stay mounted to keep the session's saved moments.
function ClockedCompanion({
  clock,
  ...props
}: Omit<ComponentProps<typeof PlayerCompanion>, "currentTime"> & { clock: PlaybackClock }) {
  const currentTime = usePlaybackClock(clock, (t) => t.positionSec, {
    enabled: props.tab !== null,
    fallback: 0,
  });
  return <PlayerCompanion {...props} currentTime={currentTime} />;
}

/// The audio menu's AI dub entry while a part is missing: it opens Settings →
/// Models at the AI dub. `null` when nothing is missing (its languages show).
function dubSetupOption(
  setup: DubSetupStatus,
  downloading: DownloadItem | undefined
): { key: string; label: string; detail: string; checked: boolean } | null {
  const key = "dub:setup";
  if (setup.state === "unavailable")
    return {
      key,
      label: setup.volume ? `Connect “${setup.volume}”` : "Dub folder not found",
      detail: "The AI dub lives there · Open settings",
      checked: false,
    };
  if (downloading) {
    const total = downloading.totalBytes;
    const percent =
      total && total > 0
        ? Math.min(100, Math.round((downloading.downloadedBytes / total) * 100))
        : null;
    return {
      key,
      label:
        downloading.state === "queued"
          ? `${downloading.name} · waiting`
          : `${downloading.name} · ${percent != null ? `${percent}%` : "downloading"}`,
      detail: "Open settings to follow it",
      checked: false,
    };
  }
  const missingVoices = setup.parts.filter((p) => p.id.startsWith("voice-") && !p.installed);
  const anyVoice = setup.parts.some((p) => p.id.startsWith("voice-") && p.installed);
  switch (setup.state) {
    case "notInstalled":
      return {
        key,
        label: "Set up AI dub",
        detail: "French, Arabic, English in the actors’ voices",
        checked: false,
      };
    case "incomplete":
      return {
        key,
        label: "Finish setting up",
        detail: "The AI dub core is missing · Open settings",
        checked: false,
      };
    case "ready":
      if (!anyVoice)
        return {
          key,
          label: "Add a voice",
          detail: "Pick French and Arabic, English or both · Open settings",
          checked: false,
        };
      if (missingVoices.length > 0)
        return {
          key,
          label: "More languages",
          detail: `Add ${missingVoices.map((p) => p.name).join(", ")} · Open settings`,
          checked: false,
        };
      return null;
  }
}
