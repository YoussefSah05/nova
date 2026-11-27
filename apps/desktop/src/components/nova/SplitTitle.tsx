//! Hero titles that rise in word by word behind a mask — React Bits
//! "SplitText" (DavidHDev/react-bits, MIT + Commons Clause) adapted to GSAP's
//! SplitText plugin and Nova's effects gate. Plays once per `text`; static text
//! when effects are off. The full title stays in the accessibility tree.

import { useLayoutEffect, useRef, type ElementType } from "react";

import { useEffectsAllowed } from "@/lib/effects";
import { cn } from "@/lib/utils";

/// GSAP loads on first use, outside the startup bundle.
let gsapReady: Promise<{
  gsap: typeof import("gsap").gsap;
  SplitText: typeof import("gsap/SplitText").SplitText;
}> | null = null;
function loadGsap() {
  gsapReady ??= Promise.all([import("gsap"), import("gsap/SplitText")]).then(([core, split]) => {
    core.gsap.registerPlugin(split.SplitText);
    return { gsap: core.gsap, SplitText: split.SplitText };
  });
  return gsapReady;
}

export function SplitTitle({
  text,
  as: Tag = "h1",
  className,
  delay = 0.05,
}: {
  text: string;
  as?: ElementType;
  className?: string;
  delay?: number;
}) {
  const ref = useRef<HTMLElement>(null);
  const allowed = useEffectsAllowed();

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !allowed) return;
    let cancelled = false;
    let undo: (() => void) | null = null;
    // Hidden until the words are split, so the title never flashes in full
    // and then jumps; shown at once if GSAP fails to load.
    el.style.visibility = "hidden";
    loadGsap()
      .then(({ gsap, SplitText }) => {
        if (cancelled) return;
        const ctx = gsap.context(() => {
          const split = new SplitText(el, { type: "words", mask: "words" });
          el.style.visibility = "";
          gsap.from(split.words, {
            yPercent: 110,
            opacity: 0,
            duration: 0.9,
            ease: "expo.out",
            stagger: 0.06,
            delay,
          });
          return () => split.revert();
        }, el);
        undo = () => ctx.revert();
      })
      .catch(() => {
        el.style.visibility = "";
      });
    return () => {
      cancelled = true;
      el.style.visibility = "";
      undo?.();
    };
  }, [text, allowed, delay]);

  return (
    <Tag ref={ref} aria-label={text} className={cn(className)}>
      {text}
    </Tag>
  );
}
