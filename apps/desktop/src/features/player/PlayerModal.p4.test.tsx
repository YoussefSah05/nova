import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { DownloadItem } from "@/types/generated/DownloadItem";
import type { DubSetupStatus } from "@/types/generated/DubSetupStatus";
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
  dubSetup = null;
  modelQueue = [];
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
      case "dub_setup_status":
        return dubSetup;
      case "model_download_queue":
        return { items: modelQueue };
      case "dub_languages":
        return dubSetup?.state === "ready" ? [{ code: "fr", name: "French" }] : [];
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
let dubSetup: DubSetupStatus | null = null;
let modelQueue: DownloadItem[] = [];
function dubSetupStatus(
  state: DubSetupStatus["state"],
  volume: string | null = null,
  installed: string[] = state === "ready" ? ["core", "voice-fr-ar"] : []
): DubSetupStatus {
  const part = (id: string, name: string, required = false) => ({
    id,
    name,
    required,
    installed: installed.includes(id),
    sizeBytes: 1_000_000_000,
    models: [],
  });
  return {
    state,
    root: volume ? `/Volumes/${volume}/Nova AI Dub` : null,
    source: volume ? "chosen" : null,
    managed: true,
    volume,
    freeBytes: null,
    warm: false,
    parts: [
      part("core", "Core", true),
      part("voice-fr-ar", "French and Arabic voice"),
      part("voice-en", "English voice"),
      part("fit", "Line fitting"),
    ],
  };
}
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
    await screen.findByRole("button", { name: "Settings" });
    expect(screen.queryByRole("button", { name: "Guide" })).toBeNull();
    fireEvent.keyDown(document.body, { key: "g" });
    expect(screen.queryByRole("dialog", { name: "Guide" })).toBeNull();
  });
});

describe("control panels in the full player", () => {
  it("changes speed and audio from the panels and shows the new values", async () => {
    state = {
      ...state,
      audioTrackId: 1,
      tracks: [
        { id: 1, kind: "audio", title: null, lang: "eng", selected: true },
        { id: 2, kind: "audio", title: null, lang: "fre", selected: false },
      ],
    };
    render(player(episode));
    const settings = await screen.findByRole("button", { name: "Settings" });
    report({});
    fireEvent.click(settings);
    const panel = screen.getByRole("dialog", { name: "Settings" });
    expect(panel).toHaveTextContent("SpeedNormal");
    expect(panel).toHaveTextContent("SyncOff");
    fireEvent.click(screen.getByRole("button", { name: /^Speed/ }));
    fireEvent.click(screen.getByRole("radio", { name: "1.5×" }));
    expect(invoke).toHaveBeenCalledWith("mpv_set_speed", { token: "session-1", speed: 1.5 });
    report({ speed: 1.5 });
    expect(screen.getByRole("dialog", { name: "Settings" })).toHaveTextContent("Speed1.5×");

    // One panel at a time: the other closes this one.
    fireEvent.pointerDown(screen.getByRole("button", { name: "Audio & subtitles" }));
    fireEvent.click(screen.getByRole("button", { name: "Audio & subtitles" }));
    expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull();
    const audio = screen.getByRole("dialog", { name: "Audio & subtitles" });
    expect(audio).toHaveTextContent("SubtitlesOff");
    expect(audio).toHaveTextContent("AudioENG");
    fireEvent.click(screen.getByRole("button", { name: /^Audio ENG/ }));
    fireEvent.click(screen.getByRole("radio", { name: "FRE" }));
    expect(invoke).toHaveBeenCalledWith("mpv_set_audio_track", { token: "session-1", id: "2" });
  });

  it("offers to set up the AI dub from the audio menu, opening Settings at AI dub", async () => {
    dubSetup = dubSetupStatus("notInstalled");
    state = {
      ...state,
      audioTrackId: 1,
      tracks: [{ id: 1, kind: "audio", title: null, lang: "eng", selected: true }],
    };
    const requests: string[] = [];
    const onRequest = (e: Event) => requests.push(String((e as CustomEvent).detail));
    window.addEventListener("nova:open-settings", onRequest);
    render(player(episode));
    await screen.findByRole("button", { name: "Settings" });
    report({});
    fireEvent.click(screen.getByRole("button", { name: "Audio & subtitles" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Audio ENG/ }));
    fireEvent.click(await screen.findByRole("radio", { name: /Set up AI dub/ }));
    expect(requests).toEqual(["ai-dub"]);
    expect(screen.queryByRole("dialog", { name: /Audio & subtitles/ })).toBeNull();
    // Nothing to warm before the dub is installed.
    expect(invoke.mock.calls.some(([command]) => command === "prewarm_dub")).toBe(false);
    window.removeEventListener("nova:open-settings", onRequest);
  });

  it("names the drive when the dub folder is unplugged", async () => {
    dubSetup = dubSetupStatus("unavailable", "Lexar");
    state = {
      ...state,
      audioTrackId: 1,
      tracks: [{ id: 1, kind: "audio", title: null, lang: "eng", selected: true }],
    };
    render(player(episode));
    await screen.findByRole("button", { name: "Settings" });
    report({});
    fireEvent.click(screen.getByRole("button", { name: "Audio & subtitles" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Audio ENG/ }));
    expect(await screen.findByRole("radio", { name: /Connect “Lexar”/ })).toBeInTheDocument();
  });

  it("offers the voices not installed next to the dub languages", async () => {
    dubSetup = dubSetupStatus("ready");
    state = {
      ...state,
      audioTrackId: 1,
      tracks: [{ id: 1, kind: "audio", title: null, lang: "eng", selected: true }],
    };
    render(player(episode));
    await screen.findByRole("button", { name: "Settings" });
    report({});
    fireEvent.click(screen.getByRole("button", { name: "Audio & subtitles" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Audio ENG/ }));
    expect(await screen.findByRole("radio", { name: /French/ })).toBeInTheDocument();
    expect(
      screen.getByRole("radio", { name: /More languages.*English voice/ })
    ).toBeInTheDocument();
  });

  it("shows a dub part downloading in the audio menu and the player's top bar", async () => {
    dubSetup = dubSetupStatus("notInstalled");
    modelQueue = [
      {
        id: "dub:core",
        name: "AI dub · Core",
        state: "downloading",
        downloadedBytes: 250,
        totalBytes: 1000,
        bytesPerSec: null,
        etaSec: null,
        detail: null,
        error: null,
        gatedUrl: null,
        cancellable: true,
      },
    ];
    state = {
      ...state,
      audioTrackId: 1,
      tracks: [{ id: 1, kind: "audio", title: null, lang: "eng", selected: true }],
    };
    const requests: string[] = [];
    const onRequest = (e: Event) => requests.push(String((e as CustomEvent).detail));
    window.addEventListener("nova:open-settings", onRequest);
    render(player(episode));
    await screen.findByRole("button", { name: "Settings" });
    report({});
    const chip = await screen.findByRole("button", { name: /Downloading models · 25%/ });
    fireEvent.click(screen.getByRole("button", { name: "Audio & subtitles" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Audio ENG/ }));
    expect(await screen.findByRole("radio", { name: /AI dub · Core · 25%/ })).toBeInTheDocument();
    fireEvent.click(chip);
    expect(requests).toEqual(["models"]);
    window.removeEventListener("nova:open-settings", onRequest);
  });

  it("warms the dub worker when the audio menu opens and offers the languages", async () => {
    dubSetup = dubSetupStatus("ready");
    state = {
      ...state,
      audioTrackId: 1,
      tracks: [{ id: 1, kind: "audio", title: null, lang: "eng", selected: true }],
    };
    render(player(episode));
    await screen.findByRole("button", { name: "Settings" });
    report({});
    fireEvent.click(screen.getByRole("button", { name: "Audio & subtitles" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("prewarm_dub", { lang: "fr" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Audio ENG/ }));
    expect(await screen.findByRole("radio", { name: /French/ })).toBeInTheDocument();
  });

  it("opens the subtitles page on Shift+C and Escape steps back without closing the player", async () => {
    const close = vi.fn();
    render(player(episode, vi.fn(), close));
    await screen.findByRole("button", { name: "Settings" });
    fireEvent.keyDown(document.body, { key: "C", shiftKey: true });
    expect(
      screen.getByRole("dialog", { name: "Audio & subtitles: Subtitles" })
    ).toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByRole("radio", { name: "Off" }));
    // Player keys stand down while focus is in the panel.
    fireEvent.keyDown(document.activeElement!, { key: "c" });
    expect(screen.getByRole("radio", { name: "Off" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("radio", { name: "Source language" }));
    expect(screen.getByRole("dialog", { name: "Audio & subtitles" })).toHaveTextContent(
      "SubtitlesSource language"
    );
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: /Audio & subtitles/ })).toBeNull();
    expect(close).not.toHaveBeenCalled();
  });

  it("opens the shortcut sheet from Settings and drops the old bar buttons", async () => {
    render(player(episode));
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    fireEvent.click(screen.getByRole("button", { name: /Keyboard shortcuts/ }));
    expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull();
    expect(screen.getByText("Show these shortcuts")).toBeInTheDocument();
    for (const name of ["Playback speed", "Captions", "Transcript", "Audio and subtitle sync"])
      expect(screen.queryByRole("button", { name })).toBeNull();
  });

  it("switches the live variant from Settings", async () => {
    const play = vi.fn();
    render(player({ kind: "live", id: 1, title: "Lab 1" }, play));
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    expect(screen.queryByRole("button", { name: /^Speed/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Stream variant/ }));
    expect(await screen.findByRole("radiogroup", { name: "Stream variants" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /Quality unknown/ })).toHaveAttribute(
      "aria-checked",
      "true"
    );
  });

  function slowVariants() {
    const base = invoke.getMockImplementation()!;
    let finish: (value: unknown) => void = () => undefined;
    const twoVariants: LiveChannelSummary = {
      ...channel(1),
      variants: [
        ...channel(1).variants,
        { ...channel(1).variants[0], variantKey: "hd", channelId: 3, quality: "1080p" },
      ],
    };
    invoke.mockImplementation(async (command: string, args: Record<string, unknown> = {}) => {
      if (command === "get_live_channel") return twoVariants;
      if (command === "resolve_live_channel")
        return new Promise((resolve) => {
          finish = resolve;
        });
      return base(command, args);
    });
    return (channelId: number) =>
      act(async () => {
        finish({ channel: twoVariants, channelId, variantKey: "hd" });
      });
  }
  const live1: PlayMedia = { kind: "live", id: 1, title: "Lab 1" };

  it("drops a variant switch that lands after the channel changed, page closed or not", async () => {
    const finish = slowVariants();
    const play = vi.fn();
    const { rerender } = render(player(live1, play));
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    fireEvent.click(screen.getByRole("button", { name: /^Stream variant/ }));
    fireEvent.click(await screen.findByRole("radio", { name: /1080p/ }));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: /Settings/ })).toBeNull();
    rerender(player({ ...live1, id: 2, title: "Lab 2" }, play));
    await finish(3);
    expect(play).not.toHaveBeenCalled();
  });

  it("finishes a variant switch without closing a panel opened since", async () => {
    const finish = slowVariants();
    const play = vi.fn();
    render(player(live1, play));
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    fireEvent.click(screen.getByRole("button", { name: /^Stream variant/ }));
    fireEvent.click(await screen.findByRole("radio", { name: /1080p/ }));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    const audio = screen.getByRole("button", { name: "Audio & subtitles" });
    fireEvent.pointerDown(audio);
    fireEvent.click(audio);
    await finish(3);
    expect(play).toHaveBeenCalledWith(expect.objectContaining({ kind: "live", id: 3 }));
    expect(screen.getByRole("dialog", { name: "Audio & subtitles" })).toBeInTheDocument();
  });

  it("gives focus back to Settings when the shortcut sheet opened from it closes", async () => {
    render(player(episode));
    const settings = await screen.findByRole("button", { name: "Settings" });
    fireEvent.click(settings);
    fireEvent.click(screen.getByRole("button", { name: /Keyboard shortcuts/ }));
    expect(screen.getByText("Show these shortcuts")).toBeInTheDocument();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    expect(screen.queryByText("Show these shortcuts")).toBeNull();
    expect(document.activeElement).toBe(settings);
  });

  it("closes the guide when Shift+C opens the subtitles page", async () => {
    render(player(live1));
    await screen.findByRole("button", { name: "Settings" });
    fireEvent.keyDown(document.body, { key: "g" });
    expect(await screen.findByRole("dialog", { name: "Guide" })).toBeInTheDocument();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "C", shiftKey: true });
    expect(screen.queryByRole("dialog", { name: "Guide" })).toBeNull();
    expect(
      screen.getByRole("dialog", { name: "Audio & subtitles: Subtitles" })
    ).toBeInTheDocument();
  });

  it("lights Settings when speed differs from normal", async () => {
    render(player(episode));
    const settings = await screen.findByRole("button", { name: "Settings" });
    expect(settings.classList.contains("bg-white/15")).toBe(false);
    report({ speed: 1.5 });
    expect(settings.classList.contains("bg-white/15")).toBe(true);
  });
});

describe("layout zones in the full player", () => {
  it("puts AirPlay in the top bar and opens the system list from it", async () => {
    render(player(episode));
    const close = await screen.findByRole("button", { name: "Close player" });
    const airplay = screen.getByRole("button", { name: "AirPlay" });
    expect(close.parentElement).toContainElement(airplay);
    const bar = screen.getByRole("button", { name: "Settings" }).closest("[data-controls]");
    expect(bar).not.toContainElement(airplay);

    fireEvent.click(airplay);
    expect(invoke).toHaveBeenCalledWith(
      "airplay_open_picker",
      expect.objectContaining({ rect: expect.objectContaining({ width: expect.any(Number) }) })
    );
  });

  it("offers Episodes for series, which toggles the episode browser", async () => {
    render(player(episode));
    fireEvent.click(await screen.findByRole("button", { name: "Episodes" }));
    expect(screen.getByRole("button", { name: "Hide episodes" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Exit cinema mode" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Hide episodes" }));
    expect(screen.getByRole("button", { name: "Cinema mode" })).toBeInTheDocument();
  });

  it("has no content button for films", async () => {
    render(player({ kind: "vod", id: 7, title: "Film" }));
    await screen.findByRole("button", { name: "Settings" });
    expect(screen.queryByRole("button", { name: "Episodes" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Guide" })).toBeNull();
  });

  it("lets the action stack follow the bar's inset", async () => {
    render(player(episode));
    await screen.findByRole("button", { name: "Skip recap" });
    const stack = document.querySelector<HTMLElement>("[data-player-actions]")!;
    expect(stack.style.bottom).toBe("calc(var(--player-bottom-inset, 0px) + 16px)");
    const region = stack.parentElement!;
    expect(region.style.getPropertyValue("--player-bottom-inset")).toMatch(/^\d+px$/);
  });

  it("moves the action stack aside while a panel opens into its corner", async () => {
    render(player(episode));
    await screen.findByRole("button", { name: "Skip recap" });
    const stack = document.querySelector<HTMLElement>("[data-player-actions]")!;
    expect(stack).not.toHaveClass("invisible");
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(stack).toHaveClass("invisible");
    expect(stack).toHaveAttribute("aria-hidden", "true");
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(stack).not.toHaveClass("invisible");
  });

  it("drops the inset while the guide covers the bar", async () => {
    const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(140);
    render(player({ kind: "live", id: 1, title: "Lab 1" }));
    await screen.findByRole("button", { name: "Settings" });
    const region = document.querySelector<HTMLElement>("[data-player-actions]")!.parentElement!;
    expect(region.style.getPropertyValue("--player-bottom-inset")).not.toBe("0px");
    fireEvent.keyDown(document.body, { key: "g" });
    await screen.findByRole("dialog", { name: "Guide" });
    expect(region.style.getPropertyValue("--player-bottom-inset")).toBe("0px");
    height.mockRestore();
  });
});
