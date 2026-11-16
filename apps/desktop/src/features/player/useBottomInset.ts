//! How much of the video's bottom edge the control bar covers, so captions and
//! the action stack can sit above it while it shows.

import { useLayoutEffect, useState, type RefObject } from "react";

/// CSS variable the video region sets for its overlays.
export const BOTTOM_INSET_VAR = "--player-bottom-inset";
/// How far captions rise to clear the action stack (its height plus a gap).
export const ACTIONS_LIFT_VAR = "--player-actions-lift";

/// An element's height without its top padding (for the bar, the transparent
/// part of its gradient), or 0 while it is hidden. Also measures the action
/// stack, which has no padding.
export function useBottomInset(ref: RefObject<HTMLElement | null>, visible: boolean): number {
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const padTop = parseFloat(getComputedStyle(el).paddingTop) || 0;
      setHeight(Math.max(0, Math.round(el.offsetHeight - padTop)));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return visible ? height : 0;
}
