//! The player's keyboard map, registered on the window while the player is open.

import { useEffect } from "react";

import type { CaptionMode } from "./CaptionOverlay";

export const SKIP_SECONDS = 10;
export const ARROW_SECONDS = 5;
export const VOLUME_STEP = 0.1;

const CAPTION_MODES: CaptionMode[] = ["off", "source", "translation", "dual"];

export interface PlayerKeyboardOptions {
  onClose: () => void;
  togglePlay: () => void;
  seekBy: (deltaSec: number) => void;
  seekTo: (sec: number) => void;
  setVol: (volume: number) => void;
  /// Current volume (0–1) at the moment a key is pressed.
  getVolume: () => number;
  toggleMute: () => void;
  toggleFullscreen: () => void;
  exitFullscreenIfActive: () => Promise<boolean>;
  cinema: boolean;
  setCinema: (update: (cinema: boolean) => boolean) => void;
  companionOpen: boolean;
  closeCompanion: () => void;
  togglePip: () => void;
  /// Frame stepping is available (the native engine).
  frameStep: boolean;
  stepFrame: (forward: boolean) => void;
  flashSkip: (dir: -1 | 1) => void;
  revealControls: () => void;
  setCaptionMode: (update: (mode: CaptionMode) => CaptionMode) => void;
  isLive: boolean;
  /// Duration in seconds at the moment a key is pressed (0 or NaN if unknown).
  getDuration: () => number | undefined;
  playing: boolean;
}

export function usePlayerKeyboard({
  onClose,
  togglePlay,
  seekBy,
  seekTo,
  setVol,
  getVolume,
  toggleMute,
  toggleFullscreen,
  exitFullscreenIfActive,
  cinema,
  setCinema,
  companionOpen,
  closeCompanion,
  togglePip,
  frameStep,
  stepFrame,
  flashSkip,
  revealControls,
  setCaptionMode,
  isLive,
  getDuration,
  playing,
}: PlayerKeyboardOptions): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Don't hijack typing in inputs (defensive - none exist in the modal
      // today but easy to add later).
      const target = e.target as HTMLElement | null;
      if (e.defaultPrevented) return;
      if (e.key === "Escape" && companionOpen) {
        e.preventDefault();
        closeCompanion();
        return;
      }
      if (target?.closest("input, textarea, select, [contenteditable=true], [role=menu]")) return;
      if (
        target?.closest("button") &&
        [" ", "Enter", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)
      )
        return;

      switch (e.key) {
        case "Escape":
          if (cinema) {
            setCinema(() => false);
            return;
          }
          void (async () => {
            const exited = await exitFullscreenIfActive();
            if (!exited) onClose();
          })();
          return;
        case " ":
        case "k":
        case "K":
          e.preventDefault();
          togglePlay();
          revealControls();
          return;
        case "ArrowLeft":
          e.preventDefault();
          seekBy(-ARROW_SECONDS);
          flashSkip(-1);
          revealControls();
          return;
        case "ArrowRight":
          e.preventDefault();
          seekBy(ARROW_SECONDS);
          flashSkip(1);
          revealControls();
          return;
        case "j":
        case "J":
          seekBy(-SKIP_SECONDS);
          flashSkip(-1);
          revealControls();
          return;
        case "l":
        case "L":
          seekBy(SKIP_SECONDS);
          flashSkip(1);
          revealControls();
          return;
        case "ArrowUp":
          e.preventDefault();
          setVol(getVolume() + VOLUME_STEP);
          revealControls();
          return;
        case "ArrowDown":
          e.preventDefault();
          setVol(getVolume() - VOLUME_STEP);
          revealControls();
          return;
        case "m":
        case "M":
          toggleMute();
          revealControls();
          return;
        case "f":
        case "F":
          toggleFullscreen();
          return;
        case "c":
        case "C": {
          if (isLive) return;
          setCaptionMode(
            (mode) => CAPTION_MODES[(CAPTION_MODES.indexOf(mode) + 1) % CAPTION_MODES.length]
          );
          revealControls();
          return;
        }
        case "t":
        case "T":
          setCinema((v) => !v);
          revealControls();
          return;
        case "p":
        case "P":
          togglePip();
          return;
        case ",":
          if (frameStep && !isLive && !playing) {
            e.preventDefault();
            stepFrame(false);
            revealControls();
          }
          return;
        case ".":
          if (frameStep && !isLive && !playing) {
            e.preventDefault();
            stepFrame(true);
            revealControls();
          }
          return;
        default:
          // 0-9 -> jump to that decile (VOD only).
          if (/^[0-9]$/.test(e.key) && !isLive) {
            const targetDuration = getDuration();
            if (targetDuration && Number.isFinite(targetDuration)) {
              seekTo((parseInt(e.key, 10) / 10) * targetDuration);
              revealControls();
            }
          }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    onClose,
    togglePlay,
    seekBy,
    seekTo,
    setVol,
    getVolume,
    toggleMute,
    toggleFullscreen,
    exitFullscreenIfActive,
    cinema,
    setCinema,
    companionOpen,
    closeCompanion,
    togglePip,
    frameStep,
    stepFrame,
    flashSkip,
    revealControls,
    setCaptionMode,
    isLive,
    getDuration,
    playing,
  ]);
}
