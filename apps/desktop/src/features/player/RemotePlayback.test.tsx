import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { RemotePlaybackScreen } from "./RemotePlayback";
import { createRemoteStore, type RemoteReport, type RemoteStore } from "./remoteStore";

beforeEach(() => {
  // Radix sliders measure themselves.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
});

function report(overrides: Partial<RemoteReport> = {}): RemoteReport {
  return {
    positionSec: 60,
    durationSec: 600,
    paused: false,
    buffering: false,
    loading: false,
    volume: 0.5,
    muted: false,
    ...overrides,
  };
}

/// Controls that behave like the hooks: each press is asked of the store.
function setup(
  options: {
    tv?: Partial<RemoteReport>;
    isLive?: boolean;
    connecting?: boolean;
    withVolume?: boolean;
    next?: boolean;
  } = {}
) {
  const store: RemoteStore = createRemoteStore();
  act(() => store.report(report(options.tv)));
  const sent = {
    paused: vi.fn((p: boolean) => store.askPaused(p)),
    seek: vi.fn((sec: number) => store.askSeek(sec)),
    volume: vi.fn((v: number) => store.askVolume(v)),
    mute: vi.fn(() => store.askMuted(!store.get()?.muted)),
    stop: vi.fn(),
    next: vi.fn(),
  };
  render(
    <RemotePlaybackScreen
      icon={null}
      deviceLabel="Living Room"
      title="Fixture film"
      subtitle="2024 · Drama"
      posterUrl={null}
      isLive={options.isLive ?? false}
      connecting={options.connecting ?? false}
      store={store}
      controls={{
        setPaused: sent.paused,
        seekTo: sent.seek,
        ...(options.withVolume === false ? {} : { setVolume: sent.volume, toggleMute: sent.mute }),
      }}
      next={options.next ? { label: "S01E02 — Two", onPlay: sent.next } : null}
      stopLabel="Stop"
      onStop={sent.stop}
    />
  );
  return { store, sent };
}

describe("RemotePlaybackScreen", () => {
  it("keeps its clicks away from the local player underneath", () => {
    const onSurface = vi.fn();
    const store = createRemoteStore();
    store.report(report());
    render(
      // The player's surface ignores pointer events from `[data-controls]`.
      <div
        onPointerDown={(e) => {
          if (!(e.target as HTMLElement).closest("[data-controls]")) onSurface();
        }}
      >
        <RemotePlaybackScreen
          icon={null}
          deviceLabel="AirPlay"
          title="Fixture film"
          isLive={false}
          connecting={false}
          store={store}
          controls={{ setPaused: vi.fn(), seekTo: vi.fn() }}
          stopLabel="Stop"
          onStop={vi.fn()}
        />
      </div>
    );
    fireEvent.pointerDown(screen.getByRole("button", { name: "Pause" }));
    fireEvent.pointerDown(screen.getByText("Fixture film"));
    expect(onSurface).not.toHaveBeenCalled();
  });

  it("flips play/pause at once and sends the explicit state", () => {
    const { sent } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    expect(sent.paused).toHaveBeenLastCalledWith(true);
    // Shown before the TV reports anything.
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    expect(sent.paused).toHaveBeenLastCalledWith(false);
    expect(screen.getByRole("button", { name: "Pause" })).toBeInTheDocument();
  });

  it("skips ±10 s from the shown time, so quick presses add up", () => {
    const { sent } = setup({ tv: { paused: true } });
    const forward = screen.getByRole("button", { name: "Forward 10 seconds" });
    fireEvent.click(forward);
    fireEvent.click(forward);
    fireEvent.click(forward);
    expect(sent.seek.mock.calls.map((c) => c[0])).toEqual([70, 80, 90]);
    fireEvent.click(screen.getByRole("button", { name: "Back 10 seconds" }));
    expect(sent.seek).toHaveBeenLastCalledWith(80, false);
    expect(screen.getByText("1:20")).toBeInTheDocument();
  });

  it("seeks from the bar with the keyboard", () => {
    const { sent } = setup({ tv: { paused: true } });
    const [seekThumb] = screen.getAllByRole("slider");
    fireEvent.keyDown(seekThumb, { key: "End" });
    expect(sent.seek).toHaveBeenCalled();
    expect(sent.seek.mock.calls.at(-1)?.[0]).toBeCloseTo(599, 0);
  });

  it("sets the TV volume and mute, throttling drags", () => {
    const { sent } = setup();
    const [, volumeThumb] = screen.getAllByRole("slider");
    fireEvent.keyDown(volumeThumb, { key: "ArrowUp" });
    expect(sent.volume).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Mute the TV" }));
    expect(sent.mute).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Unmute the TV" })).toBeInTheDocument();
  });

  it("has no volume for a route that can't set it", () => {
    setup({ tv: { volume: null, muted: null }, withVolume: false });
    expect(screen.queryByRole("button", { name: /Mute the TV/ })).not.toBeInTheDocument();
    expect(screen.getAllByRole("slider")).toHaveLength(1);
  });

  it("plays the next episode and stops", () => {
    const { sent } = setup({ next: true });
    fireEvent.click(screen.getByRole("button", { name: /Next · S01E02/ }));
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(sent.next).toHaveBeenCalledTimes(1);
    expect(sent.stop).toHaveBeenCalledTimes(1);
  });

  it("offers only a way out while connecting", () => {
    const { sent } = setup({ connecting: true, next: true });
    expect(screen.getByRole("status")).toHaveTextContent("Connecting to Living Room…");
    expect(screen.getByRole("button", { name: "Pause" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Forward 10 seconds" })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Next/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Mute the TV" })).toBeDisabled();
    // Only the (disabled) volume: nothing to seek yet.
    expect(screen.getAllByRole("slider")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(sent.stop).toHaveBeenCalledTimes(1);
  });

  it("says when the TV is loading or buffering", () => {
    const { store } = setup({ tv: { loading: true } });
    expect(screen.getByRole("status")).toHaveTextContent("Loading on the TV…");
    act(() => store.report(report({ buffering: true })));
    expect(screen.getByRole("status")).toHaveTextContent("Buffering…");
    act(() => store.report(report({ paused: true })));
    expect(screen.getByRole("status")).toHaveTextContent("Paused");
  });

  it("has no seeking for live, and says it is live", () => {
    setup({ isLive: true, tv: { durationSec: null } });
    expect(screen.getByText("LIVE")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Forward 10 seconds" })).not.toBeInTheDocument();
    expect(screen.getAllByRole("slider")).toHaveLength(1);
  });
});
