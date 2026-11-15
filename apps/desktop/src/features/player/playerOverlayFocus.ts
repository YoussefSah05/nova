import { useCallback, useRef } from "react";

/** Keep focus in the player when a transient control disappears. */
export function usePlayerOverlayFocus<T extends HTMLElement>() {
  const element = useRef<T | null>(null);
  const restoreFocus = useCallback(() => {
    element.current?.closest<HTMLElement>("[data-player-surface]")?.focus();
  }, []);
  const ref = useCallback((next: T | null) => {
    const previous = element.current;
    if (!next && previous?.contains(document.activeElement)) {
      previous.closest<HTMLElement>("[data-player-surface]")?.focus();
    }
    element.current = next;
  }, []);
  return { ref, restoreFocus };
}
