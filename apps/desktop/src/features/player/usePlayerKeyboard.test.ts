import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CaptionMode } from "./CaptionOverlay";
import {
  ARROW_SECONDS,
  SKIP_SECONDS,
  VOLUME_STEP,
  usePlayerKeyboard,
  type PlayerKeyboardOptions,
} from "./usePlayerKeyboard";
import { PLAYER_SHORTCUTS, type ShortcutId } from "./playerShortcuts";

function setup(overrides: Partial<PlayerKeyboardOptions> = {}) {
  const options: PlayerKeyboardOptions = {
    onClose: vi.fn(),
    togglePlay: vi.fn(),
    seekStep: vi.fn(),
    seekTo: vi.fn(),
    setVol: vi.fn(),
    getVolume: () => 0.5,
    toggleMute: vi.fn(),
    toggleFullscreen: vi.fn(),
    exitFullscreenIfActive: vi.fn(async () => false),
    cinema: false,
    setCinema: vi.fn(),
    companionOpen: false,
    closeCompanion: vi.fn(),
    togglePip: vi.fn(),
    frameStep: true,
    stepFrame: vi.fn(),
    flashSkip: vi.fn(),
    revealControls: vi.fn(),
    setCaptionMode: vi.fn(),
    openCaptionMenu: vi.fn(),
    stepSpeed: vi.fn(),
    resetSpeed: vi.fn(),
    stepSubDelay: vi.fn(),
    stepAudioDelay: vi.fn(),
    playNextEpisode: vi.fn(),
    zapChannel: vi.fn(),
    helpOpen: false,
    toggleHelp: vi.fn(),
    closeHelp: vi.fn(),
    guideOpen: false,
    toggleGuide: vi.fn(),
    closeGuide: vi.fn(),
    isLive: false,
    getDuration: () => 600,
    playing: true,
    ...overrides,
  };
  renderHook(() => usePlayerKeyboard(options));
  return options;
}

function press(key: string, target: EventTarget = document.body, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("usePlayerKeyboard", () => {
  it("maps playback keys", () => {
    const o = setup();
    expect(press(" ").defaultPrevented).toBe(true);
    press("k");
    expect(o.togglePlay).toHaveBeenCalledTimes(2);

    press("ArrowLeft");
    press("ArrowRight");
    press("j");
    press("L");
    expect(o.seekStep).toHaveBeenNthCalledWith(1, -ARROW_SECONDS, false);
    expect(o.seekStep).toHaveBeenNthCalledWith(2, ARROW_SECONDS, false);
    expect(o.seekStep).toHaveBeenNthCalledWith(3, -SKIP_SECONDS, false);
    expect(o.seekStep).toHaveBeenNthCalledWith(4, SKIP_SECONDS, false);
    expect(o.flashSkip).toHaveBeenCalledTimes(4);

    press("ArrowUp");
    press("ArrowDown");
    expect(o.setVol).toHaveBeenNthCalledWith(1, 0.5 + VOLUME_STEP);
    expect(o.setVol).toHaveBeenNthCalledWith(2, 0.5 - VOLUME_STEP);

    press("m");
    press("f");
    press("p");
    expect(o.toggleMute).toHaveBeenCalledOnce();
    expect(o.toggleFullscreen).toHaveBeenCalledOnce();
    expect(o.togglePip).toHaveBeenCalledOnce();
  });

  it("jumps to a decile of the duration on digits, VOD only", () => {
    const o = setup();
    press("3");
    expect(o.seekTo).toHaveBeenCalledWith(180);

    const live = setup({ isLive: true });
    press("3");
    expect(live.seekTo).not.toHaveBeenCalled();
  });

  it("cycles caption modes except on live", () => {
    const o = setup();
    press("c");
    const update = vi.mocked(o.setCaptionMode).mock.calls[0][0];
    const order: CaptionMode[] = ["off", "source", "translation", "dual"];
    expect(order.map(update)).toEqual(["source", "translation", "dual", "off"]);

    const live = setup({ isLive: true });
    press("c");
    expect(live.setCaptionMode).not.toHaveBeenCalled();
  });

  it("steps frames only while paused", () => {
    const playing = setup({ playing: true });
    press(".");
    expect(playing.stepFrame).not.toHaveBeenCalled();
  });

  it("steps frames forward and back when paused", () => {
    const paused = setup({ playing: false });
    press(".");
    press(",");
    expect(paused.stepFrame).toHaveBeenNthCalledWith(1, true);
    expect(paused.stepFrame).toHaveBeenNthCalledWith(2, false);
  });

  it("closes the companion before anything else on Escape", () => {
    const o = setup({ companionOpen: true, cinema: true });
    expect(press("Escape").defaultPrevented).toBe(true);
    expect(o.closeCompanion).toHaveBeenCalledOnce();
    expect(o.setCinema).not.toHaveBeenCalled();
  });

  it("leaves cinema mode on Escape before anything else", () => {
    const cinema = setup({ cinema: true });
    press("Escape");
    expect(cinema.setCinema).toHaveBeenCalledOnce();
    expect(vi.mocked(cinema.setCinema).mock.calls[0][0](true)).toBe(false);
    expect(cinema.exitFullscreenIfActive).not.toHaveBeenCalled();
    expect(cinema.onClose).not.toHaveBeenCalled();
  });

  it("leaves fullscreen on Escape without closing the player", async () => {
    const o = setup({ exitFullscreenIfActive: vi.fn(async () => true) });
    press("Escape");
    await vi.waitFor(() => expect(o.exitFullscreenIfActive).toHaveBeenCalledOnce());
    await Promise.resolve();
    expect(o.onClose).not.toHaveBeenCalled();
  });

  it("closes the player on Escape when not fullscreen", async () => {
    const o = setup();
    press("Escape");
    await vi.waitFor(() => expect(o.onClose).toHaveBeenCalledOnce());
  });

  it("ignores keys typed into inputs and arrow keys on buttons", () => {
    const o = setup();
    const input = document.createElement("input");
    const button = document.createElement("button");
    document.body.append(input, button);
    press("k", input);
    press(" ", button);
    press("ArrowLeft", button);
    expect(o.togglePlay).not.toHaveBeenCalled();
    expect(o.seekStep).not.toHaveBeenCalled();

    press("m", button);
    expect(o.toggleMute).toHaveBeenCalledOnce();
  });

  it("ignores events another handler already took", () => {
    const o = setup();
    const event = new KeyboardEvent("keydown", { key: "k", bubbles: true, cancelable: true });
    event.preventDefault();
    document.body.dispatchEvent(event);
    expect(o.togglePlay).not.toHaveBeenCalled();
  });

  it("skips 10 seconds with Shift and passes key repeat through", () => {
    const o = setup();
    press("ArrowLeft", document.body, { shiftKey: true });
    press("ArrowRight", document.body, { shiftKey: true, repeat: true });
    expect(o.seekStep).toHaveBeenNthCalledWith(1, -SKIP_SECONDS, false);
    expect(o.seekStep).toHaveBeenNthCalledWith(2, SKIP_SECONDS, true);
  });

  it("doesn't seek or change speed on live", () => {
    const o = setup({ isLive: true });
    for (const key of ["ArrowLeft", "ArrowRight", "j", "l", "[", "]", "\\"]) press(key);
    expect(o.seekStep).not.toHaveBeenCalled();
    expect(o.flashSkip).not.toHaveBeenCalled();
    expect(o.stepSpeed).not.toHaveBeenCalled();
    expect(o.resetSpeed).not.toHaveBeenCalled();
  });

  it("steps and resets the speed", () => {
    const o = setup();
    press("[");
    press("]");
    press("\\");
    expect(o.stepSpeed).toHaveBeenNthCalledWith(1, -1);
    expect(o.stepSpeed).toHaveBeenNthCalledWith(2, 1);
    expect(o.resetSpeed).toHaveBeenCalledOnce();
  });

  it("opens the captions menu on Shift+C instead of cycling, live too", () => {
    const live = setup({ isLive: true });
    press("C", document.body, { shiftKey: true });
    expect(live.openCaptionMenu).toHaveBeenCalledOnce();
    expect(live.setCaptionMode).not.toHaveBeenCalled();
  });

  it("toggles the shortcut sheet on ?", () => {
    const o = setup();
    expect(press("?", document.body, { shiftKey: true }).defaultPrevented).toBe(true);
    expect(o.toggleHelp).toHaveBeenCalledOnce();
  });

  it("closes the shortcut sheet first on Escape", () => {
    const o = setup({ helpOpen: true, companionOpen: true, cinema: true });
    expect(press("Escape").defaultPrevented).toBe(true);
    expect(o.closeHelp).toHaveBeenCalledOnce();
    expect(o.closeCompanion).not.toHaveBeenCalled();
    expect(o.setCinema).not.toHaveBeenCalled();
  });

  it("handles every shortcut the help sheet lists", async () => {
    // One key per entry, and the option it must reach.
    const cases: Record<ShortcutId, [string, KeyboardEventInit, keyof PlayerKeyboardOptions]> = {
      playPause: ["k", {}, "togglePlay"],
      seek: ["ArrowRight", {}, "seekStep"],
      skip: ["l", {}, "seekStep"],
      jump: ["5", {}, "seekTo"],
      frame: [".", {}, "stepFrame"],
      speed: ["]", {}, "stepSpeed"],
      speedReset: ["\\", {}, "resetSpeed"],
      subDelay: ["x", {}, "stepSubDelay"],
      audioDelay: ["X", { shiftKey: true }, "stepAudioDelay"],
      nextEpisode: ["N", { shiftKey: true }, "playNextEpisode"],
      zap: ["PageUp", {}, "zapChannel"],
      guide: ["g", {}, "toggleGuide"],
      volume: ["ArrowUp", {}, "setVol"],
      mute: ["m", {}, "toggleMute"],
      captions: ["c", {}, "setCaptionMode"],
      captionsMenu: ["C", { shiftKey: true }, "openCaptionMenu"],
      cinema: ["t", {}, "setCinema"],
      fullscreen: ["f", {}, "toggleFullscreen"],
      pip: ["p", {}, "togglePip"],
      help: ["?", { shiftKey: true }, "toggleHelp"],
      back: ["Escape", {}, "onClose"],
    };
    expect(Object.keys(cases).sort()).toEqual(PLAYER_SHORTCUTS.map((s) => s.id).sort());
    for (const shortcut of PLAYER_SHORTCUTS) {
      const [key, init, option] = cases[shortcut.id];
      const o = setup({ playing: false, isLive: shortcut.liveOnly === true });
      press(key, document.body, init);
      await vi.waitFor(() => expect(o[option]).toHaveBeenCalled());
      cleanup();
    }
  });

  it("toggles the guide with G on live TV only", () => {
    const vod = setup();
    press("g");
    expect(vod.toggleGuide).not.toHaveBeenCalled();
    cleanup();

    const unavailable = setup({ isLive: true, toggleGuide: undefined });
    expect(press("g").defaultPrevented).toBe(false);
    cleanup();

    const live = setup({ isLive: true });
    expect(press("G").defaultPrevented).toBe(true);
    press("g", document.body, { repeat: true });
    expect(live.toggleGuide).toHaveBeenCalledOnce();
    expect(unavailable.zapChannel).not.toHaveBeenCalled();
  });

  it("closes the guide on Escape before the companion, cinema or the player", () => {
    const o = setup({ isLive: true, guideOpen: true, companionOpen: true, cinema: true });
    expect(press("Escape").defaultPrevented).toBe(true);
    expect(o.closeGuide).toHaveBeenCalledOnce();
    expect(o.closeCompanion).not.toHaveBeenCalled();
    expect(o.setCinema).not.toHaveBeenCalled();
    expect(o.onClose).not.toHaveBeenCalled();
  });

  it("leaves Page Up and Page Down to the guide while it is open", () => {
    const o = setup({ isLive: true, guideOpen: true });
    expect(press("PageUp").defaultPrevented).toBe(false);
    press("PageDown");
    expect(o.zapChannel).not.toHaveBeenCalled();
  });

  it("ignores player keys while the shortcut sheet is open, except ?", () => {
    const o = setup({ helpOpen: true });
    for (const key of ["k", "f", "t", "5", "ArrowRight", "m"]) press(key);
    expect(o.togglePlay).not.toHaveBeenCalled();
    expect(o.toggleFullscreen).not.toHaveBeenCalled();
    expect(o.setCinema).not.toHaveBeenCalled();
    expect(o.seekTo).not.toHaveBeenCalled();
    expect(o.seekStep).not.toHaveBeenCalled();
    expect(o.toggleMute).not.toHaveBeenCalled();
    press("?", document.body, { shiftKey: true });
    expect(o.toggleHelp).toHaveBeenCalledOnce();
  });

  it("shifts subtitles with Z/X and audio with Shift, VOD only", () => {
    const o = setup();
    press("z");
    press("x");
    press("Z", document.body, { shiftKey: true });
    press("X", document.body, { shiftKey: true });
    expect(o.stepSubDelay).toHaveBeenNthCalledWith(1, -1);
    expect(o.stepSubDelay).toHaveBeenNthCalledWith(2, 1);
    expect(o.stepAudioDelay).toHaveBeenNthCalledWith(1, -1);
    expect(o.stepAudioDelay).toHaveBeenNthCalledWith(2, 1);

    const live = setup({ isLive: true });
    press("x");
    expect(live.stepSubDelay).not.toHaveBeenCalled();
  });

  it("leaves Cmd, Ctrl and Alt chords alone", () => {
    const o = setup();
    press("z", document.body, { metaKey: true });
    press("m", document.body, { metaKey: true });
    press("c", document.body, { ctrlKey: true });
    press("k", document.body, { altKey: true });
    expect(o.stepSubDelay).not.toHaveBeenCalled();
    expect(o.toggleMute).not.toHaveBeenCalled();
    expect(o.setCaptionMode).not.toHaveBeenCalled();
    expect(o.togglePlay).not.toHaveBeenCalled();
  });

  it("treats Caps Lock Z as the subtitle key", () => {
    const o = setup();
    press("Z");
    expect(o.stepSubDelay).toHaveBeenCalledWith(-1);
    expect(o.stepAudioDelay).not.toHaveBeenCalled();
  });

  it("plays the next episode on Shift+N only, and only when there is one", () => {
    const o = setup();
    press("n");
    expect(o.playNextEpisode).not.toHaveBeenCalled();
    press("N", document.body, { shiftKey: true });
    expect(o.playNextEpisode).toHaveBeenCalledOnce();
    cleanup();
    const none = setup({ playNextEpisode: undefined });
    expect(press("N", document.body, { shiftKey: true }).defaultPrevented).toBe(false);
    expect(none.togglePlay).not.toHaveBeenCalled();
  });

  it("switches channels with Page Up/Down on live only", () => {
    const live = setup({ isLive: true });
    press("PageUp");
    press("PageDown");
    expect(live.zapChannel).toHaveBeenNthCalledWith(1, 1);
    expect(live.zapChannel).toHaveBeenNthCalledWith(2, -1);
    cleanup();
    const vod = setup();
    press("PageUp");
    expect(vod.zapChannel).not.toHaveBeenCalled();
  });
});

it("ignores held episode and live transition keys", () => {
  const episode = setup();
  press("N", document.body, { shiftKey: true, repeat: true });
  expect(episode.playNextEpisode).not.toHaveBeenCalled();
  cleanup();
  const live = setup({ isLive: true });
  press("PageUp", document.body, { repeat: true });
  press("PageDown", document.body, { repeat: true });
  expect(live.zapChannel).not.toHaveBeenCalled();
});
