//! NOVA Orbit, CSS 3D renderer: the kit's SpatialGallery starter grown into
//! the fallback for when WebGL is unavailable, lost, or effects are off
//! (Low Power Mode, reduced transparency). It uses the same pose function as
//! the WebGL scene, and its CSS perspective equals the WebGL camera, so both
//! frame titles identically.
//!
//! Under reduced motion (`still`) there is no camera travel or parallax: only
//! the focused title is drawn and positions change instantly.

import { memo, useEffect, useRef, useState, type MutableRefObject } from "react";
import { Radio } from "lucide-react";

import { Artwork } from "@/components/Artwork";
import { tmdbSized } from "@/lib/artwork";
import { cn } from "@/lib/utils";
import type { OrbitEntry } from "./entries";
import type { OrbitMotion } from "./motion";
import { CAMERA_Z, FOV, PLANE, damp, orbitPose, orbitWindow, PRELOAD_AHEAD } from "./pose";

/// Scene units visible vertically at the focal plane.
const VISIBLE_HEIGHT = 2 * Math.tan(((FOV / 2) * Math.PI) / 180) * CAMERA_Z;

export const CssOrbit = memo(function CssOrbit({
  entries,
  motion,
  active,
  still,
  onSelect,
  onHover,
  register,
}: {
  entries: OrbitEntry[];
  motion: MutableRefObject<OrbitMotion>;
  active: number;
  still: boolean;
  onSelect: (index: number) => void;
  onHover: (index: number | null) => void;
  /// Hands the stage a function that wakes the animation loop.
  register: (wake: () => void) => void;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const planes = useRef(new Map<number, HTMLDivElement>());
  const [size, setSize] = useState({ width: 1440, height: 828 });

  useEffect(() => {
    const element = stage.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width > 0 && height > 0) setSize({ width, height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let frame = 0;
    let last = 0;
    const view = { x: motion.current.framing.x, y: motion.current.framing.y };
    const unit = size.height / VISIBLE_HEIGHT;
    const aspect = size.width / Math.max(1, size.height);
    const tick = (time: number) => {
      frame = 0;
      const state = motion.current;
      const dt = still || !last ? 1 : Math.min(0.1, (time - last) / 1000);
      last = time;
      state.current = still ? state.target : damp(state.current, state.target, dt, 8);
      if (Math.abs(state.current - state.target) < 0.0005) state.current = state.target;
      view.x = damp(view.x, state.framing.x, dt, 7);
      view.y = damp(view.y, state.framing.y, dt, 7);
      if (world.current) {
        world.current.style.transform = `translate3d(${view.x * size.width}px, ${view.y * size.height}px, 0)`;
      }
      planes.current.forEach((element, index) => {
        const entry = entries[index];
        if (!entry) return;
        if (still) {
          element.style.transform = "translate(-50%, -50%)";
          element.style.opacity = index === state.active ? "1" : "0";
          return;
        }
        const pose = orbitPose(index, state.current, aspect, entry.shape);
        const lift = index === state.active && state.reveal ? 0.35 : 0;
        element.style.transform =
          `translate(-50%, -50%) translate3d(${pose.x * unit}px, ${-pose.y * unit}px, ${(pose.z + lift) * unit}px) ` +
          `rotateY(${pose.yaw}rad)`;
        element.style.opacity = String(pose.opacity);
        element.style.filter = `brightness(${pose.light})`;
        element.style.visibility = pose.visible ? "visible" : "hidden";
      });
      const moving =
        state.current !== state.target ||
        Math.abs(view.x - state.framing.x) > 0.0005 ||
        Math.abs(view.y - state.framing.y) > 0.0005;
      if (moving) frame = requestAnimationFrame(tick);
      else last = 0;
    };
    const wake = () => {
      if (!frame) frame = requestAnimationFrame(tick);
    };
    register(wake);
    wake();
    return () => cancelAnimationFrame(frame);
  }, [entries, motion, size, still, register]);

  const [first, last] = orbitWindow(active, entries.length);
  const shown = still ? [active] : range(first, Math.min(entries.length - 1, last - PRELOAD_AHEAD));
  const unit = size.height / VISIBLE_HEIGHT;

  return (
    <div
      ref={stage}
      className="orbit-css"
      style={{ perspective: `${CAMERA_Z * unit}px` }}
      aria-hidden
      onPointerLeave={() => onHover(null)}
    >
      <div ref={world} className="orbit-css-world">
        {shown.map((index) => {
          const entry = entries[index];
          if (!entry) return null;
          const { width, height } = PLANE[entry.shape];
          return (
            <div
              key={entry.key}
              ref={(element) => {
                if (element) planes.current.set(index, element);
                else planes.current.delete(index);
              }}
              className={cn("orbit-css-plane", index === active && "is-focus", still && "is-still")}
              style={{
                width: width * unit,
                height: height * unit,
                zIndex: 20 - Math.abs(index - active),
              }}
              onClick={() => onSelect(index)}
              onPointerEnter={() => onHover(index)}
            >
              <PlaneArt entry={entry} />
            </div>
          );
        })}
      </div>
    </div>
  );
});

function PlaneArt({ entry }: { entry: OrbitEntry }) {
  if (entry.artUrl) {
    return (
      <Artwork
        src={tmdbSized(entry.artUrl, entry.shape === "landscape" ? "w1280" : "w780")}
        alt=""
        className="h-full w-full object-contain"
      />
    );
  }
  return (
    <div className="grid h-full w-full place-items-center p-[18%]">
      <Artwork
        src={entry.logoUrl}
        alt=""
        className="max-h-full max-w-full object-contain"
        fallback={
          entry.kind === "live" ? (
            <Radio className="h-10 w-10 text-[var(--nova-muted)]" aria-hidden />
          ) : (
            <span className="font-display text-2xl text-[var(--nova-text)]">{entry.title}</span>
          )
        }
      />
    </div>
  );
}

function range(from: number, to: number): number[] {
  const out: number[] = [];
  for (let index = from; index <= to; index++) out.push(index);
  return out;
}
