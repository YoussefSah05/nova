import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { SEEK_QUIET_MS } from "./remoteStore";
import {
  ROUTE_CHECK_MS,
  START_TIMEOUT_MS,
  tvCaptionTrack,
  useAirPlay,
  type AirPlayStatus,
} from "./useAirPlay";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));

const handlers = new Map<string, (payload: unknown) => void>();

function emit(event: string, payload?: unknown) {
  handlers.get(event)?.(payload);
}

function status(overrides: Partial<AirPlayStatus> = {}): AirPlayStatus {
  return {
    available: true,
    engaged: false,
    active: true,
    playingLocally: false,
    buffering: false,
    seeking: false,
    positionSec: 0,
    durationSec: null,
    paused: true,
    volume: 1,
    muted: true,
    error: null,
    ...overrides,
  };
}

const button = () => document.createElement("button");

function setup(
  media: { mediaKind: "live" | "vod" | "episode"; mediaId: number } = {
    mediaKind: "vod",
    mediaId: 1,
  },
  options: { audioTrack?: number | null; captions?: string | null } = {}
) {
  const onEngage = vi.fn();
  const onDisengage = vi.fn();
  const hook = renderHook(
    (props: { mediaKind: "live" | "vod" | "episode"; mediaId: number }) =>
      useAirPlay({
        enabled: true,
        profileId: "fixture",
        mediaKind: props.mediaKind,
        mediaId: props.mediaId,
        title: "Fixture film",
        getPosition: () => 120,
        getDuration: () => 5400,
        getPlaying: () => true,
        getAudioTrack:
          options.audioTrack === undefined ? undefined : () => options.audioTrack ?? null,
        getCaptions: options.captions === undefined ? undefined : () => options.captions ?? null,
        onEngage,
        onDisengage,
      }),
    { initialProps: media }
  );
  return { ...hook, onEngage, onDisengage };
}

/// Click the AirPlay button: the list opens and the title is prepared.
async function openList(result: { current: ReturnType<typeof useAirPlay> }) {
  await act(async () => {});
  await act(async () => {
    result.current.openPicker(button());
  });
}

beforeEach(() => {
  handlers.clear();
  vi.mocked(listen).mockImplementation(async (event, handler) => {
    handlers.set(event, (payload) => handler({ event, id: 1, payload }));
    return () => {};
  });
  vi.mocked(invoke).mockImplementation((command) =>
    command === "airplay_engage"
      ? Promise.resolve({ proxyToken: "air-fixture-session" })
      : Promise.resolve(undefined)
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.mocked(invoke).mockClear();
});

describe("AirPlay hand-off", () => {
  it("sends the chosen audio track and captions, and keeps the TV's caption tracks", async () => {
    const tracks = [
      { id: "source", name: "Original" },
      { id: "fr", name: "French" },
    ];
    vi.mocked(invoke).mockImplementation((command) =>
      command === "airplay_engage"
        ? Promise.resolve({ proxyToken: "air-fixture-session", captionTracks: tracks })
        : Promise.resolve(undefined)
    );
    const { result } = setup(undefined, { audioTrack: 1, captions: "fr" });
    expect(result.current.captionTracks).toEqual([]);
    await openList(result);
    expect(invoke).toHaveBeenCalledWith(
      "airplay_engage",
      expect.objectContaining({ audioTrackIndex: 1, captionTrack: "fr" })
    );
    // The remote screen offers the TV's tracks.
    expect(result.current.captionTracks).toEqual(tracks);
  });

  it("maps the player's caption choice to a TV track", () => {
    const tracks = [
      { id: "source", name: "Original" },
      { id: "fr", name: "French" },
    ];
    expect(tvCaptionTrack("off", "fr", tracks)).toBeNull();
    expect(tvCaptionTrack("source", "fr", tracks)).toBe("source");
    expect(tvCaptionTrack("translation", "fr", tracks)).toBe("fr");
    expect(tvCaptionTrack("dual", "fr", tracks)).toBe("fr");
    // No track in the film's own language: its original.
    expect(tvCaptionTrack("translation", "en", tracks)).toBe("source");
  });

  it("prepares the title paused while the device list is open, without stopping the Mac", async () => {
    const { result, onEngage } = setup();
    await openList(result);
    expect(invoke).toHaveBeenCalledWith("airplay_open_picker", expect.anything());
    expect(invoke).toHaveBeenCalledWith("airplay_engage", {
      profileId: "fixture",
      mediaKind: "vod",
      mediaId: 1,
      positionSec: 120,
      title: "Fixture film",
      autoplay: false,
      // The local player's length, so the TV gets a seekable film at once.
      durationSec: 5400,
      audioTrackIndex: null,
      captionTrack: null,
    });
    expect(onEngage).not.toHaveBeenCalled();
    expect(result.current.phase).toBe("preparing");
  });

  it("hands over as soon as the TV takes the route: pauses the Mac, unmutes and plays", async () => {
    const { result, onEngage } = setup();
    await openList(result);
    await act(async () => {
      emit("airplay:status", status({ engaged: true, positionSec: 118, paused: true }));
    });
    expect(result.current.engaged).toBe(true);
    expect(onEngage).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith("airplay_seek_absolute", { positionSec: 120 });
    expect(invoke).toHaveBeenCalledWith("airplay_set_mute", { muted: false });
    expect(invoke).toHaveBeenCalledWith("airplay_set_paused", { paused: false });
  });

  it("releases the prepared title quietly when the list closes with nothing picked", async () => {
    vi.useFakeTimers();
    const { result, onEngage, onDisengage } = setup();
    await openList(result);
    await act(async () => {
      emit("airplay:picker-closed");
    });
    expect(result.current.connecting).toBe(true);
    await act(async () => {
      vi.advanceTimersByTime(ROUTE_CHECK_MS);
    });
    expect(invoke).toHaveBeenCalledWith("airplay_set_paused", { paused: false });
    // It plays on the Mac, not a TV: nothing was picked.
    for (let poll = 0; poll < 10; poll += 1) {
      await act(async () => {
        emit("airplay:status", status({ playingLocally: true, paused: false }));
      });
    }
    expect(result.current.phase).toBe("idle");
    expect(onEngage).not.toHaveBeenCalled();
    expect(onDisengage).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledWith("airplay_disengage", {
      proxyToken: "air-fixture-session",
    });
  });

  it("gives a slow TV time to take the started title, then gives up", async () => {
    vi.useFakeTimers();
    const { result } = setup();
    await openList(result);
    await act(async () => {
      emit("airplay:picker-closed");
      vi.advanceTimersByTime(ROUTE_CHECK_MS);
    });
    expect(result.current.phase).toBe("starting");
    await act(async () => {
      vi.advanceTimersByTime(START_TIMEOUT_MS);
    });
    expect(result.current.phase).toBe("idle");
  });

  it("can be cancelled while connecting", async () => {
    const { result, onDisengage } = setup();
    await openList(result);
    await act(async () => {
      emit("airplay:picker-closed");
    });
    await act(async () => {
      result.current.stop();
    });
    expect(result.current.connecting).toBe(false);
    expect(onDisengage).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledWith("airplay_disengage", {
      proxyToken: "air-fixture-session",
    });
  });

  it("releases a hand-off that finishes after the player closes", async () => {
    let finish!: (result: { proxyToken: string }) => void;
    vi.mocked(invoke).mockImplementation((command) =>
      command === "airplay_engage"
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : Promise.resolve()
    );
    const { result, unmount } = setup();
    await openList(result);
    unmount();
    await act(async () => {
      finish({ proxyToken: "late-fixture-session" });
    });
    expect(invoke).toHaveBeenCalledWith("airplay_disengage", {
      proxyToken: "late-fixture-session",
    });
  });

  it("says why AirPlay failed and plays on the Mac again", async () => {
    const { result, onDisengage } = setup();
    await openList(result);
    await act(async () => {
      emit("airplay:status", status({ engaged: true }));
    });
    await act(async () => {
      emit(
        "airplay:status",
        status({
          engaged: true,
          error: "AirPlay couldn't play this title: Cannot Open [code -11829]",
        })
      );
    });
    expect(result.current.error).toContain("Cannot Open");
    expect(onDisengage).toHaveBeenCalledWith(120, true);
    expect(result.current.engaged).toBe(false);
  });

  it("hands back at the TV's position when the TV goes away", async () => {
    const { result, onDisengage } = setup();
    await openList(result);
    await act(async () => {
      emit("airplay:status", status({ engaged: true, positionSec: 300, paused: false }));
    });
    await act(async () => {
      emit("airplay:status", status({ engaged: false, positionSec: 340 }));
    });
    expect(onDisengage).toHaveBeenCalledWith(340, true);
    expect(result.current.engaged).toBe(false);
  });

  it("controls the TV with explicit commands that show at once", async () => {
    const { result } = setup();
    await openList(result);
    await act(async () => {
      emit("airplay:status", status({ engaged: true, positionSec: 300, paused: false }));
    });
    vi.mocked(invoke).mockClear();
    await act(async () => {
      result.current.togglePause();
    });
    expect(invoke).toHaveBeenCalledWith("airplay_set_paused", { paused: true });
    expect(result.current.remote.get()?.paused).toBe(true);
    await act(async () => {
      result.current.togglePause();
    });
    expect(invoke).toHaveBeenLastCalledWith("airplay_set_paused", { paused: false });
    // Quick skips show at once and reach the TV as one seek.
    await act(async () => {
      result.current.seekTo(310);
      result.current.seekTo(320);
    });
    expect(result.current.remote.get()?.positionSec).toBe(320);
    expect(invoke).not.toHaveBeenCalledWith("airplay_seek_absolute", expect.anything());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, SEEK_QUIET_MS + 20));
    });
    expect(invoke).toHaveBeenCalledTimes(3);
    expect(invoke).toHaveBeenLastCalledWith("airplay_seek_absolute", { positionSec: 320 });
    // A released drag goes at once.
    await act(async () => {
      result.current.seekTo(500, true);
    });
    expect(invoke).toHaveBeenLastCalledWith("airplay_seek_absolute", { positionSec: 500 });
    expect(result.current.remote.get()?.positionSec).toBe(500);
    // AirPlay offers no TV volume.
    expect(result.current.remote.get()?.volume).toBeNull();
  });

  it("keeps the Apple TV when the title changes", async () => {
    const { result, rerender, onDisengage } = setup();
    await openList(result);
    await act(async () => {
      emit("airplay:status", status({ engaged: true, positionSec: 125 }));
    });
    await act(async () => {
      rerender({ mediaKind: "episode", mediaId: 2 });
    });
    expect(invoke).toHaveBeenCalledWith("airplay_engage", {
      profileId: "fixture",
      mediaKind: "episode",
      mediaId: 2,
      positionSec: -1,
      title: "Fixture film",
      autoplay: true,
      // The local clock still has the previous title's length.
      durationSec: null,
      audioTrackIndex: null,
      captionTrack: null,
    });
    expect(result.current.engaged).toBe(true);
    expect(onDisengage).not.toHaveBeenCalled();
  });
});
