//! Pointer-tracked tilt with a moving glare and lit edge — the core of React
//! Bits "TiltedCard" (DavidHDev/react-bits, MIT + Commons Clause), reduced to
//! CSS variables written in one rAF per pointer move so a grid of posters stays
//! cheap. Keyboard focus lifts without tilting. Off when effects are off.

import { useRef, type CSSProperties, type ReactNode } from "react";

import { useEffectsAllowed } from "@/lib/effects";
import { cn } from "@/lib/utils";

const GLARE: CSSProperties = {
  background:
    "radial-gradient(farthest-corner circle at var(--tc-gx,50%) var(--tc-gy,50%), rgba(255,255,255,calc(var(--tc-glare,0)*0.3)) 0%, rgba(255,255,255,calc(var(--tc-glare,0)*0.12)) 30%, rgba(255,255,255,0) 60%)",
};

const EDGE: CSSProperties = {
  background:
    "radial-gradient(farthest-side circle at var(--tc-gx,50%) var(--tc-gy,50%), rgba(255,255,255,calc(var(--tc-glare,0)*0.7)) 0%, rgba(255,255,255,0) 70%)",
  padding: 1,
  WebkitMask: "linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0)",
  WebkitMaskComposite: "xor",
  maskComposite: "exclude",
};

export function TiltSurface({
  children,
  className,
  amplitude = 8,
  radius = "var(--radius-card)",
}: {
  children: ReactNode;
  className?: string;
  /// Maximum tilt in degrees.
  amplitude?: number;
  radius?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const frame = useRef(0);
  const allowed = useEffectsAllowed();

  function move(event: React.PointerEvent<HTMLDivElement>) {
    if (!allowed || event.pointerType !== "mouse") return;
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width;
    const y = (event.clientY - rect.top) / rect.height;
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      el.style.setProperty("--tc-rx", `${(0.5 - y) * amplitude * 2}deg`);
      el.style.setProperty("--tc-ry", `${(x - 0.5) * amplitude * 2}deg`);
      el.style.setProperty("--tc-gx", `${x * 100}%`);
      el.style.setProperty("--tc-gy", `${y * 100}%`);
      el.style.setProperty("--tc-glare", "1");
    });
  }

  function leave() {
    const el = ref.current;
    if (!el) return;
    cancelAnimationFrame(frame.current);
    el.style.setProperty("--tc-rx", "0deg");
    el.style.setProperty("--tc-ry", "0deg");
    el.style.setProperty("--tc-glare", "0");
  }

  return (
    <div
      ref={ref}
      onPointerMove={move}
      onPointerLeave={leave}
      className={cn("nova-tilt group/tilt relative [perspective:900px]", className)}
      style={{ borderRadius: radius }}
    >
      <div
        className="nova-tilt-body relative h-full w-full [transform-style:preserve-3d]"
        style={{ borderRadius: radius }}
      >
        {children}
        {allowed && (
          <>
            <span
              aria-hidden
              className="pointer-events-none absolute inset-0 z-[2]"
              style={{ ...GLARE, borderRadius: radius }}
            />
            <span
              aria-hidden
              className="pointer-events-none absolute inset-0 z-[2]"
              style={{ ...EDGE, borderRadius: radius }}
            />
          </>
        )}
      </div>
    </div>
  );
}
