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
  /// Move the pending seek target; `repeat` is a held key's auto-repeat.
  seekStep: (deltaSec: number, repeat: boolean) => void;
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
  openCaptionMenu: () => void;
  /// One step slower (-1) or faster (1) through the speed options.
  stepSpeed: (dir: -1 | 1) => void;
  resetSpeed: () => void;
  /// One 0.1 s step earlier (-1) or later (1).
  stepSubDelay: (dir: -1 | 1) => void;
  stepAudioDelay: (dir: -1 | 1) => void;
  /// Play the next episode now; absent when there is none.
  playNextEpisode?: () => void;
  /// Live: the next (1) or previous (-1) channel of the group.
  zapChannel: (dir: -1 | 1) => void;
  helpOpen: boolean;
  toggleHelp: () => void;
  closeHelp: () => void;
  /// Live: the in-player guide. `toggleGuide` is absent when it can't open.
  guideOpen?: boolean;
  toggleGuide?: () => void;
  closeGuide?: () => void;
  isLive: boolean;
  /// Duration in seconds at the moment a key is pressed (0 or NaN if unknown).
  getDuration: () => number | undefined;
  playing: boolean;
}

export function usePlayerKeyboard({
  onClose,
  togglePlay,
  seekStep,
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
  openCaptionMenu,
  stepSpeed,
  resetSpeed,
  stepSubDelay,
  stepAudioDelay,
  playNextEpisode,
  zapChannel,
  helpOpen,
  toggleHelp,
  closeHelp,
  guideOpen = false,
  toggleGuide,
  closeGuide,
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
      // Settings opened over the player (the audio menu's "Set up AI dub") owns
      // the keyboard, Escape included.
      if (target?.closest("[data-settings-dialog]")) return;
      if (e.key === "Escape" && helpOpen) {
        e.preventDefault();
        closeHelp();
        return;
      }
      // The shortcut sheet is modal: only "?" (toggle) works behind it.
      if (helpOpen) {
        if (e.key === "?") {
          e.preventDefault();
          toggleHelp();
        }
        return;
      }
      if (e.key === "Escape" && guideOpen) {
        e.preventDefault();
        closeGuide?.();
        return;
      }
      if (e.key === "Escape" && companionOpen) {
        e.preventDefault();
        closeCompanion();
        return;
      }
      // A control panel owns the keys while focus is in it.
      if (
        target?.closest(
          "input, textarea, select, [contenteditable=true], [role=menu], [data-player-panel]"
        )
      )
        return;
      // Cmd/Ctrl/Alt chords belong to the system and the app (Cmd+Z, Cmd+M,
      // Cmd+C...); no player key uses them.
      if (e.metaKey || e.ctrlKey || e.altKey) return;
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
          if (isLive) return;
          seekStep(-(e.shiftKey ? SKIP_SECONDS : ARROW_SECONDS), e.repeat);
          flashSkip(-1);
          revealControls();
          return;
        case "ArrowRight":
          e.preventDefault();
          if (isLive) return;
          seekStep(e.shiftKey ? SKIP_SECONDS : ARROW_SECONDS, e.repeat);
          flashSkip(1);
          revealControls();
          return;
        case "j":
        case "J":
          if (isLive) return;
          seekStep(-SKIP_SECONDS, e.repeat);
          flashSkip(-1);
          revealControls();
          return;
        case "l":
        case "L":
          if (isLive) return;
          seekStep(SKIP_SECONDS, e.repeat);
          flashSkip(1);
          revealControls();
          return;
        case "[":
        case "]":
          if (isLive) return;
          stepSpeed(e.key === "[" ? -1 : 1);
          revealControls();
          return;
        case "\\":
          if (isLive) return;
          resetSpeed();
          revealControls();
          return;
        case "?":
          e.preventDefault();
          toggleHelp();
          return;
        case "N":
        case "n":
          if (!e.shiftKey || !playNextEpisode || e.repeat) return;
          e.preventDefault();
          playNextEpisode();
          return;
        case "PageUp":
        case "PageDown":
          // The guide's own rows are the way to change channel while it's open.
          if (!isLive || e.repeat || guideOpen) return;
          e.preventDefault();
          zapChannel(e.key === "PageUp" ? 1 : -1);
          return;
        case "g":
        case "G":
          if (!isLive || !toggleGuide || e.shiftKey || e.repeat) return;
          e.preventDefault();
          toggleGuide();
          return;
        case "z":
        case "Z":
        case "x":
        case "X": {
          if (isLive) return;
          const dir = e.key.toLowerCase() === "z" ? -1 : 1;
          if (e.shiftKey) stepAudioDelay(dir);
          else stepSubDelay(dir);
          revealControls();
          return;
        }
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
          if (e.shiftKey) {
            openCaptionMenu();
            revealControls();
            return;
          }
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
    seekStep,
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
    openCaptionMenu,
    stepSpeed,
    resetSpeed,
    stepSubDelay,
    stepAudioDelay,
    playNextEpisode,
    zapChannel,
    helpOpen,
    toggleHelp,
    closeHelp,
    guideOpen,
    toggleGuide,
    closeGuide,
    isLive,
    getDuration,
    playing,
  ]);
}
