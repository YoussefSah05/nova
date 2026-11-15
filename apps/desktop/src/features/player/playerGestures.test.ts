import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  HOLD_DELAY_MS,
  HOLD_SPEED,
  WHEEL_STEP_PX,
  createWheelAccumulator,
  useHoldToSpeed,
} from "./playerGestures";

describe("createWheelAccumulator", () => {
  it("turns vertical scroll over the video into volume steps, keeping the rest", () => {
    const wheel = createWheelAccumulator();
    expect(wheel.add("surface", 0, -(WHEEL_STEP_PX - 1))).toEqual({ volume: 0, seek: 0 });
    expect(wheel.add("surface", 0, -1)).toEqual({ volume: 1, seek: 0 });
    expect(wheel.add("surface", 0, WHEEL_STEP_PX * 2)).toEqual({ volume: -2, seek: 0 });
  });

  it("turns horizontal scroll over the video into seek steps", () => {
    const wheel = createWheelAccumulator();
    expect(wheel.add("surface", WHEEL_STEP_PX * 3, 5)).toEqual({ volume: 0, seek: 3 });
    expect(wheel.add("surface", -WHEEL_STEP_PX, 0)).toEqual({ volume: 0, seek: -1 });
  });

  it("drives the hovered control from the stronger axis", () => {
    const wheel = createWheelAccumulator();
    expect(wheel.add("seekbar", 0, -WHEEL_STEP_PX)).toEqual({ volume: 0, seek: 1 });
    expect(wheel.add("seekbar", WHEEL_STEP_PX, 0)).toEqual({ volume: 0, seek: 1 });
    expect(wheel.add("volume", -WHEEL_STEP_PX, 0)).toEqual({ volume: -1, seek: 0 });
    expect(wheel.add("volume", 0, -WHEEL_STEP_PX)).toEqual({ volume: 1, seek: 0 });
  });

  it("scales line deltas and forgets the rest on reset", () => {
    const wheel = createWheelAccumulator();
    expect(wheel.add("surface", 0, -3, 1).volume).toBe(1);
    wheel.add("surface", 0, -(WHEEL_STEP_PX - 1));
    wheel.reset();
    expect(wheel.add("surface", 0, -1).volume).toBe(0);
  });
});

describe("useHoldToSpeed", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function setup(enabled = true, speed = 1) {
    const setSpeed = vi.fn();
    const onEngage = vi.fn();
    const hook = renderHook(() =>
      useHoldToSpeed({ enabled, getSpeed: () => speed, setSpeed, onEngage })
    );
    return { hook, setSpeed, onEngage };
  }

  it("does nothing for a short press", () => {
    const { hook, setSpeed } = setup();
    act(() => hook.result.current.start());
    act(() => vi.advanceTimersByTime(HOLD_DELAY_MS - 1));
    let held = true;
    act(() => {
      held = hook.result.current.end();
    });
    expect(held).toBe(false);
    act(() => vi.advanceTimersByTime(HOLD_DELAY_MS));
    expect(setSpeed).not.toHaveBeenCalled();
  });

  it("plays at double speed while held and restores the speed on release", () => {
    const { hook, setSpeed, onEngage } = setup(true, 1.25);
    act(() => hook.result.current.start());
    act(() => vi.advanceTimersByTime(HOLD_DELAY_MS));
    expect(setSpeed).toHaveBeenCalledWith(HOLD_SPEED);
    expect(onEngage).toHaveBeenCalledOnce();
    let held = false;
    act(() => {
      held = hook.result.current.end();
    });
    expect(held).toBe(true);
    expect(setSpeed).toHaveBeenLastCalledWith(1.25);
  });

  it("stays off while disabled", () => {
    const { hook, setSpeed } = setup(false);
    act(() => hook.result.current.start());
    act(() => vi.advanceTimersByTime(HOLD_DELAY_MS * 2));
    expect(setSpeed).not.toHaveBeenCalled();
    expect(hook.result.current.end()).toBe(false);
  });

  it("ignores a second start while engaged and keeps the original speed", () => {
    const { hook, setSpeed } = setup(true, 1);
    act(() => hook.result.current.start());
    act(() => vi.advanceTimersByTime(HOLD_DELAY_MS));
    act(() => hook.result.current.start());
    act(() => vi.advanceTimersByTime(HOLD_DELAY_MS));
    expect(setSpeed).toHaveBeenCalledTimes(1);
    act(() => {
      hook.result.current.end();
    });
    expect(setSpeed).toHaveBeenLastCalledWith(1);
  });
});
