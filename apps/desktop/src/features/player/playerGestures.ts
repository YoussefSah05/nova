//! Pointer and wheel gestures over the video: scroll for volume and seeking,
//! and press-and-hold for double speed.

import { useCallback, useEffect, useRef } from "react";

/// Pixels of scroll per step. Trackpads send many small deltas; the
/// threshold keeps a short flick from jumping far.
export const WHEEL_STEP_PX = 40;
export const WHEEL_VOLUME_STEP = 0.05;
export const WHEEL_SEEK_SECONDS = 5;
const LINE_PX = 16;

export type WheelZone = "surface" | "seekbar" | "volume";

export interface WheelSteps {
  /// Positive raises the volume.
  volume: number;
  /// Positive seeks forward.
  seek: number;
}

/// Turns raw wheel deltas into whole volume and seek steps, keeping the
/// remainder for the next event. Over the video, vertical scroll is volume
/// and horizontal is seeking; over the seek bar or the volume control, the
/// stronger axis drives that control.
export function createWheelAccumulator(stepPx = WHEEL_STEP_PX) {
  let volumeRest = 0;
  let seekRest = 0;
  const take = (rest: number): [number, number] => {
    const steps = Math.trunc(rest / stepPx);
    return [steps, rest - steps * stepPx];
  };
  return {
    add(zone: WheelZone, deltaX: number, deltaY: number, deltaMode = 0): WheelSteps {
      const scale = deltaMode === 1 ? LINE_PX : deltaMode === 2 ? stepPx * 10 : 1;
      const dx = deltaX * scale;
      const dy = deltaY * scale;
      const dominant = Math.abs(dx) > Math.abs(dy) ? dx : -dy;
      if (zone === "volume") volumeRest += dominant;
      else if (zone === "seekbar") seekRest += dominant;
      else {
        // Scrolling up (negative deltaY) raises the volume.
        if (Math.abs(dy) >= Math.abs(dx)) volumeRest += -dy;
        else seekRest += dx;
      }
      let volume: number;
      let seek: number;
      [volume, volumeRest] = take(volumeRest);
      [seek, seekRest] = take(seekRest);
      return { volume, seek };
    },
    reset() {
      volumeRest = 0;
      seekRest = 0;
    },
  };
}

export const HOLD_DELAY_MS = 400;
export const HOLD_SPEED = 2;

/// Press and hold on the video for double speed until release. `start` on
/// pointer down, `end` on release; `end` reports whether the hold engaged,
/// so the press is not also treated as a tap.
export function useHoldToSpeed({
  enabled,
  getSpeed,
  setSpeed,
  onEngage,
  delayMs = HOLD_DELAY_MS,
}: {
  enabled: boolean;
  getSpeed: () => number;
  setSpeed: (speed: number) => void;
  onEngage?: () => void;
  delayMs?: number;
}): { start: () => void; end: () => boolean } {
  const timer = useRef<number | null>(null);
  const restore = useRef<number | null>(null);
  const latest = useRef({ enabled, getSpeed, setSpeed, onEngage });
  latest.current = { enabled, getSpeed, setSpeed, onEngage };

  const start = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    if (!latest.current.enabled || restore.current !== null) return;
    timer.current = window.setTimeout(() => {
      timer.current = null;
      if (!latest.current.enabled) return;
      restore.current = latest.current.getSpeed();
      if (restore.current !== HOLD_SPEED) latest.current.setSpeed(HOLD_SPEED);
      latest.current.onEngage?.();
    }, delayMs);
  }, [delayMs]);

  const end = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    const previous = restore.current;
    restore.current = null;
    if (previous === null) return false;
    if (previous !== HOLD_SPEED) latest.current.setSpeed(previous);
    return true;
  }, []);

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    []
  );

  return { start, end };
}
