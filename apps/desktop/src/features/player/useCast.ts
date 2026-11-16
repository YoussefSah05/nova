//! Google Cast hand-off.
//!
//! The TV plays the stream itself (`cast_engage` hands it a link on Nova's
//! proxy); this hook owns the player's side of that:
//!
//! - Discovery starts the first time the Cast button is opened, so macOS's
//!   local-network prompt appears when the user asks to cast, and stops when
//!   the player closes. `cast:devices` keeps the list current.
//! - Connecting pauses local playback straight away (`onEngage`) while the
//!   "Playing on …" screen says the TV is loading; if the TV can't play it,
//!   local playback resumes where it was. Stopping, or the TV going away or
//!   finishing, resumes locally at the TV's position (`onDisengage`).
//! - Changing the title while casting (next episode, another channel) plays
//!   the new one on the same TV.

import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import type { CastDeviceInfo } from "@/types/generated/CastDeviceInfo";
import type { CastEngageResult } from "@/types/generated/CastEngageResult";
import type { CastStatus } from "@/types/generated/CastStatus";
import { errorMessage } from "./playerFormat";
import { createRemoteStore, createSeekSender, type RemoteReport } from "./remoteStore";
import { invokeSession } from "./sessionCommands";

export type CastPhase = "idle" | "connecting" | "connected";

interface UseCastArgs {
  enabled: boolean;
  profileId: string;
  mediaKind: "live" | "vod" | "episode";
  mediaId: number;
  title: string;
  subtitle?: string | null;
  /// The local position (seconds) when casting starts.
  getPosition: () => number;
  /// Whether local playback is running when casting starts.
  getPlaying: () => boolean;
  /// The video codec local playback decoded (the TV may need H.264).
  getVideoCodec: () => string | null;
  /// Pause local playback: the TV is taking over.
  onEngage: () => void;
  /// Resume local playback at `positionSec`: casting ended.
  onDisengage: (positionSec: number, wasPlaying: boolean) => void;
}

/// The remote screen's view of a Cast status.
export function castReport(s: CastStatus): RemoteReport {
  return {
    positionSec: s.positionSec,
    durationSec: s.durationSec,
    paused: s.state === "paused",
    buffering: s.state === "buffering",
    seeking: false,
    loading: s.state === "loading" || s.state === "idle",
    volume: s.volume,
    muted: s.muted,
  };
}

export function useCast({
  enabled,
  profileId,
  mediaKind,
  mediaId,
  title,
  subtitle,
  getPosition,
  getPlaying,
  getVideoCodec,
  onEngage,
  onDisengage,
}: UseCastArgs) {
  const [devices, setDevices] = useState<CastDeviceInfo[]>([]);
  const [searching, setSearching] = useState(false);
  const [phase, setPhase] = useState<CastPhase>("idle");
  const [deviceName, setDeviceName] = useState<string | null>(null);
  // The TV's state for the remote screen; reports don't re-render the player.
  const [store] = useState(createRemoteStore);
  const [seeker] = useState(() =>
    createSeekSender((positionSec) => {
      void invoke("cast_seek_absolute", { positionSec }).catch(() => undefined);
    })
  );
  const [error, setError] = useState<string | null>(null);

  const phaseRef = useRef<CastPhase>("idle");
  const generationRef = useRef(0);
  const tokenRef = useRef<string | null>(null);
  const deviceIdRef = useRef<string | null>(null);
  const resumeRef = useRef<{ position: number; wasPlaying: boolean } | null>(null);
  const discoveringRef = useRef(false);
  const statusRef = useRef<CastStatus | null>(null);

  const cbRef = useRef({ getPosition, getPlaying, getVideoCodec, onEngage, onDisengage });
  cbRef.current = { getPosition, getPlaying, getVideoCodec, onEngage, onDisengage };
  const mediaRef = useRef({ profileId, mediaKind, mediaId, title, subtitle });
  mediaRef.current = { profileId, mediaKind, mediaId, title, subtitle };

  const setPhaseBoth = useCallback((next: CastPhase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  /// Release the cast and reset to idle (local playback is the caller's).
  const teardown = useCallback(async () => {
    generationRef.current += 1;
    setPhaseBoth("idle");
    const token = tokenRef.current;
    tokenRef.current = null;
    deviceIdRef.current = null;
    resumeRef.current = null;
    statusRef.current = null;
    setDeviceName(null);
    seeker.cancel();
    store.reset();
    await invokeSession("cast", "cast_disengage", { proxyToken: token }).catch(() => undefined);
  }, [seeker, setPhaseBoth, store]);

  /// Back to local playback at the TV's position, then release the cast.
  /// `play` overrides whether local playback runs (not after the TV
  /// finished the title).
  const handBack = useCallback(
    async (positionSec: number, play?: boolean) => {
      const resume = resumeRef.current;
      const position = positionSec > 0 ? positionSec : (resume?.position ?? 0);
      cbRef.current.onDisengage(position, play ?? resume?.wasPlaying ?? true);
      await teardown();
    },
    [teardown]
  );

  const connect = useCallback(
    async (deviceId: string, positionSec?: number) => {
      if (!enabled) return;
      const generation = ++generationRef.current;
      // Only a cast from local playback records where local playback was;
      // a re-connect (new title, or while connecting) keeps that.
      if (phaseRef.current === "idle") {
        resumeRef.current = {
          position: cbRef.current.getPosition(),
          wasPlaying: cbRef.current.getPlaying(),
        };
      }
      const position = positionSec ?? resumeRef.current?.position ?? 0;
      deviceIdRef.current = deviceId;
      statusRef.current = null;
      setError(null);
      setPhaseBoth("connecting");
      cbRef.current.onEngage();
      try {
        const { profileId, mediaKind, mediaId, title, subtitle } = mediaRef.current;
        const result = (await invokeSession("cast", "cast_engage", {
          profileId,
          mediaKind,
          mediaId,
          deviceId,
          positionSec: position,
          title,
          subtitle: subtitle ?? null,
          sourceVideoCodec: cbRef.current.getVideoCodec(),
        })) as CastEngageResult;
        if (generation !== generationRef.current) {
          // Stopped or replaced while connecting: release what this made,
          // in order with the other cast commands.
          await invokeSession("cast", "cast_disengage", { proxyToken: result.proxyToken }).catch(
            () => undefined
          );
          return;
        }
        tokenRef.current = result.proxyToken;
        setDeviceName(result.deviceName);
        setPhaseBoth("connected");
        // The TV may already have ended it (reported while connecting).
        // (Set by status events during the await above.)
        const early = statusRef.current as CastStatus | null;
        if (early && !early.connected) {
          if (early.error) setError(early.error);
          await handBack(early.positionSec, early.finished ? false : undefined);
        }
      } catch (err) {
        if (generation !== generationRef.current) return;
        setError(errorMessage(err));
        // Play locally again: where it was, or (a new title that didn't
        // reach the TV) from its start.
        await handBack(0);
      }
    },
    [enabled, handBack, setPhaseBoth]
  );

  const handleStatus = useCallback(
    (next: CastStatus) => {
      if (phaseRef.current === "idle") return;
      statusRef.current = next;
      store.report(castReport(next));
      if (phaseRef.current === "connected" && !next.connected) {
        if (next.error) setError(next.error);
        // Finished on the TV: local playback goes to the end, paused.
        void handBack(next.positionSec, next.finished ? false : undefined);
      }
    },
    [handBack, store]
  );

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const devicesUnlisten = listen<CastDeviceInfo[]>("cast:devices", (e) => {
      if (!cancelled) setDevices(e.payload);
    });
    const statusUnlisten = listen<CastStatus>("cast:status", (e) => {
      if (!cancelled) handleStatus(e.payload);
    });
    return () => {
      cancelled = true;
      void devicesUnlisten.then((f) => f()).catch(() => undefined);
      void statusUnlisten.then((f) => f()).catch(() => undefined);
    };
  }, [enabled, handleStatus]);

  /// Look for devices (from the first open of the Cast button on).
  const startDiscovery = useCallback(() => {
    if (!enabled || discoveringRef.current) return;
    discoveringRef.current = true;
    setSearching(true);
    void invoke("cast_discovery", { active: true }).catch(() => undefined);
    void invoke<CastDeviceInfo[]>("cast_devices")
      .then((list) => {
        if (Array.isArray(list)) setDevices(list);
      })
      .catch(() => undefined);
  }, [enabled]);

  // Stop looking when the player closes.
  useEffect(() => {
    return () => {
      if (discoveringRef.current) {
        discoveringRef.current = false;
        void invoke("cast_discovery", { active: false }).catch(() => undefined);
      }
    };
  }, []);

  // A new title while casting goes to the same TV, from its saved position
  // (`-1`); a live channel starts at the edge.
  const firstMediaRef = useRef(true);
  useEffect(() => {
    if (firstMediaRef.current) {
      firstMediaRef.current = false;
      return;
    }
    const device = deviceIdRef.current;
    if (phaseRef.current === "idle" || !device) return;
    resumeRef.current = { position: 0, wasPlaying: true };
    void connect(device, mediaKind === "live" ? 0 : -1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profileId, mediaKind, mediaId]);

  // A closed player leaves nothing on the TV.
  useEffect(() => {
    return () => {
      if (phaseRef.current !== "idle") void teardown();
    };
  }, [teardown]);

  const stop = useCallback(() => {
    void handBack(statusRef.current?.positionSec ?? 0);
  }, [handBack]);

  const setPaused = useCallback(
    (paused: boolean) => {
      store.askPaused(paused);
      void invoke("cast_set_paused", { paused }).catch(() => undefined);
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

  const setVolume = useCallback(
    (volume: number) => {
      const level = Math.min(1, Math.max(0, volume));
      store.askVolume(level);
      void invoke("cast_set_volume", { volume: level }).catch(() => undefined);
    },
    [store]
  );

  const toggleMute = useCallback(() => {
    const muted = !(store.get()?.muted ?? false);
    store.askMuted(muted);
    void invoke("cast_set_mute", { muted }).catch(() => undefined);
  }, [store]);

  const clearError = useCallback(() => setError(null), []);

  return {
    devices,
    searching,
    startDiscovery,
    phase,
    deviceName,
    /// What the TV is doing, for the remote screen and keyboard.
    remote: store,
    error,
    clearError,
    connect,
    stop,
    setPaused,
    togglePause,
    seekTo,
    setVolume,
    toggleMute,
  };
}

export type CastController = ReturnType<typeof useCast>;
