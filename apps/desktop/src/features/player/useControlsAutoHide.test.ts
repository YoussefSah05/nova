import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CONTROLS_HIDE_DELAY_MS, useControlsAutoHide } from "./useControlsAutoHide";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});

function setup(initial: { playing: boolean; menuOpen?: boolean }) {
  const container = document.createElement("div");
  document.body.append(container);
  const containerRef = { current: container };
  const hook = renderHook(
    ({ playing, menuOpen }: { playing: boolean; menuOpen: boolean }) =>
      useControlsAutoHide({ playing, menuOpen, containerRef }),
    { initialProps: { playing: initial.playing, menuOpen: initial.menuOpen ?? false } }
  );
  return { ...hook, container };
}

describe("useControlsAutoHide", () => {
  it("hides the controls after the delay while playing", () => {
    const { result } = setup({ playing: true });
    expect(result.current.controlsVisible).toBe(true);

    act(() => vi.advanceTimersByTime(CONTROLS_HIDE_DELAY_MS - 1));
    expect(result.current.controlsVisible).toBe(true);
    act(() => vi.advanceTimersByTime(1));
    expect(result.current.controlsVisible).toBe(false);
  });

  it("shows them again on activity and restarts the delay", () => {
    const { result } = setup({ playing: true });
    act(() => vi.advanceTimersByTime(CONTROLS_HIDE_DELAY_MS));
    expect(result.current.controlsVisible).toBe(false);

    act(() => result.current.revealControls());
    expect(result.current.controlsVisible).toBe(true);
    act(() => vi.advanceTimersByTime(CONTROLS_HIDE_DELAY_MS - 1));
    expect(result.current.controlsVisible).toBe(true);
    act(() => vi.advanceTimersByTime(1));
    expect(result.current.controlsVisible).toBe(false);
  });

  it("keeps them up while paused and shows them when playback pauses", () => {
    const { result, rerender } = setup({ playing: true });
    act(() => vi.advanceTimersByTime(CONTROLS_HIDE_DELAY_MS));
    expect(result.current.controlsVisible).toBe(false);

    rerender({ playing: false, menuOpen: false });
    expect(result.current.controlsVisible).toBe(true);
    act(() => vi.advanceTimersByTime(CONTROLS_HIDE_DELAY_MS * 3));
    expect(result.current.controlsVisible).toBe(true);
  });

  it("keeps them up while a menu is open, and re-arms when it closes", () => {
    const { result, rerender } = setup({ playing: true, menuOpen: true });
    act(() => vi.advanceTimersByTime(CONTROLS_HIDE_DELAY_MS * 2));
    expect(result.current.controlsVisible).toBe(true);

    rerender({ playing: true, menuOpen: false });
    act(() => vi.advanceTimersByTime(CONTROLS_HIDE_DELAY_MS));
    expect(result.current.controlsVisible).toBe(false);
  });

  it("asks isPlayingNow whether playback runs when activity happens", () => {
    const container = document.createElement("div");
    const containerRef = { current: container };
    let running = false;
    const isPlayingNow = () => running;
    const { result } = renderHook(() =>
      useControlsAutoHide({ playing: true, menuOpen: false, containerRef, isPlayingNow })
    );
    act(() => vi.advanceTimersByTime(CONTROLS_HIDE_DELAY_MS));
    expect(result.current.controlsVisible).toBe(true);

    running = true;
    act(() => result.current.revealControls());
    act(() => vi.advanceTimersByTime(CONTROLS_HIDE_DELAY_MS));
    expect(result.current.controlsVisible).toBe(false);
  });

  it("keeps them up while focus is inside the controls", () => {
    const { result, container } = setup({ playing: true });
    const controls = document.createElement("div");
    controls.setAttribute("data-controls", "");
    const button = document.createElement("button");
    controls.append(button);
    container.append(controls);
    button.focus();

    act(() => vi.advanceTimersByTime(CONTROLS_HIDE_DELAY_MS));
    expect(result.current.controlsVisible).toBe(true);
  });
});
