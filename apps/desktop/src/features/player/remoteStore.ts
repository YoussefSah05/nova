//! What the TV is doing, for the remote screen (AirPlay and Cast).
//!
//! The TV reports its state a few times a second. Keeping it here, outside
//! React state, means a report re-renders only the components that read it
//! (the remote screen), never the whole player.
//!
//! A press shows its result at once: the store holds the asked-for state
//! (paused, a seek target, a volume) over the TV's reports until the TV
//! reports it too, or for a few seconds at most, after which the TV's own
//! state shows again. So a control never waits on the network to respond,
//! and never shows something the TV didn't do for longer than that.

import { useSyncExternalStore } from "react";

export interface RemoteReport {
  positionSec: number;
  durationSec: number | null;
  paused: boolean;
  /// Waiting for data (rebuffering, or catching up after a seek).
  buffering: boolean;
  /// The TV says a seek is still on its way (AirPlay; Cast reports
  /// buffering instead). `positionSec` is the target meanwhile.
  seeking: boolean;
  /// Getting the title ready (Cast's "loading").
  loading: boolean;
  /// The TV's volume 0–1, or null when the route can't set it.
  volume: number | null;
  muted: boolean | null;
}

/// What the remote screen shows: the TV's report with held asks over it.
export interface RemoteView extends RemoteReport {
  /// Where a seek is going while the TV gets there, else null.
  seekingSec: number | null;
}

/// How long an asked-for state shows without the TV reporting it.
export const INTENT_HOLD_MS = 3_000;
/// A seek can take the TV much longer: a far one on a film waits for the
/// first segment there to be cut from the provider (about 5 s seen).
export const SEEK_HOLD_MS = 15_000;
/// A seek counts as done once the TV reports a time this close to it.
const SEEK_MATCH_SEC = 2;

interface Intent<T> {
  value: T;
  until: number;
}

export interface RemoteStore {
  subscribe: (listener: () => void) => () => void;
  /// The state to show: the TV's report with any held asks over it.
  get: () => RemoteView | null;
  report: (next: RemoteReport) => void;
  askPaused: (paused: boolean) => void;
  askSeek: (positionSec: number) => void;
  askVolume: (volume: number) => void;
  askMuted: (muted: boolean) => void;
  reset: () => void;
}

export function createRemoteStore(now: () => number = Date.now): RemoteStore {
  let truth: RemoteReport | null = null;
  let shown: RemoteView | null = null;
  let paused: Intent<boolean> | null = null;
  let seek: Intent<number> | null = null;
  let volume: Intent<number> | null = null;
  let muted: Intent<boolean> | null = null;
  let expiry: ReturnType<typeof setTimeout> | null = null;
  const listeners = new Set<() => void>();

  const compute = () => {
    const t = now();
    if (paused && t >= paused.until) paused = null;
    if (seek && t >= seek.until) seek = null;
    if (volume && t >= volume.until) volume = null;
    if (muted && t >= muted.until) muted = null;
    if (!truth) {
      shown = null;
      return;
    }
    const isPaused = paused ? paused.value : truth.paused;
    // A held seek stays at its target: the TV isn't playing from there yet.
    const position = seek ? seek.value : truth.positionSec;
    const clamp = (sec: number) => (truth?.durationSec ? Math.min(sec, truth.durationSec) : sec);
    const seekingSec = seek ? seek.value : truth.seeking ? truth.positionSec : null;
    shown = {
      ...truth,
      paused: isPaused,
      positionSec: clamp(position),
      seekingSec: seekingSec === null ? null : clamp(seekingSec),
      volume: volume && truth.volume !== null ? volume.value : truth.volume,
      muted: muted && truth.muted !== null ? muted.value : truth.muted,
    };
  };

  const notify = () => {
    compute();
    // Wake up when the earliest hold runs out, so an ask the TV never
    // confirmed doesn't stay on screen with no report to clear it.
    if (expiry) clearTimeout(expiry);
    expiry = null;
    const ends = [paused, seek, volume, muted]
      .filter((i): i is Intent<never> => i !== null)
      .map((i) => i.until);
    if (ends.length) {
      expiry = setTimeout(notify, Math.max(0, Math.min(...ends) - now()) + 1);
    }
    for (const listener of listeners) listener();
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    get: () => shown,
    report(next) {
      truth = next;
      // The TV has done what was asked: its own reports take over.
      if (paused && next.paused === paused.value) paused = null;
      // A seek is done once the TV plays (or sits paused) from its target.
      if (
        seek &&
        !next.seeking &&
        !next.buffering &&
        !next.loading &&
        Math.abs(next.positionSec - seek.value) <= SEEK_MATCH_SEC
      ) {
        seek = null;
      }
      if (volume && next.volume !== null && Math.abs(next.volume - volume.value) < 0.02) {
        volume = null;
      }
      if (muted && next.muted === muted.value) muted = null;
      notify();
    },
    askPaused(value) {
      paused = { value, until: now() + INTENT_HOLD_MS };
      notify();
    },
    askSeek(value) {
      seek = { value: Math.max(0, value), until: now() + SEEK_HOLD_MS };
      notify();
    },
    askVolume(value) {
      volume = { value: Math.min(1, Math.max(0, value)), until: now() + INTENT_HOLD_MS };
      notify();
    },
    askMuted(value) {
      muted = { value, until: now() + INTENT_HOLD_MS };
      notify();
    },
    reset() {
      truth = null;
      paused = seek = volume = muted = null;
      notify();
    },
  };
}

/// The state to show, re-rendering the caller on each change.
export function useRemoteState(store: RemoteStore): RemoteView | null {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}

/// Quiet time after the last skip before the TV is sent the seek.
export const SEEK_QUIET_MS = 350;

export interface SeekSender {
  /// Seek to `positionSec`: `now` sends at once (a released drag); skips
  /// wait for SEEK_QUIET_MS without another press and send only the last.
  seek: (positionSec: number, now?: boolean) => void;
  cancel: () => void;
}

/// Coalesces quick skips into one seek. Each seek makes a TV stop, refill
/// and restart, so three quick +10 s presses sent one by one jump three
/// times; sent as one they jump once, to the sum. The screen shows every
/// press at once through the store meanwhile.
export function createSeekSender(
  send: (positionSec: number) => void,
  quietMs: number = SEEK_QUIET_MS
): SeekSender {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let target: number | null = null;
  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (target === null) return;
    const sec = target;
    target = null;
    send(sec);
  };
  return {
    seek(positionSec, now = false) {
      target = positionSec;
      if (timer) clearTimeout(timer);
      timer = null;
      if (now) flush();
      else timer = setTimeout(flush, quietMs);
    },
    cancel() {
      if (timer) clearTimeout(timer);
      timer = null;
      target = null;
    },
  };
}
