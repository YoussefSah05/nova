//! Whether decorative effects (WebGL scenes, shader gradients, liquid glass
//! refraction, smooth scrolling, scripted title reveals) may run right now.
//!
//! They never run while the player is open (the native video plane sits under
//! the web view and must keep the GPU), on a hidden screen, when the system
//! asks for reduced motion or transparency, in Low Power Mode, or where WebGL2
//! is unavailable. Every
//! creative component checks this hook and renders its static fallback when it
//! is false.

import { useSyncExternalStore } from "react";

import { usePlaying } from "@/app/playback";
import { useScreenActive } from "@/lib/screenActive";

type Listener = () => void;

function mediaStore(query: string) {
  return {
    subscribe(listener: Listener) {
      if (typeof window === "undefined" || !window.matchMedia) return () => {};
      const list = window.matchMedia(query);
      list.addEventListener("change", listener);
      return () => list.removeEventListener("change", listener);
    },
    get(): boolean {
      return typeof window !== "undefined" && !!window.matchMedia?.(query).matches;
    },
  };
}

const reducedMotion = mediaStore("(prefers-reduced-motion: reduce)");
const reducedTransparency = mediaStore("(prefers-reduced-transparency: reduce)");

/// Low Power Mode, fed by the macOS integration (`system:low-power`).
let lowPower = false;
const lowPowerListeners = new Set<Listener>();

export function setLowPower(value: boolean) {
  if (value === lowPower) return;
  lowPower = value;
  lowPowerListeners.forEach((listener) => listener());
}

function subscribeLowPower(listener: Listener) {
  lowPowerListeners.add(listener);
  return () => lowPowerListeners.delete(listener);
}

export function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(reducedMotion.subscribe, reducedMotion.get, () => false);
}

export function usePrefersReducedTransparency(): boolean {
  return useSyncExternalStore(reducedTransparency.subscribe, reducedTransparency.get, () => false);
}

export function useLowPower(): boolean {
  return useSyncExternalStore(
    subscribeLowPower,
    () => lowPower,
    () => false
  );
}

/// Whether this engine can draw WebGL2 at all (not, for example, jsdom).
export function hasWebGL2(): boolean {
  return typeof window !== "undefined" && "WebGL2RenderingContext" in window;
}

/// The single gate for decorative effects.
export function useEffectsAllowed(): boolean {
  const playing = usePlaying();
  const active = useScreenActive();
  const motion = usePrefersReducedMotion();
  const transparency = usePrefersReducedTransparency();
  const power = useLowPower();
  return hasWebGL2() && !playing && active && !motion && !transparency && !power;
}
