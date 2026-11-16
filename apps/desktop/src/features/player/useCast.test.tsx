import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import type { CastStatus } from "@/types/generated/CastStatus";
import { CAST_HINT_DELAY_MS, CastButton } from "./Cast";
import { createRemoteStore } from "./remoteStore";
import { useCast, type CastController } from "./useCast";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));

type Handler = (event: { event: string; id: number; payload: unknown }) => void;
let handlers: Record<string, Handler>;

function emit(event: string, payload: unknown) {
  handlers[event]?.({ event, id: 1, payload });
}

function status(overrides: Partial<CastStatus>): CastStatus {
  return {
    deviceName: "Living Room TV",
    connected: true,
    state: "playing",
    positionSec: 0,
    durationSec: 3600,
    volume: 1,
    muted: false,
    finished: false,
    error: null,
    ...overrides,
  };
}

function setup(media: { mediaKind?: "live" | "vod" | "episode"; mediaId?: number } = {}) {
  const onEngage = vi.fn();
  const onDisengage = vi.fn();
  const hook = renderHook(
    (props: { mediaKind: "live" | "vod" | "episode"; mediaId: number }) =>
      useCast({
        enabled: true,
        profileId: "fixture",
        mediaKind: props.mediaKind,
        mediaId: props.mediaId,
        title: "A film",
        getPosition: () => 120,
        getPlaying: () => true,
        getVideoCodec: () => "hevc",
        onEngage,
        onDisengage,
      }),
    { initialProps: { mediaKind: media.mediaKind ?? "vod", mediaId: media.mediaId ?? 1 } }
  );
  return { ...hook, onEngage, onDisengage };
}

beforeEach(() => {
  handlers = {};
  vi.mocked(listen).mockImplementation(async (event, handler) => {
    handlers[event] = handler as Handler;
    return () => {};
  });
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "cast_engage")
      return { proxyToken: "cast-session", deviceName: "Living Room TV" };
    if (command === "cast_devices") return [];
    return undefined;
  });
});

afterEach(() => {
  vi.mocked(invoke).mockReset();
  vi.useRealTimers();
});

describe("Cast hand-off", () => {
  it("pauses locally, plays on the TV, and resumes at the TV's position when it goes away", async () => {
    const { result, onEngage, onDisengage } = setup();
    await act(async () => {});
    await act(async () => {
      await result.current.connect("tv-1");
    });
    expect(onEngage).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith(
      "cast_engage",
      expect.objectContaining({
        deviceId: "tv-1",
        positionSec: 120,
        mediaKind: "vod",
        sourceVideoCodec: "hevc",
      })
    );
    expect(result.current.phase).toBe("connected");
    expect(result.current.deviceName).toBe("Living Room TV");

    await act(async () => {
      emit("cast:status", status({ positionSec: 300 }));
    });
    expect(result.current.remote.get()?.positionSec).toBe(300);

    // Every control sends an explicit command and shows at once.
    vi.mocked(invoke).mockClear();
    await act(async () => {
      result.current.togglePause();
    });
    expect(invoke).toHaveBeenCalledWith("cast_set_paused", { paused: true });
    expect(result.current.remote.get()?.paused).toBe(true);
    await act(async () => {
      result.current.seekTo(420, true);
      result.current.setVolume(0.8);
      result.current.toggleMute();
    });
    expect(invoke).toHaveBeenCalledWith("cast_seek_absolute", { positionSec: 420 });
    expect(invoke).toHaveBeenCalledWith("cast_set_volume", { volume: 0.8 });
    expect(invoke).toHaveBeenCalledWith("cast_set_mute", { muted: true });
    expect(result.current.remote.get()).toMatchObject({
      positionSec: 420,
      volume: 0.8,
      muted: true,
    });

    await act(async () => {
      emit(
        "cast:status",
        status({ connected: false, positionSec: 310, error: "Lost the connection to TV" })
      );
    });
    expect(onDisengage).toHaveBeenCalledWith(310, true);
    expect(invoke).toHaveBeenCalledWith("cast_disengage", { proxyToken: "cast-session" });
    expect(result.current.phase).toBe("idle");
    expect(result.current.error).toBe("Lost the connection to TV");
  });

  it("leaves local playback paused at the end when the TV finishes the title", async () => {
    const { result, onDisengage } = setup();
    await act(async () => {
      await result.current.connect("tv-1");
    });
    await act(async () => {
      emit("cast:status", status({ connected: false, finished: true, positionSec: 3600 }));
    });
    expect(onDisengage).toHaveBeenCalledWith(3600, false);
    expect(result.current.phase).toBe("idle");
  });

  it("hands back when the TV ended the cast before connecting finished", async () => {
    let finish!: (value: unknown) => void;
    vi.mocked(invoke).mockImplementation((command) =>
      command === "cast_engage"
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : Promise.resolve(undefined)
    );
    const { result, onDisengage } = setup();
    let pending!: Promise<void>;
    act(() => {
      pending = result.current.connect("tv-1");
    });
    await act(async () => {});
    await act(async () => {
      emit(
        "cast:status",
        status({ connected: false, positionSec: 0, error: "TV couldn't play this stream" })
      );
    });
    expect(onDisengage).not.toHaveBeenCalled();
    await act(async () => {
      finish({ proxyToken: "cast-session", deviceName: "TV" });
      await pending;
    });
    expect(onDisengage).toHaveBeenCalledWith(120, true);
    expect(result.current.phase).toBe("idle");
    expect(result.current.error).toBe("TV couldn't play this stream");
  });

  it("goes back to local playback where it was when the TV can't play the title", async () => {
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "cast_engage") throw new Error("Living Room TV couldn't play this stream");
      return undefined;
    });
    const { result, onEngage, onDisengage } = setup();
    await act(async () => {
      await result.current.connect("tv-1");
    });
    expect(onEngage).toHaveBeenCalled();
    expect(onDisengage).toHaveBeenCalledWith(120, true);
    expect(result.current.phase).toBe("idle");
    expect(result.current.error).toBe("Living Room TV couldn't play this stream");
  });

  it("plays the next title on the same TV from its saved position", async () => {
    const { result, rerender } = setup();
    await act(async () => {
      await result.current.connect("tv-1");
    });
    vi.mocked(invoke).mockClear();
    await act(async () => {
      rerender({ mediaKind: "episode", mediaId: 2 });
    });
    expect(invoke).toHaveBeenCalledWith(
      "cast_engage",
      expect.objectContaining({ deviceId: "tv-1", mediaId: 2, positionSec: -1 })
    );
    expect(result.current.phase).toBe("connected");
  });

  it("releases a cast that connects after the player closed", async () => {
    let finish!: (value: unknown) => void;
    vi.mocked(invoke).mockImplementation((command) =>
      command === "cast_engage"
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : Promise.resolve(undefined)
    );
    const { result, unmount } = setup();
    let pending!: Promise<void>;
    act(() => {
      pending = result.current.connect("tv-1");
    });
    // The engage is queued behind earlier cast commands; let it go out.
    await act(async () => {});
    expect(finish).toBeTypeOf("function");
    unmount();
    await act(async () => {
      finish({ proxyToken: "late-cast", deviceName: "TV" });
      await pending;
    });
    expect(invoke).toHaveBeenCalledWith("cast_disengage", { proxyToken: "late-cast" });
  });

  it("starts looking for devices only when asked, and stops with the player", async () => {
    const { result, unmount } = setup();
    expect(invoke).not.toHaveBeenCalledWith("cast_discovery", { active: true });
    act(() => result.current.startDiscovery());
    expect(invoke).toHaveBeenCalledWith("cast_discovery", { active: true });
    unmount();
    expect(invoke).toHaveBeenCalledWith("cast_discovery", { active: false });
  });
});

function controller(overrides: Partial<CastController>): CastController {
  return {
    devices: [],
    searching: true,
    startDiscovery: vi.fn(),
    phase: "idle",
    deviceName: null,
    remote: createRemoteStore(),
    error: null,
    clearError: vi.fn(),
    connect: vi.fn(async () => {}),
    stop: vi.fn(),
    setPaused: vi.fn(),
    togglePause: vi.fn(),
    seekTo: vi.fn(),
    setVolume: vi.fn(),
    toggleMute: vi.fn(),
    ...overrides,
  };
}

describe("Cast button", () => {
  it("searches on first open and suggests what to check when nothing turns up", () => {
    vi.useFakeTimers();
    const cast = controller({});
    render(<CastButton cast={cast} />);
    fireEvent.click(screen.getByRole("button", { name: "Cast to a device" }));
    expect(cast.startDiscovery).toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent("Looking for devices");
    expect(screen.queryByText(/Local Network/)).toBeNull();
    act(() => {
      vi.advanceTimersByTime(CAST_HINT_DELAY_MS);
    });
    expect(screen.getByText(/Local Network/)).toBeInTheDocument();
  });

  it("lists devices and connects to the one picked", () => {
    const cast = controller({
      devices: [
        { id: "tv-1", name: "Living Room TV", model: "Chromecast" },
        { id: "tv-2", name: "Bedroom", model: null },
      ],
    });
    render(<CastButton cast={cast} />);
    fireEvent.click(screen.getByRole("button", { name: "Cast to a device" }));
    expect(screen.getByText("Chromecast")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Bedroom/ }));
    expect(cast.connect).toHaveBeenCalledWith("tv-2");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows a casting error next to the button once the list is closed", () => {
    vi.useFakeTimers();
    const cast = controller({ error: "Couldn't reach Living Room TV" });
    render(<CastButton cast={cast} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't reach Living Room TV");
    act(() => {
      vi.advanceTimersByTime(8_000);
    });
    expect(cast.clearError).toHaveBeenCalled();
  });

  it("offers to stop while casting, and closes on Escape", () => {
    const cast = controller({ phase: "connected", deviceName: "Living Room TV" });
    render(<CastButton cast={cast} />);
    const button = screen.getByRole("button", { name: "Casting to Living Room TV" });
    fireEvent.click(button);
    expect(screen.getByRole("dialog")).toHaveTextContent("Living Room TV");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(button);
    fireEvent.click(screen.getByRole("button", { name: "Stop casting" }));
    expect(cast.stop).toHaveBeenCalled();
  });
});
