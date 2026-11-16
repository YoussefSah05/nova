import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createRemoteStore, INTENT_HOLD_MS, SEEK_HOLD_MS, type RemoteReport } from "./remoteStore";

let clock = 0;
const now = () => clock;

function report(overrides: Partial<RemoteReport> = {}): RemoteReport {
  return {
    positionSec: 100,
    durationSec: 600,
    paused: false,
    buffering: false,
    loading: false,
    volume: 0.5,
    muted: false,
    ...overrides,
  };
}

beforeEach(() => {
  clock = 0;
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe("remote store", () => {
  it("shows a pause at once and keeps it until the TV reports it", () => {
    const store = createRemoteStore(now);
    store.report(report());
    store.askPaused(true);
    expect(store.get()?.paused).toBe(true);
    // A report from before the TV paused doesn't undo it.
    clock = 300;
    store.report(report({ positionSec: 100.3 }));
    expect(store.get()?.paused).toBe(true);
    // The TV paused: its reports lead again.
    store.report(report({ paused: true }));
    store.report(report({ paused: false }));
    expect(store.get()?.paused).toBe(false);
  });

  it("shows the TV's state again when it never confirms", () => {
    const store = createRemoteStore(now);
    const listener = vi.fn();
    store.subscribe(listener);
    store.report(report());
    store.askPaused(true);
    clock = INTENT_HOLD_MS + 1;
    vi.advanceTimersByTime(INTENT_HOLD_MS + 2);
    expect(store.get()?.paused).toBe(false);
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it("holds a seek target, moving on with playback, until the TV gets there", () => {
    const store = createRemoteStore(now);
    store.report(report({ positionSec: 100 }));
    store.askSeek(400);
    expect(store.get()?.positionSec).toBe(400);
    clock = 1_000;
    store.report(report({ positionSec: 101 }));
    expect(store.get()?.positionSec).toBe(401);
    store.report(report({ positionSec: 400.5 }));
    clock = 1_250;
    store.report(report({ positionSec: 400.75 }));
    expect(store.get()?.positionSec).toBe(400.75);
  });

  it("accumulates repeated skips from the held target", () => {
    const store = createRemoteStore(now);
    store.report(report({ positionSec: 100, paused: true }));
    store.askSeek((store.get()?.positionSec ?? 0) + 10);
    store.askSeek((store.get()?.positionSec ?? 0) + 10);
    expect(store.get()?.positionSec).toBe(120);
  });

  it("drops a seek the TV never reaches", () => {
    const store = createRemoteStore(now);
    store.report(report({ positionSec: 100, paused: true }));
    store.askSeek(500);
    clock = SEEK_HOLD_MS + 1;
    vi.advanceTimersByTime(SEEK_HOLD_MS + 2);
    expect(store.get()?.positionSec).toBe(100);
  });

  it("holds volume and mute until the TV reports them", () => {
    const store = createRemoteStore(now);
    store.report(report({ volume: 0.5 }));
    store.askVolume(0.8);
    store.askMuted(true);
    store.report(report({ volume: 0.5, muted: false }));
    expect(store.get()).toMatchObject({ volume: 0.8, muted: true });
    store.report(report({ volume: 0.8, muted: true }));
    store.report(report({ volume: 0.3, muted: false }));
    expect(store.get()).toMatchObject({ volume: 0.3, muted: false });
  });

  it("keeps a route without volume at none", () => {
    const store = createRemoteStore(now);
    store.report(report({ volume: null, muted: null }));
    store.askVolume(0.9);
    expect(store.get()?.volume).toBeNull();
  });

  it("is empty before the first report and after a reset", () => {
    const store = createRemoteStore(now);
    expect(store.get()).toBeNull();
    store.report(report());
    store.reset();
    expect(store.get()).toBeNull();
  });
});
