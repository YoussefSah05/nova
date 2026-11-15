import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  DEFAULT_CAPTION_STYLE,
  DEFAULT_PROFILE_SETTINGS,
  type LiveChannelSummary,
  type SeriesEpisode,
} from "@/types";
import { PlayerModal } from "./PlayerModal";
import type { NativePlayerState, PlayMedia } from "./playerTypes";

const { invoke, listeners } = vi.hoisted(() => ({
  invoke: vi.fn(),
  listeners: new Map<string, Set<(event: { payload: unknown }) => void>>(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, callback: (event: { payload: unknown }) => void) => {
    const set = listeners.get(name) ?? new Set();
    set.add(callback);
    listeners.set(name, set);
    return () => {
      set.delete(callback);
    };
  }),
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isFullscreen: async () => false,
    onResized: async () => () => undefined,
    setFullscreen: async () => undefined,
  }),
}));

const episode: PlayMedia = { kind: "episode", id: 1, title: "P4 Series" };
const next: SeriesEpisode = {
  id: 2,
  sourceId: 1,
  seriesTitle: "P4 Series",
  season: 1,
  episode: 2,
  episodeTitle: "Next",
  category: null,
  logoUrl: null,
  addedAt: null,
  numbering: "seasonEpisode",
};
const channel = (id: number): LiveChannelSummary => ({
  key: `c${id}`,
  sourceId: 1,
  family: "lab",
  title: `Lab ${id}`,
  edition: "Unknown",
  language: null,
  country: null,
  number: id,
  representativeId: id,
  logoUrl: null,
  category: null,
  region: null,
  isFavorite: false,
  isInWatchlist: false,
  variants: [
    {
      variantKey: `v${id}`,
      channelId: id,
      rawName: `Lab ${id}`,
      quality: null,
      codecs: [],
      recentlyFailed: false,
      lastSuccessAt: null,
    },
  ],
});
let state: NativePlayerState;
let resolveChannelFails = false;
let qc: QueryClient;
beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  vi.clearAllMocks();
  listeners.clear();
  resolveChannelFails = false;
  qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  state = {
    token: "session-1",
    engine: "mpv",
    phase: "playing",
    positionSec: 2,
    durationSec: 660,
    volume: 0.5,
    muted: false,
    speed: 1,
    seekable: true,
    audioTrackId: null,
    subTrackId: null,
    videoTrackId: 1,
    tracks: [],
    error: null,
    chapters: [
      { timeSec: 0, title: "Recap" },
      { timeSec: 8, title: "Intro" },
      { timeSec: 25, title: "Main" },
      { timeSec: 630, title: "End Credits" },
    ],
  };
  invoke.mockImplementation(async (command: string, args: Record<string, unknown> = {}) => {
    switch (command) {
      case "get_profile_settings":
        return DEFAULT_PROFILE_SETTINGS;
      case "get_caption_style":
        return DEFAULT_CAPTION_STYLE;
      case "mpv_open_stream":
        state = { ...state, token: `session-${args.mediaId}` };
        return { token: state.token, embedded: true };
      case "mpv_player_state":
        return state;
      case "playback_caption_position":
        return state.positionSec;
      case "get_next_episode":
        return args.episodeId === 1 ? next : null;
      case "list_live_channels":
        return [channel(1), channel(2)];
      case "get_live_channel":
        return channel(Number(args.channelId));
      case "epg_channels_now_and_next":
        return [];
      case "epg_guide":
        return (args.channelIds as number[]).map((channelId) => ({ channelId, programs: [] }));
      case "resolve_live_channel":
        if (resolveChannelFails) throw new Error("private provider detail");
        return { channel: channel(2), channelId: 2, variantKey: "v2" };
      default:
        return null;
    }
  });
});
afterEach(async () => {
  cleanup();
  qc.clear();
  vi.unstubAllGlobals();
  await act(async () => undefined);
});
function player(media: PlayMedia, onPlayMedia = vi.fn(), onClose = vi.fn()) {
  return (
    <QueryClientProvider client={qc}>
      <TooltipProvider>
        <PlayerModal
          profileId="p4"
          sourceId={1}
          media={media}
          onClose={onClose}
          onPlayMedia={onPlayMedia}
        />
      </TooltipProvider>
    </QueryClientProvider>
  );
}
function report(patch: Partial<NativePlayerState>) {
  state = { ...state, ...patch };
  act(() => {
    for (const callback of listeners.get("mpv:state") ?? []) callback({ payload: state });
  });
}
const settleSeek = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 350));
  });

describe("P4 in the full player with simulated native IPC", () => {
  it("skips recap and intro without a pending keyboard seek undoing the action", async () => {
    render(player(episode));
    await screen.findByRole("button", { name: "Skip recap" });
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    fireEvent.click(screen.getByRole("button", { name: "Skip recap" }));
    await settleSeek();
    expect(invoke.mock.calls.filter(([cmd]) => cmd === "mpv_seek_absolute")).toEqual([
      ["mpv_seek_absolute", { token: "session-1", positionSec: 8 }],
    ]);
    report({ positionSec: 9 });
    fireEvent.click(screen.getByRole("button", { name: "Skip intro" }));
    expect(invoke).toHaveBeenCalledWith("mpv_seek_absolute", {
      token: "session-1",
      positionSec: 25,
    });
  });

  it("advances once across button and shortcut, cancels pending seeks and clears the card on the final episode", async () => {
    const play = vi.fn();
    const { rerender } = render(player(episode, play));
    await screen.findByRole("button", { name: "Skip recap" });
    report({ positionSec: 631 });
    await screen.findByRole("button", { name: "Play now" });
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    fireEvent.click(screen.getByRole("button", { name: "Play now" }));
    fireEvent.keyDown(document.body, { key: "N", shiftKey: true });
    await settleSeek();
    expect(play).toHaveBeenCalledOnce();
    expect(play).toHaveBeenCalledWith(expect.objectContaining({ kind: "episode", id: 2 }));
    expect(invoke.mock.calls.filter(([cmd]) => cmd === "mpv_seek_absolute")).toEqual([]);
    rerender(player({ ...episode, id: 3 }, play));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("get_next_episode", { profileId: "p4", episodeId: 3 })
    );
    report({ positionSec: 631 });
    expect(screen.queryByRole("region", { name: "Up next" })).toBeNull();
  });

  it("consumes Escape on focused up-next without closing the player", async () => {
    const close = vi.fn();
    render(player(episode, vi.fn(), close));
    await screen.findByRole("button", { name: "Skip recap" });
    report({ positionSec: 631 });
    const play = await screen.findByRole("button", { name: "Play now" });
    act(() => play.focus());
    fireEvent.keyDown(play, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Up next" })).toBeNull();
    expect(document.querySelector("[data-player-surface]")).toHaveFocus();
    expect(close).not.toHaveBeenCalled();
  });

  it("shows a channel-resolution error without closing playback, and retries on the next key", async () => {
    const play = vi.fn();
    const close = vi.fn();
    render(player({ kind: "live", id: 1, title: "Lab 1", channelGroup: "lab" }, play, close));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("list_live_channels", expect.anything())
    );
    await act(async () => undefined);
    resolveChannelFails = true;
    fireEvent.keyDown(document.body, { key: "PageUp" });
    await screen.findByRole("button", { name: "Dismiss channel switching error" });
    expect(play).not.toHaveBeenCalled();
    expect(invoke.mock.calls.filter(([cmd]) => cmd === "mpv_close")).toEqual([]);
    expect(screen.queryByText("private provider detail")).toBeNull();
    const dismiss = screen.getByRole("button", { name: "Dismiss channel switching error" });
    act(() => dismiss.focus());
    fireEvent.keyDown(dismiss, { key: "Escape" });
    expect(screen.queryByRole("button", { name: "Dismiss channel switching error" })).toBeNull();
    expect(document.querySelector("[data-player-surface]")).toHaveFocus();
    expect(close).not.toHaveBeenCalled();
    resolveChannelFails = false;
    fireEvent.keyDown(document.body, { key: "PageUp" });
    await waitFor(() =>
      expect(play).toHaveBeenCalledWith(expect.objectContaining({ kind: "live", id: 2 }))
    );
  });

  it("opens the guide over live playback, closes it with Escape and switches from it", async () => {
    for (const prop of ["offsetHeight", "offsetWidth"] as const)
      Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, get: () => 800 });
    const play = vi.fn();
    const close = vi.fn();
    const live: PlayMedia = { kind: "live", id: 1, title: "Lab 1", channelGroup: "lab" };
    const { rerender } = render(player(live, play, close));

    fireEvent.click(await screen.findByRole("button", { name: "Guide" }));
    const sheet = await screen.findByRole("dialog", { name: "Guide" });
    expect(sheet).toBeInTheDocument();
    await screen.findByRole("button", { name: /^Lab 2/ });
    fireEvent.keyDown(document.body, { key: "PageUp" });
    expect(invoke.mock.calls.filter(([cmd]) => cmd === "resolve_live_channel")).toEqual([]);

    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Guide" })).toBeNull();
    expect(close).not.toHaveBeenCalled();

    fireEvent.keyDown(document.body, { key: "g" });
    fireEvent.doubleClick(await screen.findByRole("button", { name: /^Lab 2/ }));
    await waitFor(() =>
      expect(play).toHaveBeenCalledWith(expect.objectContaining({ kind: "live", id: 2 }))
    );
    rerender(player({ ...live, id: 2, title: "Lab 2" }, play, close));
    expect(screen.queryByRole("dialog", { name: "Guide" })).toBeNull();
    // Back on the channel the guide was opened from: it stays closed.
    rerender(player(live, play, close));
    expect(screen.queryByRole("dialog", { name: "Guide" })).toBeNull();
    expect(invoke.mock.calls.filter(([cmd]) => cmd === "mpv_close")).toEqual([]);
  });

  it("offers no guide outside live TV", async () => {
    render(player(episode));
    await screen.findByRole("button", { name: "Keyboard shortcuts" });
    expect(screen.queryByRole("button", { name: "Guide" })).toBeNull();
    fireEvent.keyDown(document.body, { key: "g" });
    expect(screen.queryByRole("dialog", { name: "Guide" })).toBeNull();
  });
});
