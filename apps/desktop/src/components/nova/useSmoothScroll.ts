//! Lenis (darkroomengineering/lenis, MIT) on one scroll container: weighted
//! wheel scrolling for editorial pages (Home, title pages). Never used inside
//! the guide, grids, settings or anything virtualized. Off when effects are off,
//! so native scrolling (and scroll restoration) applies.

import { useEffect, type RefObject } from "react";
import Lenis from "lenis";

import { useEffectsAllowed } from "@/lib/effects";

export function useSmoothScroll(ref: RefObject<HTMLElement | null>) {
  const allowed = useEffectsAllowed();
  useEffect(() => {
    const wrapper = ref.current;
    if (!allowed || !wrapper) return;
    const content = wrapper.firstElementChild as HTMLElement | null;
    if (!content) return;
    const lenis = new Lenis({ wrapper, content, lerp: 0.12, smoothWheel: true, syncTouch: false });
    let frame = 0;
    const raf = (time: number) => {
      lenis.raf(time);
      frame = requestAnimationFrame(raf);
    };
    frame = requestAnimationFrame(raf);
    return () => {
      cancelAnimationFrame(frame);
      lenis.destroy();
    };
  }, [ref, allowed]);
}
