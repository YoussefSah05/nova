import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { SeriesEpisode } from "@/types";

import { createPlaybackClock } from "./playbackClock";
import { SKIP_BUTTON_VISIBLE_MS, SkipChapterButton, UpNextCard } from "./UpNextCard";
import { neighbour, skippableChapterAt, upNextLeadSec, upNextStartSec } from "./upNext";

const invoke = vi.hoisted(() => vi.fn());
const fetchChannelsInGroup = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@/features/browse/queries", () => ({ fetchChannelsInGroup }));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const chapters = [
  { timeSec: 0, title: "Recap" },
  { timeSec: 60, title: "Opening" },
  { timeSec: 150, title: "Part 1" },
  { timeSec: 2_500, title: "End Credits" },
];

const episode: SeriesEpisode = {
  id: 9,
  sourceId: 1,
  seriesTitle: "Show",
  category: null,
  season: 1,
  episode: 4,
  episodeTitle: "The Return",
  logoUrl: null,
  addedAt: null,
  numbering: "seasonEpisode",
};

describe("up next timing", () => {
  it("leads by runtime and skips short items", () => {
    expect(upNextLeadSec(12 * 60)).toBe(20);
    expect(upNextLeadSec(30 * 60)).toBe(30);
    expect(upNextLeadSec(60 * 60)).toBe(40);
    for (const duration of [0, NaN, Infinity, 5 * 60])
      expect(upNextStartSec(duration, [])).toBeNull();
    expect(upNextStartSec(3_600, [])).toBe(3_560);
  });

  it("starts at a credits chapter in the last quarter", () => {
    expect(upNextStartSec(2_700, chapters)).toBe(2_500);
    // Credits too early in the runtime are not the end credits.
    expect(upNextStartSec(6_000, chapters)).toBe(5_960);
  });
});

describe("skippable chapters", () => {
  it("finds recap and intro chapters and where they end", () => {
    expect(skippableChapterAt(chapters, 10)).toEqual({ index: 0, label: "Skip recap", endSec: 60 });
    expect(skippableChapterAt(chapters, 61)).toEqual({
      index: 1,
      label: "Skip intro",
      endSec: 150,
    });
    expect(skippableChapterAt(chapters, 149.5)).toBeNull();
    expect(skippableChapterAt(chapters, 200)).toBeNull();
    expect(skippableChapterAt([{ timeSec: 0, title: "Intro" }], 5)).toBeNull();
  });

  it("wraps around a list", () => {
    expect(neighbour([1, 2, 3], 2, 1)).toBe(1);
    expect(neighbour([1, 2, 3], 0, -1)).toBe(3);
    expect(neighbour([1], 0, 1)).toBeNull();
    expect(neighbour([1, 2], -1, 1)).toBeNull();
  });
});

describe("UpNextCard", () => {
  it("shows near the end, plays, and stays dismissed for the item", () => {
    const clock = createPlaybackClock({ positionSec: 100, durationSec: 2_700 });
    const onPlay = vi.fn();
    const { rerender } = render(
      <UpNextCard clock={clock} chapters={chapters} next={episode} onPlay={onPlay} resetKey="a" />
    );
    expect(screen.queryByRole("region", { name: "Up next" })).toBeNull();
    act(() => clock.set({ positionSec: 2_510 }));
    expect(screen.getByText("S01E04 — The Return")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Play now" }));
    expect(onPlay).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss up next" }));
    expect(screen.queryByRole("region", { name: "Up next" })).toBeNull();
    rerender(
      <UpNextCard clock={clock} chapters={chapters} next={episode} onPlay={onPlay} resetKey="b" />
    );
    expect(screen.getByRole("region", { name: "Up next" })).toBeInTheDocument();
  });
  it("returns focus to the player surface on dismissal and hides without a next episode", () => {
    const clock = createPlaybackClock({ positionSec: 2_510, durationSec: 2_700 });
    const { rerender } = render(
      <div data-player-surface tabIndex={-1} data-testid="surface">
        <UpNextCard
          clock={clock}
          chapters={chapters}
          next={episode}
          onPlay={vi.fn()}
          resetKey="a"
        />
      </div>
    );
    const dismiss = screen.getByRole("button", { name: "Dismiss up next" });
    dismiss.focus();
    fireEvent.click(dismiss);
    expect(screen.getByTestId("surface")).toHaveFocus();
    rerender(
      <UpNextCard clock={clock} chapters={chapters} next={null} onPlay={vi.fn()} resetKey="b" />
    );
    expect(screen.queryByRole("region", { name: "Up next" })).toBeNull();
  });
});

describe("SkipChapterButton", () => {
  it("offers the skip, seeks to the chapter end and hides after a while", () => {
    vi.useFakeTimers();
    const clock = createPlaybackClock({ positionSec: 65, durationSec: 2_700 });
    const onSkip = vi.fn();
    const { rerender } = render(
      <SkipChapterButton
        clock={clock}
        chapters={chapters}
        controlsVisible={false}
        onSkip={onSkip}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Skip intro" }));
    expect(onSkip).toHaveBeenCalledWith(150);
    act(() => vi.advanceTimersByTime(SKIP_BUTTON_VISIBLE_MS));
    expect(screen.queryByRole("button", { name: "Skip intro" })).toBeNull();
    rerender(
      <SkipChapterButton clock={clock} chapters={chapters} controlsVisible onSkip={onSkip} />
    );
    expect(screen.getByRole("button", { name: "Skip intro" })).toBeInTheDocument();
    act(() => clock.set({ positionSec: 200 }));
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("useChannelZap", () => {
  const channel = (id: number) => ({
    id,
    key: `k${id}`,
    title: `Channel ${id}`,
    liveChannel: { key: `k${id}`, sourceId: 1, variants: [{ channelId: id }] },
  });

  it("opens the neighbouring channel of the group, wrapping around", async () => {
    const { useChannelZap } = await import("./liveChannelMedia");
    fetchChannelsInGroup.mockResolvedValue([channel(1), channel(2), channel(3)]);
    invoke.mockImplementation(async (_cmd: string, args: { channelKey: string }) => ({
      channelId: Number(args.channelKey.slice(1)),
      variantKey: null,
      channel: {
        title: "T",
        edition: null,
        logoUrl: null,
        family: "G",
        category: null,
        region: null,
        key: args.channelKey,
      },
    }));
    const onPlay = vi.fn();
    const { result } = renderHook(() =>
      useChannelZap({
        profileId: "p",
        sourceId: 1,
        media: { kind: "live", id: 3, title: "Channel 3", channelGroup: "G" },
        onPlay,
      })
    );
    await waitFor(() => expect(result.current.available).toBe(true));
    act(() => result.current.zap(1));
    await waitFor(() => expect(onPlay).toHaveBeenCalledWith(expect.objectContaining({ id: 1 })));
    expect(invoke).toHaveBeenCalledWith(
      "resolve_live_channel",
      expect.objectContaining({ channelKey: "k1" })
    );
  });
});

describe("transient player focus", () => {
  it("dismisses focused up-next with Escape and restores focus when seeking removes it", () => {
    const clock = createPlaybackClock({ positionSec: 2510, durationSec: 2700 });
    const { rerender } = render(
      <div data-player-surface tabIndex={-1} data-testid="surface">
        <UpNextCard
          clock={clock}
          chapters={chapters}
          next={episode}
          onPlay={vi.fn()}
          resetKey="a"
        />
      </div>
    );
    const button = screen.getByRole("button", { name: "Play now" });
    act(() => button.focus());
    fireEvent.keyDown(button, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Up next" })).toBeNull();
    expect(screen.getByTestId("surface")).toHaveFocus();
    rerender(
      <div data-player-surface tabIndex={-1} data-testid="surface">
        <UpNextCard
          clock={clock}
          chapters={chapters}
          next={episode}
          onPlay={vi.fn()}
          resetKey="b"
        />
      </div>
    );
    act(() => screen.getByRole("button", { name: "Play now" }).focus());
    act(() => clock.set({ positionSec: 100 }));
    expect(screen.getByTestId("surface")).toHaveFocus();
  });

  it("keeps a focused skip button past its timeout and restores focus at the chapter boundary", () => {
    vi.useFakeTimers();
    const clock = createPlaybackClock({ positionSec: 65, durationSec: 2700 });
    render(
      <div data-player-surface tabIndex={-1} data-testid="surface">
        <SkipChapterButton
          clock={clock}
          chapters={chapters}
          controlsVisible={false}
          onSkip={vi.fn()}
        />
      </div>
    );
    const skip = screen.getByRole("button", { name: "Skip intro" });
    act(() => skip.focus());
    act(() => vi.advanceTimersByTime(SKIP_BUTTON_VISIBLE_MS + 1));
    expect(skip).toHaveFocus();
    expect(skip).toBeInTheDocument();
    act(() => clock.set({ positionSec: 200 }));
    expect(screen.getByTestId("surface")).toHaveFocus();
  });
});
