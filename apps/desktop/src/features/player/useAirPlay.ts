//! AirPlay handoff hook.
//!
//! The local engine is libmpv (renders into a `CAOpenGLLayer`, which cannot
//! AirPlay). When the user picks an AirPlay device through the native
//! `AVRoutePickerView` overlay, the backend `AVPlayer` engine takes over and
//! streams the proxy HLS URL to the device. This hook owns the frontend side
//! of that handoff:
//!
//! - Listens for `airplay:status` (engine state) and `airplay:picker-closed`
//!   (user finished with the system picker). On picker close it pauses mpv
//!   (`onEngage`) and calls `airplay_engage`, so the Mac never decodes or
//!   fetches the title twice; once `status.engaged` confirms the route it
//!   unmutes the external player. If the route never activates (cancelled,
//!   or the Mac picked), mpv resumes where it was.
//! - On disconnect (engaged → not engaged) or an explicit Stop it resumes mpv
//!   at the AirPlay position (`onDisengage`).
//! - A new title while on AirPlay (next episode, another channel) plays on
//!   the same Apple TV.
//! - Opens the system AirPlay list from the player's button
//!   (`airplay_open_picker`). The native picker is never left on screen: a
//!   native view draws above the page, so it would double the icon and show
//!   through menus. If it can't be opened from code (`airplay:picker-
//!   unavailable`), it sits visible over the button for a few seconds for a
//!   direct click.

import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { invokeSession } from "./sessionCommands";

export interface AirPlayStatus {
  available: boolean;
  engaged: boolean;
  active: boolean;
  playingLocally: boolean;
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
  /// Read the current mpv position (seconds) at engage time.
  getPosition: () => number;
  /// Read whether mpv is currently playing at engage time.
  getPlaying: () => boolean;
  /// Pause the local mpv session — called once AirPlay actually engages.
  onEngage: () => void;
  /// Resume the local mpv session at `positionSec` — called on disconnect/stop.
  onDisengage: (positionSec: number, wasPlaying: boolean) => void;
}

type EngageState = "idle" | "attempting" | "engaged";

/// The longest wait for `status.engaged` after the picker closes. The Mac
/// reads the start of the title before the TV takes over (6 s on an Apple
/// TV), and the Mac's muted player may start a moment before the TV takes
/// it, so neither is a quick signal. The "Connecting…" screen has Cancel.
export const ENGAGE_TIMEOUT_MS = 30_000;
/// Polls (≈0.8 s apart) of the title playing on the Mac, not the TV, before
/// deciding no AirPlay device took it (about 10 s).
const LOCAL_POLLS_TO_GIVE_UP = 12;
/// How long the native picker stays clickable when it couldn't be opened
/// from code.
export const PICKER_FALLBACK_MS = 8_000;

export function useAirPlay({
  enabled,
  profileId,
  mediaKind,
  mediaId,
  title,
  getPosition,
  getPlaying,
  onEngage,
  onDisengage,
}: UseAirPlayArgs) {
  const [available, setAvailable] = useState(false);
  const [engaged, setEngaged] = useState(false);
  const [status, setStatus] = useState<AirPlayStatus | null>(null);
  const [pickerFallback, setPickerFallback] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /// Between picking a device and the TV taking over.
  const [connecting, setConnecting] = useState(false);

  // Mutable handoff state kept in refs so the event subscription stays stable.
  const engageRef = useRef<EngageState>("idle");
  const generationRef = useRef(0);
  const proxyTokenRef = useRef<string | null>(null);
  const prevEngagedRef = useRef(false);
  const resumeRef = useRef<{ position: number; wasPlaying: boolean } | null>(null);
  const attemptTimerRef = useRef<number | null>(null);
  const localPollsRef = useRef(0);

  // Latest prop callbacks, so handlers don't need them in their dep arrays.
  const cbRef = useRef({ getPosition, getPlaying, onEngage, onDisengage });
  cbRef.current = { getPosition, getPlaying, onEngage, onDisengage };
  const mediaRef = useRef({ profileId, mediaKind, mediaId, title });
  mediaRef.current = { profileId, mediaKind, mediaId, title };

  const clearAttemptTimer = useCallback(() => {
    if (attemptTimerRef.current !== null) {
      window.clearTimeout(attemptTimerRef.current);
      attemptTimerRef.current = null;
    }
  }, []);

  // Release the proxy session + AVPlayer item and reset to idle.
  const teardown = useCallback(async () => {
    clearAttemptTimer();
    generationRef.current += 1;
    engageRef.current = "idle";
    prevEngagedRef.current = false;
    resumeRef.current = null;
    setConnecting(false);
    const token = proxyTokenRef.current;
    proxyTokenRef.current = null;
    setEngaged(false);
    await invokeSession("airplay", "airplay_disengage", { proxyToken: token }).catch(
      () => undefined
    );
  }, [clearAttemptTimer]);

  // Disconnect/stop: hand back to mpv at the external position, then tear down.
  const handBackToMpv = useCallback(
    async (positionSec: number) => {
      const resume = resumeRef.current;
      resumeRef.current = null;
      const pos = positionSec > 0 ? positionSec : (resume?.position ?? 0);
      cbRef.current.onDisengage(pos, resume?.wasPlaying ?? true);
      await teardown();
    },
    [teardown]
  );

  const handleStatus = useCallback(
    (s: AirPlayStatus) => {
      setStatus(s);
      setAvailable(s.available);

      const wasEngaged = prevEngagedRef.current;
      prevEngagedRef.current = s.engaged;

      if (engageRef.current !== "idle" && s.error) {
        // AVFoundation couldn't play the title (on the Mac or the TV):
        // say so and play locally again.
        setError(s.error);
        void handBackToMpv(s.positionSec);
        return;
      }

      // Playing on the Mac while attempting: no device took the title.
      localPollsRef.current =
        engageRef.current === "attempting" && s.playingLocally ? localPollsRef.current + 1 : 0;
      if (localPollsRef.current >= LOCAL_POLLS_TO_GIVE_UP) {
        localPollsRef.current = 0;
        void handBackToMpv(0);
        return;
      }

      if (engageRef.current === "attempting" && s.engaged) {
        // External route activated — complete the handoff (mpv is already
        // paused).
        engageRef.current = "engaged";
        clearAttemptTimer();
        setConnecting(false);
        void invoke("airplay_set_mute", { muted: false }).catch(() => undefined);
        setEngaged(true);
        return;
      }

      if (engageRef.current === "engaged" && wasEngaged && !s.engaged) {
        // Device disconnected while playing — resume locally.
        void handBackToMpv(s.positionSec);
      }
    },
    [clearAttemptTimer, handBackToMpv]
  );

  /// Load the current title on AirPlay from `positionSec` (negative: its
  /// saved position) and wait for the route to take it.
  const engage = useCallback(
    async (positionSec: number) => {
      const generation = ++generationRef.current;
      engageRef.current = "attempting";
      clearAttemptTimer();
      try {
        const { profileId, mediaKind, mediaId, title } = mediaRef.current;
        const res = (await invokeSession("airplay", "airplay_engage", {
          profileId,
          mediaKind,
          mediaId,
          positionSec,
          title,
        })) as { proxyToken: string };
        if (generation !== generationRef.current) {
          // Stopped or replaced meanwhile: release this title only.
          await invokeSession("airplay", "airplay_disengage", {
            proxyToken: res.proxyToken,
          }).catch(() => undefined);
          return;
        }
        proxyTokenRef.current = res.proxyToken;
        // If the route never activates (user cancelled / picked the Mac),
        // play locally again.
        attemptTimerRef.current = window.setTimeout(() => {
          if (engageRef.current === "attempting") void handBackToMpv(0);
        }, ENGAGE_TIMEOUT_MS);
      } catch {
        if (generation === generationRef.current) await handBackToMpv(0);
      }
    },
    [clearAttemptTimer, handBackToMpv]
  );

  const handlePickerClosed = useCallback(async () => {
    if (!enabled || engageRef.current !== "idle") return;
    setError(null);
    const position = cbRef.current.getPosition();
    resumeRef.current = { position, wasPlaying: cbRef.current.getPlaying() };
    // The Mac stops before AirPlay loads the title: one decoder, one
    // connection to the provider.
    cbRef.current.onEngage();
    setConnecting(true);
    await engage(position);
  }, [enabled, engage]);

  // Subscribe once; handlers read mutable state from refs.
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const statusUnlisten = listen<AirPlayStatus>("airplay:status", (e) => {
      if (!cancelled) handleStatus(e.payload);
    });
    const pickerUnlisten = listen("airplay:picker-closed", () => {
      if (cancelled) return;
      setPickerFallback(false);
      void handlePickerClosed();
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

  // A new title while on AirPlay goes to the same Apple TV (from its saved
  // position; a channel from live). The screen stays up meanwhile.
  const firstMediaRef = useRef(true);
  useEffect(() => {
    if (firstMediaRef.current) {
      firstMediaRef.current = false;
      return;
    }
    if (engageRef.current === "idle") return;
    if (!enabled) {
      void teardown();
      return;
    }
    resumeRef.current = { position: 0, wasPlaying: true };
    void engage(mediaKind === "live" ? 0 : -1);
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

  useEffect(() => {
    return () => {
      void invoke("airplay_close_picker").catch(() => undefined);
    };
  }, []);

  /// Open the system AirPlay list, anchored on `button`.
  const openPicker = useCallback(
    (button: HTMLElement) => {
      if (!enabled) return;
      const r = button.getBoundingClientRect();
      void invoke("airplay_open_picker", {
        rect: { x: r.x, y: r.y, width: r.width, height: r.height },
      }).catch(() => undefined);
    },
    [enabled]
  );

  // Tear down on unmount so a closed modal doesn't leave AVPlayer running.
  useEffect(() => {
    return () => {
      if (engageRef.current !== "idle") void teardown();
    };
  }, [teardown]);

  const stop = useCallback(() => {
    void handBackToMpv(status?.positionSec ?? 0);
  }, [handBackToMpv, status]);

  const clearError = useCallback(() => setError(null), []);

  /// Give up connecting: the Mac plays again where it was.
  const cancel = useCallback(() => {
    void handBackToMpv(0);
  }, [handBackToMpv]);

  const togglePause = useCallback(() => {
    void invoke("airplay_toggle_pause").catch(() => undefined);
  }, []);

  const seekTo = useCallback((positionSec: number) => {
    void invoke("airplay_seek_absolute", { positionSec: Math.max(0, positionSec) }).catch(
      () => undefined
    );
  }, []);

  return {
    available,
    engaged,
    connecting,
    status,
    error,
    clearError,
    openPicker,
    stop,
    cancel,
    togglePause,
    seekTo,
  };
}
