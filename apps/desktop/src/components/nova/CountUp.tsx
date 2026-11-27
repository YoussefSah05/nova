//! A number that counts to its value — React Bits "CountUp" (MIT + Commons
//! Clause) reduced to Motion's animate(). Used for real counts only (import
//! totals, library sizes). Jumps straight to the value when motion is reduced.

import { useEffect, useRef } from "react";
import { animate } from "motion";

import { usePrefersReducedMotion } from "@/lib/effects";

export function CountUp({ value, duration = 1.1 }: { value: number; duration?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const shown = useRef(0);
  const reduce = usePrefersReducedMotion();

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (reduce) {
      shown.current = value;
      el.textContent = value.toLocaleString();
      return;
    }
    const controls = animate(shown.current, value, {
      duration,
      ease: [0.16, 1, 0.3, 1],
      onUpdate: (v) => {
        shown.current = v;
        el.textContent = Math.round(v).toLocaleString();
      },
    });
    return () => controls.stop();
  }, [value, duration, reduce]);

  return (
    <span ref={ref} className="tabular-nums">
      {value.toLocaleString()}
    </span>
  );
}
