//! Keyboard and wheel seeking that moves a pending target and seeks once.
//!
//! Each press moves the target from the previous target (or the playhead) and
//! the seek bar shows it straight away; one seek is sent after the presses
//! stop. A held key grows its step a little on every repeat. After the seek
//! the target stays on screen until the player reports a nearby position, so
//! the bar doesn't jump back to the old position for a moment.

import { useCallback, useEffect, useRef, useState } from "react";

import type { PlaybackClock } from "./playbackClock";

export const SEEK_COMMIT_DELAY_MS = 300;
export const SEEK_SETTLE_MS = 1_500;
export const HOLD_ACCELERATION = 1.05;
/// A held key's step never exceeds this share of the duration.
export const MAX_HOLD_STEP_SHARE = 0.1;
/// The cap while the duration is unknown.
export const MAX_HOLD_STEP_SEC = 60;

export interface SeekPreview {
  /// The pending (or just-sent) target in seconds, or null.
  target: number | null;
  /// Move the target by `deltaSec`. `repeat` is a held key's auto-repeat.
  nudge: (deltaSec: number, repeat?: boolean) => void;
  /// Drop any pending target without seeking (another seek took over).
  cancel: () => void;
}

export function useSeekPreview({
  clock,
  seekTo,
  enabled,
  resetKey,
}: {
  clock: PlaybackClock;
  seekTo: (sec: number) => void;
  enabled: boolean;
  /// Changing this (e.g. the media) drops any pending target.
  resetKey?: string;
}): SeekPreview {
  const [target, setTarget] = useState<number | null>(null);
  const targetRef = useRef<number | null>(null);
  const stepRef = useRef<number | null>(null);
  /// A sent target the player hasn't reported reaching yet.
  const settlingRef = useRef<number | null>(null);
  const commitTimer = useRef<number | null>(null);
  const settleTimer = useRef<number | null>(null);
  const settleUnsub = useRef<(() => void) | null>(null);
  const seekToRef = useRef(seekTo);
  seekToRef.current = seekTo;

  const clearTimers = useCallback(() => {
    if (commitTimer.current !== null) window.clearTimeout(commitTimer.current);
    if (settleTimer.current !== null) window.clearTimeout(settleTimer.current);
    commitTimer.current = null;
    settleTimer.current = null;
    settleUnsub.current?.();
    settleUnsub.current = null;
    settlingRef.current = null;
  }, []);

  const cancel = useCallback(() => {
    clearTimers();
    targetRef.current = null;
    stepRef.current = null;
    setTarget(null);
  }, [clearTimers]);

  const commit = useCallback(() => {
    commitTimer.current = null;
    const sent = targetRef.current;
    targetRef.current = null;
    stepRef.current = null;
    if (sent === null) return;
    seekToRef.current(sent);
    settlingRef.current = sent;
    // Keep showing the target until the player reports a nearby position.
    const settled = () => Math.abs(clock.get().positionSec - sent) < 1;
    const finish = () => {
      if (settleTimer.current !== null) window.clearTimeout(settleTimer.current);
      settleTimer.current = null;
      settleUnsub.current?.();
      settleUnsub.current = null;
      settlingRef.current = null;
      setTarget((current) => (current === sent ? null : current));
    };
    settleUnsub.current = clock.subscribe(() => {
      if (settled()) finish();
    });
    settleTimer.current = window.setTimeout(finish, SEEK_SETTLE_MS);
  }, [clock]);

  const nudge = useCallback(
    (deltaSec: number, repeat = false) => {
      if (!enabled || deltaSec === 0) return;
      const { positionSec, durationSec } = clock.get();
      let step = deltaSec;
      const held = stepRef.current;
      if (repeat && held !== null && Math.sign(held) === Math.sign(deltaSec)) {
        const cap = durationSec > 0 ? durationSec * MAX_HOLD_STEP_SHARE : MAX_HOLD_STEP_SEC;
        step = Math.sign(held) * Math.min(Math.abs(held) * HOLD_ACCELERATION, cap);
        step = Math.sign(step) * Math.max(Math.abs(step), Math.abs(deltaSec));
      }
      stepRef.current = step;
      // Continue from the pending target, else from a seek still in flight,
      // else from the playhead.
      const base = targetRef.current ?? settlingRef.current ?? positionSec;
      if (settlingRef.current !== null) {
        settleUnsub.current?.();
        settleUnsub.current = null;
        if (settleTimer.current !== null) window.clearTimeout(settleTimer.current);
        settleTimer.current = null;
        settlingRef.current = null;
      }
      const max = durationSec > 0 ? durationSec : Infinity;
      const next = Math.max(0, Math.min(max, base + step));
      targetRef.current = next;
      setTarget(next);
      if (commitTimer.current !== null) window.clearTimeout(commitTimer.current);
      commitTimer.current = window.setTimeout(commit, SEEK_COMMIT_DELAY_MS);
    },
    [clock, commit, enabled]
  );

  useEffect(() => cancel, [cancel, resetKey]);

  return { target, nudge, cancel };
}
