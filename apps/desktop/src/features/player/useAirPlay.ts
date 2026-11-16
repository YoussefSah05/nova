//! AirPlay hand-off.
//!
//! The local engine is libmpv, which can't AirPlay; a separate AVFoundation
//! player plays the title on the TV (it fetches a LAN link to Nova's proxy).
//! This hook owns the player's side of the hand-off:
//!
//! - **Prepare while choosing.** Clicking the AirPlay button opens the system
//!   device list and, at the same time, loads the title paused and muted in
//!   the AirPlay player (`autoplay: false`). Picking a TV then switches a
//!   ready item instead of starting from nothing, which is what made the TV
//!   take ~6 s. Local playback keeps running meanwhile.
//! - **Take over on the route.** As soon as AVFoundation reports the external
//!   route (`status.engaged`), local playback pauses, the AirPlay player jumps
//!   to where local playback is, unmutes and plays.
//! - **Nothing picked.** If the route hasn't appeared shortly after the list
//!   closes, the prepared player is started muted (a route can need a playing
//!   item); if it then plays on the Mac instead, or nothing happens for a
//!   while, it's released quietly. Local playback was never interrupted.
//! - **Ending.** Stop, the TV going away, or an error hands back to local
//!   playback at the TV's position. A new title while on AirPlay (next
//!   episode, another channel) plays on the same TV.
//! - **Control.** The TV's state lives in a `RemoteStore`, so its reports
//!   re-render only the remote screen. Play/pause and seeks are explicit
//!   (`airplay_set_paused`, `airplay_seek_absolute`) and show at once; the
//!   store reconciles them with what the TV then reports. The TV's volume
//!   isn't offered: during AirPlay video the TV plays the stream itself and
//!   AVFoundation has no API to set its volume (`AVPlayer.volume` only
//!   scales the player's own output); the TV's remote controls it.
//! - The system device list is opened from the player's own button
//!   (`airplay_open_picker`); if it can't be (`airplay:picker-unavailable`),
//!   the native picker shows over the button for a direct click.

import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { createRemoteStore, createSeekSender, type RemoteReport } from "./remoteStore";
import { invokeSession } from "./sessionCommands";

export interface AirPlayStatus {
  available: boolean;
  engaged: boolean;
  active: boolean;
  playingLocally: boolean;
  buffering: boolean;
  /// A seek is on its way to the TV (positionSec is its target meanwhile).
  seeking: boolean;
  positionSec: number;
  durationSec: number | null;
  paused: boolean;
  volume: number;
  muted: boolean;
  error: string | null;
}

interface UseAirPlayArgs {
  enabled: boolean;
  profileId: string;
  mediaKind: "live" | "vod" | "episode";
  mediaId: number;
  /// Shown on the TV and in Control Center while AirPlay plays.
  title: string;
  /// The local position (seconds) now.
  getPosition: () => number;
  /// The current title's length (seconds), when the local player knows it.
  getDuration?: () => number | null;
  /// Whether local playback is running now.
  getPlaying: () => boolean;
  /// The audio track the viewer chose (index among the title's audio
  /// tracks); the TV plays it, and its captions follow it.
  getAudioTrack?: () => number | null;
  /// The caption track the TV should show (`source` or a language code),
  /// or null for none.
  getCaptions?: () => string | null;
  /// Pause local playback: the TV took over.
  onEngage: () => void;
  /// Resume local playback at `positionSec`: AirPlay ended.
  onDisengage: (positionSec: number, wasPlaying: boolean) => void;
}

/// idle → preparing (list open, title loading paused) → checking (list
/// closed, waiting for the route) → starting (started muted, still waiting)
/// → engaged. Any step before engaged can end quietly back at idle.
export type AirPlayPhase = "idle" | "preparing" | "checking" | "starting" | "engaged";

/// After the list closes, how long the route gets to appear for the prepared
/// item before it's started muted.
export const ROUTE_CHECK_MS = 2_500;
/// The longest wait after that for a TV to take the started item.
export const START_TIMEOUT_MS = 20_000;
/// Polls (≈0.4 s apart) of the item playing on the Mac, not a TV, before
/// deciding nothing was picked (about 4 s).
const LOCAL_POLLS_TO_GIVE_UP = 10;
/// How long the native picker stays clickable when it couldn't be opened
/// from code.
export const PICKER_FALLBACK_MS = 8_000;

/// The remote screen's view of an AirPlay status.
export function airPlayReport(s: AirPlayStatus): RemoteReport {
  return {
    positionSec: s.positionSec,
    durationSec: s.durationSec,
    paused: s.paused,
    buffering: s.buffering,
    seeking: s.seeking,
    loading: false,
    volume: null,
    muted: null,
  };
}

/// A caption track on the TV: `source` (the original) or a language code.
export type AirPlayCaptionTrack = { id: string; name: string };

/// The TV caption track for the player's caption choice: the original for
/// source captions, the target language for translations (the original when
/// the TV has no track for it, as for the film's own language).
export function tvCaptionTrack(
  mode: "off" | "source" | "translation" | "dual",
  target: string,
  tracks: AirPlayCaptionTrack[]
): string | null {
  if (mode === "off") return null;
  if (mode !== "source" && tracks.some((t) => t.id === target)) return target;
  return "source";
}

export function useAirPlay({
  enabled,
  profileId,
  mediaKind,
  mediaId,
  title,
  getPosition,
  getDuration,
  getPlaying,
  getAudioTrack,
  getCaptions,
  onEngage,
  onDisengage,
}: UseAirPlayArgs) {
  const [available, setAvailable] = useState(false);
  const [phase, setPhaseState] = useState<AirPlayPhase>("idle");
  const [store] = useState(createRemoteStore);
  const [seeker] = useState(() =>
    createSeekSender((positionSec) => {
      void invoke("airplay_seek_absolute", { positionSec }).catch(() => undefined);
    })
  );
  const [pickerFallback, setPickerFallback] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /// The caption tracks of the TV's stream, in its order (a film sent as
  /// VOD HLS has them).
  const [captionTracks, setCaptionTracks] = useState<AirPlayCaptionTrack[]>([]);

  const phaseRef = useRef<AirPlayPhase>("idle");
  /// The last status, for reads that shouldn't re-render (stop position).
  const statusRef = useRef<AirPlayStatus | null>(null);
  const generationRef = useRef(0);
  const tokenRef = useRef<string | null>(null);
  const prevEngagedRef = useRef(false);
  const resumeRef = useRef<{ position: number; wasPlaying: boolean } | null>(null);
  const timerRef = useRef<number | null>(null);
  const localPollsRef = useRef(0);

  const cbRef = useRef({
    getPosition,
    getDuration,
    getPlaying,
    getAudioTrack,
    getCaptions,
    onEngage,
    onDisengage,
  });
  cbRef.current = {
    getPosition,
    getDuration,
    getPlaying,
    getAudioTrack,
    getCaptions,
    onEngage,
    onDisengage,
  };
  const mediaRef = useRef({ profileId, mediaKind, mediaId, title });
  mediaRef.current = { profileId, mediaKind, mediaId, title };

  const setPhase = useCallback((next: AirPlayPhase) => {
    phaseRef.current = next;
    setPhaseState(next);
  }, []);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  /// Release the AirPlay item and its stream, back to idle. Local playback
  /// is the caller's business.
  const teardown = useCallback(async () => {
    clearTimer();
    generationRef.current += 1;
    setPhase("idle");
    prevEngagedRef.current = false;
    localPollsRef.current = 0;
    resumeRef.current = null;
    seeker.cancel();
    store.reset();
    const token = tokenRef.current;
    tokenRef.current = null;
    setCaptionTracks([]);
    await invokeSession("airplay", "airplay_disengage", { proxyToken: token }).catch(
      () => undefined
    );
  }, [clearTimer, seeker, setPhase, store]);

  /// AirPlay ended after the TV took over: local playback resumes at the
  /// TV's position.
  const handBack = useCallback(
    async (positionSec: number) => {
      const resume = resumeRef.current;
      const position = positionSec > 0 ? positionSec : (resume?.position ?? 0);
      cbRef.current.onDisengage(position, resume?.wasPlaying ?? true);
      await teardown();
    },
    [teardown]
  );

  /// End whatever stage AirPlay is in: hand back if the TV had it,
  /// otherwise just release (local playback was never paused).
  const end = useCallback(
    async (positionSec: number) => {
      if (phaseRef.current === "engaged") await handBack(positionSec);
      else await teardown();
    },
    [handBack, teardown]
  );

  /// Load the current title in the AirPlay player. Resolves to whether this
  /// is still the current attempt. `durationSec` is its length when known
  /// (the backend reads it from the provider otherwise).
  const load = useCallback(
    async (positionSec: number, autoplay: boolean, durationSec: number | null = null) => {
      const generation = ++generationRef.current;
      try {
        const { profileId, mediaKind, mediaId, title } = mediaRef.current;
        const res = (await invokeSession("airplay", "airplay_engage", {
          profileId,
          mediaKind,
          mediaId,
          positionSec,
          title,
          autoplay,
          durationSec,
          audioTrackIndex: cbRef.current.getAudioTrack?.() ?? null,
          captionTrack: cbRef.current.getCaptions?.() ?? null,
        })) as { proxyToken: string; captionTracks?: AirPlayCaptionTrack[] };
        if (generation !== generationRef.current) {
          // Stopped or replaced meanwhile: release this title only.
          await invokeSession("airplay", "airplay_disengage", {
            proxyToken: res.proxyToken,
          }).catch(() => undefined);
          return false;
        }
        tokenRef.current = res.proxyToken;
        setCaptionTracks(res.captionTracks ?? []);
        return true;
      } catch (err) {
        if (generation !== generationRef.current) return false;
        setError(err instanceof Error ? err.message : String(err));
        return false;
      }
    },
    []
  );

  /// The TV has the route: local playback stops and the TV continues from
  /// where local playback is.
  const takeOver = useCallback(
    (s: AirPlayStatus) => {
      clearTimer();
      localPollsRef.current = 0;
      const live = mediaRef.current.mediaKind === "live";
      const position = cbRef.current.getPosition();
      resumeRef.current = {
        position: resumeRef.current?.position ?? position,
        wasPlaying: resumeRef.current?.wasPlaying ?? cbRef.current.getPlaying(),
      };
      cbRef.current.onEngage();
      setPhase("engaged");
      if (!live && position > 0 && Math.abs(position - s.positionSec) > 1) {
        store.askSeek(position);
        void invoke("airplay_seek_absolute", { positionSec: position }).catch(() => undefined);
      }
      void invoke("airplay_set_mute", { muted: false }).catch(() => undefined);
      if (s.paused) {
        store.askPaused(false);
        void invoke("airplay_set_paused", { paused: false }).catch(() => undefined);
      }
    },
    [clearTimer, setPhase, store]
  );

  /// No route yet: start the prepared item muted (some routes need a
  /// playing item), and give a TV a while to take it.
  const startMuted = useCallback(() => {
    if (phaseRef.current !== "checking") return;
    setPhase("starting");
    void invoke("airplay_set_paused", { paused: false }).catch(() => undefined);
    clearTimer();
    timerRef.current = window.setTimeout(() => {
      if (phaseRef.current === "starting") void teardown();
    }, START_TIMEOUT_MS);
  }, [clearTimer, setPhase, teardown]);

  const handleStatus = useCallback(
    (s: AirPlayStatus) => {
      statusRef.current = s;
      setAvailable(s.available);
      const wasEngaged = prevEngagedRef.current;
      prevEngagedRef.current = s.engaged;
      const current = phaseRef.current;
      if (current === "idle") return;
      store.report(airPlayReport(s));

      if (s.error) {
        setError(s.error);
        void end(s.positionSec);
        return;
      }
      if (current !== "engaged" && s.engaged) {
        takeOver(s);
        return;
      }
      if (current === "starting") {
        localPollsRef.current = s.playingLocally ? localPollsRef.current + 1 : 0;
        if (localPollsRef.current >= LOCAL_POLLS_TO_GIVE_UP) {
          // Playing on the Mac: nothing was picked.
          void teardown();
        }
        return;
      }
      if (current === "engaged" && wasEngaged && !s.engaged) {
        // The TV went away (switched off, another source, picked the Mac).
        void handBack(s.positionSec);
      }
    },
    [end, handBack, store, takeOver, teardown]
  );

  /// Open the system device list from `button`, preparing the title meanwhile.
  const openPicker = useCallback(
    (button: HTMLElement) => {
      if (!enabled) return;
      setError(null);
      const r = button.getBoundingClientRect();
      void invoke("airplay_open_picker", {
        rect: { x: r.x, y: r.y, width: r.width, height: r.height },
      }).catch(() => undefined);
      if (phaseRef.current !== "idle") return;
      const position = cbRef.current.getPosition();
      resumeRef.current = { position, wasPlaying: cbRef.current.getPlaying() };
      setPhase("preparing");
      const live = mediaRef.current.mediaKind === "live";
      const duration = live ? null : (cbRef.current.getDuration?.() ?? null);
      void load(live ? 0 : position, false, duration && duration > 0 ? duration : null);
    },
    [enabled, load, setPhase]
  );

  const handlePickerClosed = useCallback(() => {
    if (phaseRef.current !== "preparing") return;
    setPhase("checking");
    clearTimer();
    timerRef.current = window.setTimeout(startMuted, ROUTE_CHECK_MS);
  }, [clearTimer, setPhase, startMuted]);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const statusUnlisten = listen<AirPlayStatus>("airplay:status", (e) => {
      if (!cancelled) handleStatus(e.payload);
    });
    const pickerUnlisten = listen("airplay:picker-closed", () => {
      if (cancelled) return;
      setPickerFallback(false);
      handlePickerClosed();
    });
    const fallbackUnlisten = listen("airplay:picker-unavailable", () => {
      if (!cancelled) setPickerFallback(true);
    });
    return () => {
      cancelled = true;
      void statusUnlisten.then((f) => f()).catch(() => undefined);
      void pickerUnlisten.then((f) => f()).catch(() => undefined);
      void fallbackUnlisten.then((f) => f()).catch(() => undefined);
    };
  }, [enabled, handleStatus, handlePickerClosed]);

  // A new title while on AirPlay goes to the same TV (from its saved
  // position; a channel from live). Anything short of engaged is dropped.
  const firstMediaRef = useRef(true);
  useEffect(() => {
    if (firstMediaRef.current) {
      firstMediaRef.current = false;
      return;
    }
    const current = phaseRef.current;
    if (current === "idle") return;
    if (!enabled || current !== "engaged") {
      void teardown();
      return;
    }
    resumeRef.current = { position: 0, wasPlaying: true };
    void load(mediaKind === "live" ? 0 : -1, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profileId, mediaKind, mediaId, enabled]);

  // The visible fallback picker goes away after a while.
  useEffect(() => {
    if (!pickerFallback) return;
    const timer = window.setTimeout(() => {
      setPickerFallback(false);
      void invoke("airplay_close_picker").catch(() => undefined);
    }, PICKER_FALLBACK_MS);
    return () => window.clearTimeout(timer);
  }, [pickerFallback]);

  // A closed player leaves nothing on the TV or on screen.
  useEffect(() => {
    return () => {
      void invoke("airplay_close_picker").catch(() => undefined);
      if (phaseRef.current !== "idle") void teardown();
    };
  }, [teardown]);

  const stop = useCallback(() => {
    void end(store.get()?.positionSec ?? statusRef.current?.positionSec ?? 0);
  }, [end, store]);

  const setPaused = useCallback(
    (paused: boolean) => {
      store.askPaused(paused);
      void invoke("airplay_set_paused", { paused }).catch(() => undefined);
    },
    [store]
  );

  const togglePause = useCallback(() => {
    setPaused(!(store.get()?.paused ?? false));
  }, [setPaused, store]);

  /// Shown at once; sent to the TV once quick skips stop, or `now`.
  const seekTo = useCallback(
    (positionSec: number, now = false) => {
      const target = Math.max(0, positionSec);
      store.askSeek(target);
      seeker.seek(target, now);
    },
    [seeker, store]
  );

  const clearError = useCallback(() => setError(null), []);

  return {
    available,
    phase,
    engaged: phase === "engaged",
    /// A TV was picked (or may have been) and hasn't taken over yet.
    connecting: phase === "checking" || phase === "starting",
    /// What the TV is doing, for the remote screen and keyboard.
    remote: store,
    captionTracks,
    error,
    clearError,
    openPicker,
    stop,
    setPaused,
    togglePause,
    seekTo,
  };
}
