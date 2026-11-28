//! The window's place on macOS, mirrored into CSS and the effects gate:
//! `--safe-top`, `--notch-left`, `--notch-right` (the camera housing in
//! fullscreen) and a `data-fullscreen` flag on <html>, plus Low Power Mode.
//! Started once from `main.tsx`; outside Tauri (tests, browser preview) it
//! does nothing.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import { setLowPower } from "@/lib/effects";
import type { WindowEnvironment, WindowGeometry } from "@/types";

export function applyGeometry(
  geometry: WindowGeometry,
  root: HTMLElement = document.documentElement
) {
  root.style.setProperty("--safe-top", `${geometry.safeTop}px`);
  root.style.setProperty("--notch-left", `${geometry.notchLeft}px`);
  root.style.setProperty("--notch-right", `${geometry.notchRight}px`);
  root.toggleAttribute("data-fullscreen", geometry.fullscreen);
  root.toggleAttribute("data-notch", geometry.notchLeft > 0);
}

export function startWindowEnvironment() {
  if (!("__TAURI_INTERNALS__" in window)) return;
  void invoke<WindowEnvironment>("window_environment")
    .then((env) => {
      applyGeometry(env.geometry);
      setLowPower(env.lowPower);
    })
    .catch(() => {});
  void listen<WindowGeometry>("window:geometry", (event) => applyGeometry(event.payload));
  void listen<boolean>("system:low-power", (event) => setLowPower(event.payload));
}
