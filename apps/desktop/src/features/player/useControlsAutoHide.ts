//! Player chrome visibility: shown on activity, hidden after a quiet period
//! while playing. It stays up while paused, while a menu is open, and while
//! keyboard focus is inside the controls.

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

export const CONTROLS_HIDE_DELAY_MS = 2_500;

export function useControlsAutoHide({
  playing,
  menuOpen,
  containerRef,
  isPlayingNow,
  delayMs = CONTROLS_HIDE_DELAY_MS,
}: {
  playing: boolean;
  menuOpen: boolean;
  /// Element whose `[data-controls]` descendants keep the chrome up while focused.
  containerRef: RefObject<HTMLElement | null>;
  /// Whether playback is running when activity happens. Defaults to `playing`.
  /// Keep it stable (useCallback): a new function re-runs the reveal effect.
  isPlayingNow?: () => boolean;
  delayMs?: number;
}): { controlsVisible: boolean; revealControls: () => void } {
  const [controlsVisible, setControlsVisible] = useState(true);
  const hideTimerRef = useRef<number | null>(null);

  const revealControls = useCallback(() => {
    setControlsVisible(true);
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    const running = isPlayingNow ? isPlayingNow() : playing;
    if (!menuOpen && running) {
      hideTimerRef.current = window.setTimeout(() => {
        if (!focusInsideControls(containerRef.current)) setControlsVisible(false);
      }, delayMs);
    }
  }, [playing, menuOpen, isPlayingNow, containerRef, delayMs]);

  useEffect(() => {
    if (!playing) {
      setControlsVisible(true);
      if (hideTimerRef.current) {
        window.clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
    } else {
      revealControls();
    }
  }, [playing, revealControls]);

  useEffect(() => {
    return () => {
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    };
  }, []);

  return { controlsVisible, revealControls };
}

/// Keyboard focus is on, or inside, one of the container's `[data-controls]`
/// regions (the same test as `[data-controls]:focus-within`).
function focusInsideControls(container: HTMLElement | null): boolean {
  const active = document.activeElement;
  if (!container || !active) return false;
  return Array.from(container.querySelectorAll("[data-controls]")).some((el) =>
    el.contains(active)
  );
}
