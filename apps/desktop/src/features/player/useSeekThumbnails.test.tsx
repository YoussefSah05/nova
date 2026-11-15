import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createPlaybackClock } from "./playbackClock";
import { useSeekThumbnails } from "./useSeekThumbnails";

const invoke = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => undefined));
const handlers = vi.hoisted(() => new Map<string, (event: { payload: unknown }) => void>());
const unlisten = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, handler: (event: { payload: unknown }) => void) => {
    handlers.set(name, handler);
    return unlisten;
  }),
}));

beforeEach(() => {
  invoke.mockClear();
  unlisten.mockClear();
  handlers.clear();
});
afterEach(cleanup);

function setup(kind: "vod" | "live" = "vod", durationSec = 0) {
  const clock = createPlaybackClock({ durationSec });
  const hook = renderHook(
    ({ mediaId, enabled }: { mediaId: number; enabled: boolean }) =>
      useSeekThumbnails({ profileId: "p", mediaKind: kind, mediaId, clock, enabled }),
    { initialProps: { mediaId: 7, enabled: true } }
  );
  return { clock, hook };
}

const startCall = () => invoke.mock.calls.find(([command]) => command === "start_seek_thumbnails");

describe("useSeekThumbnails", () => {
  it("starts once the runtime is known and collects tiles for its own session", async () => {
    const { clock, hook } = setup();
    expect(startCall()).toBeUndefined();
    act(() => clock.set({ durationSec: 5_400 }));
    await waitFor(() => expect(startCall()).toBeDefined());
    const args = startCall()![1] as { sessionId: string; durationSec: number; mediaId: number };
    expect(args).toMatchObject({ mediaKind: "vod", mediaId: 7, durationSec: 5_400 });

    const emit = handlers.get("player:thumbnail")!;
    act(() => emit({ payload: { sessionId: "other", count: 10, index: 0, dataUrl: "x" } }));
    expect(hook.result.current.count).toBe(0);
    act(() =>
      emit({ payload: { sessionId: args.sessionId, count: 10, index: 4, dataUrl: "tile" } })
    );
    expect(hook.result.current.images[4]).toBe("tile");

    // A later runtime estimate does not restart the set.
    act(() => clock.set({ durationSec: 5_401 }));
    expect(invoke.mock.calls.filter(([c]) => c === "start_seek_thumbnails")).toHaveLength(1);
  });

  it("stops and clears on a media change", async () => {
    const { hook } = setup("vod", 5_400);
    await waitFor(() => expect(startCall()).toBeDefined());
    const first = (startCall()![1] as { sessionId: string }).sessionId;
    act(() =>
      handlers.get("player:thumbnail")!({
        payload: { sessionId: first, count: 10, index: 0, dataUrl: "a" },
      })
    );
    hook.rerender({ mediaId: 8, enabled: true });
    expect(hook.result.current.count).toBe(0);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("stop_seek_thumbnails", undefined));
    expect(unlisten).toHaveBeenCalled();
  });

  it("keeps the set through a rebuffer", async () => {
    const { hook } = setup("vod", 5_400);
    await waitFor(() => expect(startCall()).toBeDefined());
    const first = (startCall()![1] as { sessionId: string }).sessionId;
    act(() =>
      handlers.get("player:thumbnail")!({
        payload: { sessionId: first, count: 10, index: 2, dataUrl: "c" },
      })
    );
    // The player leaves "ready" while buffering, then comes back.
    hook.rerender({ mediaId: 7, enabled: false });
    hook.rerender({ mediaId: 7, enabled: true });
    await Promise.resolve();
    expect(hook.result.current.images[2]).toBe("c");
    expect(invoke.mock.calls.map(([c]) => c)).toEqual(["start_seek_thumbnails"]);
  });

  it("waits for the player before starting", async () => {
    const { hook } = setup("vod", 5_400);
    hook.rerender({ mediaId: 9, enabled: false });
    await Promise.resolve();
    const starts = () => invoke.mock.calls.filter(([c]) => c === "start_seek_thumbnails");
    const before = starts().length;
    hook.rerender({ mediaId: 9, enabled: true });
    await waitFor(() => expect(starts().length).toBe(before + 1));
  });

  it("does nothing for live channels", async () => {
    setup("live", 5_400);
    await Promise.resolve();
    expect(invoke).not.toHaveBeenCalled();
  });
});
