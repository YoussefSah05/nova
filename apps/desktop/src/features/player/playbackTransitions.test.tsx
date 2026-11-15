import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SeriesEpisode } from "@/types";
import { useNextEpisode, useEpisodeAdvance } from "./useNextEpisode";
import { useChannelZap } from "./liveChannelMedia";
import type { PlayMedia } from "./playerTypes";

const { invoke, fetchChannelsInGroup } = vi.hoisted(() => ({
  invoke: vi.fn(),
  fetchChannelsInGroup: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@/features/browse/queries", () => ({ fetchChannelsInGroup }));
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
afterEach(cleanup);
beforeEach(() => vi.resetAllMocks());

const next = { id: 9 } as SeriesEpisode;
describe("next episode lifecycle", () => {
  it("ignores stale replies, hides the previous result and handles a final episode", async () => {
    const first = deferred<SeriesEpisode | null>();
    const second = deferred<SeriesEpisode | null>();
    invoke.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { result, rerender } = renderHook(({ id }) => useNextEpisode("p", "episode", id), {
      initialProps: { id: 1 },
    });
    rerender({ id: 2 });
    await act(async () => first.resolve(next));
    expect(result.current).toBeNull();
    await act(async () => second.resolve(next));
    expect(result.current).toEqual(next);
    invoke.mockResolvedValue(null);
    rerender({ id: 3 });
    expect(result.current).toBeNull();
    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(3));
  });
  it("suppresses a reply after unmount", async () => {
    const pending = deferred<SeriesEpisode | null>();
    invoke.mockReturnValue(pending.promise);
    const { unmount } = renderHook(() => useNextEpisode("p", "episode", 1));
    unmount();
    await act(async () => pending.resolve(next));
  });
  it("shares the duplicate-action gate and resets it for the next item", () => {
    const advance = vi.fn();
    const { result, rerender } = renderHook(({ key }) => useEpisodeAdvance(key, advance), {
      initialProps: { key: "p:1" },
    });
    act(() => {
      result.current?.();
      result.current?.();
    });
    expect(advance).toHaveBeenCalledTimes(1);
    rerender({ key: "p:2" });
    act(() => result.current?.());
    expect(advance).toHaveBeenCalledTimes(2);
  });
});

const channels = [1, 2].map((id) => ({
  id,
  liveChannel: { key: `k${id}`, sourceId: 1, variants: [{ channelId: id }] },
}));
const target = {
  channelId: 2,
  variantKey: null,
  channel: { title: "Two", key: "k2", family: "G" },
};
const media: PlayMedia = { kind: "live", id: 1, title: "One", channelGroup: "G" };
describe("channel transition lifecycle", () => {
  for (const change of ["profile", "source", "item", "kind", "unmount"] as const) {
    it(`ignores a pending resolution after ${change} changes`, async () => {
      fetchChannelsInGroup.mockResolvedValue(channels);
      const pending = deferred<typeof target>();
      invoke.mockReturnValue(pending.promise);
      const play = vi.fn();
      const error = vi.fn();
      const { result, rerender, unmount } = renderHook(
        (props) => useChannelZap({ ...props, onPlay: play, onError: error }),
        { initialProps: { profileId: "p", sourceId: 1, media } }
      );
      await waitFor(() => expect(result.current.available).toBe(true));
      act(() => {
        result.current.zap(1);
        result.current.zap(1);
      });
      expect(invoke).toHaveBeenCalledTimes(1);
      if (change === "unmount") unmount();
      else
        rerender({
          profileId: change === "profile" ? "q" : "p",
          sourceId: change === "source" ? 2 : 1,
          media:
            change === "item"
              ? { ...media, id: 2 }
              : change === "kind"
                ? { ...media, kind: "vod" }
                : media,
        });
      await act(async () => pending.resolve(target));
      expect(play).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
    });
  }
  it("keeps playback on failure, reports it and allows retry", async () => {
    fetchChannelsInGroup.mockResolvedValue(channels);
    invoke.mockRejectedValueOnce(new Error("private provider URL")).mockResolvedValueOnce(target);
    const play = vi.fn();
    const error = vi.fn();
    const { result } = renderHook(() =>
      useChannelZap({ profileId: "p", sourceId: 1, media, onPlay: play, onError: error })
    );
    await waitFor(() => expect(result.current.available).toBe(true));
    act(() => result.current.zap(1));
    await waitFor(() => expect(error).toHaveBeenCalledOnce());
    expect(play).not.toHaveBeenCalled();
    expect(error.mock.calls[0][0]).not.toContain("private provider URL");
    act(() => result.current.zap(1));
    await waitFor(() => expect(play).toHaveBeenCalledOnce());
  });
  it("does nothing for a single-channel group", async () => {
    fetchChannelsInGroup.mockResolvedValue(channels.slice(0, 1));
    const { result } = renderHook(() =>
      useChannelZap({ profileId: "p", sourceId: 1, media, onPlay: vi.fn() })
    );
    await act(async () => undefined);
    act(() => result.current.zap(1));
    expect(result.current.available).toBe(false);
    expect(invoke).not.toHaveBeenCalled();
  });
});
