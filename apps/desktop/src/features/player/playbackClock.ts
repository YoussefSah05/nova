//! Playback position, duration and buffered end, kept outside React state.
//!
//! The native player reports its position many times a second. Holding it in
//! the player modal's state re-rendered the whole player on every report; the
//! clock lets the few components that show time subscribe on their own while
//! everything else reads the latest value only when it needs it.

import { useCallback, useSyncExternalStore } from "react";

export interface PlaybackTime {
  positionSec: number;
  durationSec: number;
  bufferedEndSec: number;
}

export interface PlaybackClock {
  get(): PlaybackTime;
  /// Merge `next` into the current values; listeners run only on a change.
  set(next: Partial<PlaybackTime>): void;
  subscribe(listener: () => void): () => void;
}

const ZERO: PlaybackTime = { positionSec: 0, durationSec: 0, bufferedEndSec: 0 };

export function createPlaybackClock(initial: Partial<PlaybackTime> = {}): PlaybackClock {
  let current: PlaybackTime = { ...ZERO, ...initial };
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set(next) {
      const merged = { ...current, ...next };
      if (
        merged.positionSec === current.positionSec &&
        merged.durationSec === current.durationSec &&
        merged.bufferedEndSec === current.bufferedEndSec
      )
        return;
      current = merged;
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

const noopSubscribe = () => () => undefined;

/// Subscribe to one derived value of the clock. The component re-renders only
/// when `select` returns a different value, so a selector that rounds (for
/// example to whole seconds) limits renders to that granularity. With
/// `enabled` false nothing is subscribed and `fallback` is returned.
export function usePlaybackClock<T>(
  clock: PlaybackClock,
  select: (time: PlaybackTime) => T,
  options: { enabled?: boolean; fallback?: T } = {}
): T {
  const enabled = options.enabled ?? true;
  const fallback = options.fallback;
  const subscribe = useCallback(
    (listener: () => void) => (enabled ? clock.subscribe(listener) : noopSubscribe()),
    [clock, enabled]
  );
  const getSnapshot = () =>
    enabled || fallback === undefined ? select(clock.get()) : (fallback as T);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
