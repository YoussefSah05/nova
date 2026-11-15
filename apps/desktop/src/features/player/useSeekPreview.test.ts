import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createPlaybackClock } from "./playbackClock";
import {
  HOLD_ACCELERATION,
  MAX_HOLD_STEP_SEC,
  MAX_HOLD_STEP_SHARE,
  SEEK_COMMIT_DELAY_MS,
  SEEK_SETTLE_MS,
  useSeekPreview,
} from "./useSeekPreview";

function setup(position = 100, duration = 600, enabled = true) {
  const clock = createPlaybackClock({ positionSec: position, durationSec: duration });
  const seekTo = vi.fn();
  const hook = renderHook(
    ({ resetKey }: { resetKey: string }) => useSeekPreview({ clock, seekTo, enabled, resetKey }),
    { initialProps: { resetKey: "a" } }
  );
  return { clock, seekTo, hook };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("useSeekPreview", () => {
  it("coalesces a burst of presses into one seek", () => {
    const { seekTo, hook } = setup();
    act(() => {
      hook.result.current.nudge(5);
      hook.result.current.nudge(5);
      hook.result.current.nudge(-10);
      hook.result.current.nudge(10);
    });
    expect(hook.result.current.target).toBe(110);
    act(() => vi.advanceTimersByTime(SEEK_COMMIT_DELAY_MS - 1));
    expect(seekTo).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(seekTo).toHaveBeenCalledOnce();
    expect(seekTo).toHaveBeenCalledWith(110);
  });

  it("clamps the target to the start and the duration", () => {
    const { seekTo, hook } = setup(3, 600);
    act(() => hook.result.current.nudge(-10));
    expect(hook.result.current.target).toBe(0);
    act(() => hook.result.current.nudge(1_000));
    expect(hook.result.current.target).toBe(600);
    act(() => vi.advanceTimersByTime(SEEK_COMMIT_DELAY_MS));
    expect(seekTo).toHaveBeenCalledWith(600);
  });

  it("grows a held key's step and caps it at a share of the duration", () => {
    const { hook } = setup(0, 100);
    act(() => hook.result.current.nudge(5));
    act(() => hook.result.current.nudge(5, true));
    expect(hook.result.current.target).toBeCloseTo(5 + 5 * HOLD_ACCELERATION);
    for (let i = 0; i < 100; i++) act(() => hook.result.current.nudge(5, true));
    const before = hook.result.current.target ?? 0;
    act(() => hook.result.current.nudge(-5));
    // A fresh press in the other direction starts from the base step again.
    expect(hook.result.current.target).toBeCloseTo(before - 5);
    // The cap: 10% of 100 s.
    const { hook: capped } = setup(0, 100);
    act(() => capped.result.current.nudge(5));
    for (let i = 0; i < 60; i++) act(() => capped.result.current.nudge(5, true));
    const a = capped.result.current.target ?? 0;
    act(() => capped.result.current.nudge(5, true));
    expect((capped.result.current.target ?? 0) - a).toBeLessThanOrEqual(
      100 * MAX_HOLD_STEP_SHARE + 1e-9
    );
  });

  it("keeps the target shown until the player reports it, then clears", () => {
    const { clock, hook } = setup();
    act(() => hook.result.current.nudge(30));
    act(() => vi.advanceTimersByTime(SEEK_COMMIT_DELAY_MS));
    expect(hook.result.current.target).toBe(130);
    act(() => clock.set({ positionSec: 100.5 }));
    expect(hook.result.current.target).toBe(130);
    act(() => clock.set({ positionSec: 130.2 }));
    expect(hook.result.current.target).toBeNull();
  });

  it("gives up waiting for the player after the settle time", () => {
    const { hook } = setup();
    act(() => hook.result.current.nudge(30));
    act(() => vi.advanceTimersByTime(SEEK_COMMIT_DELAY_MS + SEEK_SETTLE_MS));
    expect(hook.result.current.target).toBeNull();
  });

  it("continues from a seek still in flight", () => {
    const { seekTo, hook } = setup();
    act(() => hook.result.current.nudge(30));
    act(() => vi.advanceTimersByTime(SEEK_COMMIT_DELAY_MS));
    act(() => hook.result.current.nudge(10));
    expect(hook.result.current.target).toBe(140);
    act(() => vi.advanceTimersByTime(SEEK_COMMIT_DELAY_MS));
    expect(seekTo).toHaveBeenLastCalledWith(140);
  });

  it("drops a pending target on cancel and on a reset key change", () => {
    const { seekTo, hook } = setup();
    act(() => hook.result.current.nudge(30));
    act(() => hook.result.current.cancel());
    expect(hook.result.current.target).toBeNull();
    act(() => hook.result.current.nudge(30));
    hook.rerender({ resetKey: "b" });
    act(() => vi.advanceTimersByTime(SEEK_COMMIT_DELAY_MS * 2));
    expect(seekTo).not.toHaveBeenCalled();
    expect(hook.result.current.target).toBeNull();
  });

  it("does nothing while disabled", () => {
    const { seekTo, hook } = setup(100, 600, false);
    act(() => hook.result.current.nudge(30));
    act(() => vi.advanceTimersByTime(SEEK_COMMIT_DELAY_MS));
    expect(hook.result.current.target).toBeNull();
    expect(seekTo).not.toHaveBeenCalled();
  });

  it("caps a held key's step while the duration is unknown", () => {
    const { hook } = setup(0, 0);
    act(() => hook.result.current.nudge(5));
    for (let i = 0; i < 200; i++) act(() => hook.result.current.nudge(5, true));
    const a = hook.result.current.target ?? 0;
    act(() => hook.result.current.nudge(5, true));
    expect((hook.result.current.target ?? 0) - a).toBeCloseTo(MAX_HOLD_STEP_SEC);
  });
});
