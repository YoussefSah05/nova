import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useAirPlay, type AirPlayStatus } from "./useAirPlay";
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
    positionSec: 0,
    durationSec: null,
    paused: false,
    volume: 1,
    muted: true,
    error: null,
    ...overrides,
  };
}

function setup(
  media: { mediaKind: "live" | "vod" | "episode"; mediaId: number } = {
    mediaKind: "vod",
    mediaId: 1,
  }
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
        getPlaying: () => true,
        onEngage,
        onDisengage,
      }),
    { initialProps: media }
  );
  return { ...hook, onEngage, onDisengage };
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

describe("AirPlay lifetime", () => {
  it("releases a handoff that finishes after the player closes", async () => {
    let finish!: (result: { proxyToken: string }) => void;
    vi.mocked(invoke).mockImplementation((command) =>
      command === "airplay_engage"
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : Promise.resolve()
    );
    const { unmount } = setup();
    await act(async () => {});
    await act(async () => {
      emit("airplay:picker-closed");
    });
    unmount();
    await act(async () => {
      finish({ proxyToken: "late-fixture-session" });
    });
    expect(invoke).toHaveBeenCalledWith("airplay_disengage", {
      proxyToken: "late-fixture-session",
    });
  });

  it("pauses the Mac before AirPlay loads the title, and resumes if no TV takes it", async () => {
    vi.useFakeTimers();
    const { onEngage, onDisengage } = setup();
    await act(async () => {});
    await act(async () => {
      emit("airplay:picker-closed");
    });
    expect(onEngage).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith("airplay_engage", {
      profileId: "fixture",
      mediaKind: "vod",
      mediaId: 1,
      positionSec: 120,
      title: "Fixture film",
    });
    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });
    expect(onDisengage).toHaveBeenCalledWith(120, true);
    expect(invoke).toHaveBeenCalledWith("airplay_disengage", {
      proxyToken: "air-fixture-session",
    });
  });

  it("waits for a TV that takes a few seconds to take over", async () => {
    vi.useFakeTimers();
    const { result, onDisengage } = setup();
    await act(async () => {});
    await act(async () => {
      emit("airplay:picker-closed");
    });
    // The Mac reads the start of the title meanwhile (not playing yet).
    await act(async () => {
      vi.advanceTimersByTime(6_500);
      emit("airplay:status", status({ engaged: true, positionSec: 0 }));
    });
    expect(result.current.engaged).toBe(true);
    expect(onDisengage).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalledWith("airplay_disengage", expect.anything());
  });

  it("shows Connecting until the TV takes over, and can be cancelled", async () => {
    const { result, onDisengage } = setup();
    await act(async () => {});
    await act(async () => {
      emit("airplay:picker-closed");
    });
    expect(result.current.connecting).toBe(true);
    await act(async () => {
      result.current.cancel();
    });
    expect(onDisengage).toHaveBeenCalledWith(120, true);
    expect(result.current.connecting).toBe(false);
    expect(invoke).toHaveBeenCalledWith("airplay_disengage", {
      proxyToken: "air-fixture-session",
    });
  });

  it("plays on the Mac again once it's clear no TV took the title", async () => {
    const { result, onDisengage } = setup();
    await act(async () => {});
    await act(async () => {
      emit("airplay:picker-closed");
    });
    // The Mac's player can start a moment before the TV takes over.
    for (let poll = 0; poll < 11; poll += 1) {
      await act(async () => {
        emit("airplay:status", status({ playingLocally: true, positionSec: 121 + poll }));
      });
    }
    expect(onDisengage).not.toHaveBeenCalled();
    expect(result.current.connecting).toBe(true);
    await act(async () => {
      emit("airplay:status", status({ playingLocally: true, positionSec: 133 }));
    });
    expect(onDisengage).toHaveBeenCalledWith(120, true);
    expect(result.current.connecting).toBe(false);
    expect(result.current.engaged).toBe(false);
  });

  it("says why AirPlay failed and plays on the Mac again", async () => {
    const { result, onDisengage } = setup();
    await act(async () => {});
    await act(async () => {
      emit("airplay:picker-closed");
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

  it("keeps the Apple TV when the title changes", async () => {
    const { result, rerender, onDisengage } = setup();
    await act(async () => {});
    await act(async () => {
      emit("airplay:picker-closed");
    });
    await act(async () => {
      emit("airplay:status", status({ engaged: true, positionSec: 125 }));
    });
    expect(result.current.engaged).toBe(true);

    await act(async () => {
      rerender({ mediaKind: "episode", mediaId: 2 });
    });
    expect(invoke).toHaveBeenCalledWith("airplay_engage", {
      profileId: "fixture",
      mediaKind: "episode",
      mediaId: 2,
      positionSec: -1,
      title: "Fixture film",
    });
    expect(result.current.engaged).toBe(true);
    expect(onDisengage).not.toHaveBeenCalled();
  });
});
