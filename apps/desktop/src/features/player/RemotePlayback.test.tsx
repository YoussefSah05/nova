import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { NOTE_FLASH_MS, RemotePlaybackScreen } from "./RemotePlayback";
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
    seeking: false,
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
    starting?: boolean;
    withVolume?: boolean;
    next?: boolean;
    posterUrl?: string | null;
    volumeNudge?: number;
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
  const ui = (nudge = options.volumeNudge) => (
    <RemotePlaybackScreen
      icon={null}
      deviceLabel="Living Room"
      title="Fixture film"
      subtitle="2024 · Drama"
      posterUrl={options.posterUrl ?? null}
      isLive={options.isLive ?? false}
      connecting={options.connecting ?? false}
      starting={options.starting ?? false}
      store={store}
      controls={{
        setPaused: sent.paused,
        seekTo: sent.seek,
        ...(options.withVolume === false ? {} : { setVolume: sent.volume, toggleMute: sent.mute }),
      }}
      next={options.next ? { label: "S01E02 — Two", onPlay: sent.next } : null}
      volumeNote={options.withVolume === false ? "Volume: use the TV's remote" : undefined}
      volumeNudge={nudge}
      stopLabel="Stop"
      onStop={sent.stop}
    />
  );
  const view = render(ui());
  return { store, sent, rerender: (nudge: number) => view.rerender(ui(nudge)) };
}

describe("RemotePlaybackScreen", () => {
  it("chooses the TV's captions: off, the original or a translation", async () => {
    const store = createRemoteStore();
    store.report(report());
    const onSelect = vi.fn();
    render(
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
        captions={{
          tracks: [
            { id: "source", name: "Original" },
            { id: "fr", name: "French" },
            { id: "ar", name: "Arabic" },
          ],
          selected: "fr",
          onSelect,
        }}
      />
    );
    await userEvent.click(screen.getByRole("button", { name: "Captions on the TV: French" }));
    const items = screen.getAllByRole("menuitem").map((item) => item.textContent);
    expect(items).toEqual(["Off", "Original", "French", "Arabic"]);
    await userEvent.click(screen.getByRole("menuitem", { name: "Arabic" }));
    expect(onSelect).toHaveBeenCalledWith("ar");
    await userEvent.click(screen.getByRole("button", { name: "Captions on the TV: French" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Off" }));
    expect(onSelect).toHaveBeenLastCalledWith(null);
  });

  it("sets the TV captions' colour and box, keeping the menu open", async () => {
    const store = createRemoteStore();
    store.report(report());
    const onChange = vi.fn();
    render(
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
        captions={{
          tracks: [{ id: "source", name: "Original" }],
          selected: "source",
          onSelect: vi.fn(),
          look: { textColor: "white", boxed: true, onChange },
        }}
      />
    );
    await userEvent.click(screen.getByRole("button", { name: "Captions on the TV: Original" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Yellow" }));
    expect(onChange).toHaveBeenCalledWith({ textColor: "yellow" });
    await userEvent.click(screen.getByRole("menuitem", { name: "No box" }));
    expect(onChange).toHaveBeenLastCalledWith({ boxed: false });
  });

  it("offers no captions button where the route carries none", () => {
    const store = createRemoteStore();
    store.report(report());
    render(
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
    );
    expect(screen.queryByRole("button", { name: /Captions on the TV/ })).not.toBeInTheDocument();
  });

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
    fireEvent.pointerDown(screen.getByRole("heading", { name: "Fixture film" }));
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

  it("points at the TV's remote for a route that can't set the volume", () => {
    vi.useFakeTimers();
    const { rerender } = setup({ tv: { volume: null, muted: null }, withVolume: false });
    expect(screen.queryByRole("button", { name: /Mute the TV/ })).not.toBeInTheDocument();
    expect(screen.getAllByRole("slider")).toHaveLength(1);
    const note = screen.getByText("Volume: use the TV's remote");
    expect(note).not.toHaveAttribute("data-lit");
    // A volume key was pressed: the note lights up, then settles.
    rerender(1);
    expect(note).toHaveAttribute("data-lit");
    act(() => {
      vi.advanceTimersByTime(NOTE_FLASH_MS);
    });
    expect(note).not.toHaveAttribute("data-lit");
    vi.useRealTimers();
  });

  it("shows a channel's logo whole, and a designed tile without art", () => {
    const { container } = render(
      <RemotePlaybackScreen
        icon={null}
        deviceLabel="AirPlay"
        title="News 24"
        posterUrl="https://logos.test/news.png"
        isLive
        connecting={false}
        store={createRemoteStore()}
        controls={{ setPaused: vi.fn(), seekTo: vi.fn() }}
        stopLabel="Stop"
        onStop={vi.fn()}
      />
    );
    const logo = container.querySelector("img.object-contain");
    expect(logo).not.toBeNull();
    // No poster backdrop for a logo.
    expect(container.querySelector("img.blur-3xl")).toBeNull();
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
    // The bar keeps its place (no layout jump) but can't seek yet.
    const [seekThumb] = screen.getAllByRole("slider");
    expect(seekThumb).toHaveAttribute("data-disabled");
    expect(screen.getByRole("button", { name: "Back 10 seconds" })).toBeDisabled();
    // Focus is on the way out.
    expect(screen.getByRole("button", { name: "Stop" })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(sent.stop).toHaveBeenCalledTimes(1);
  });

  it("shows how far the hand-off has got", () => {
    setup({ connecting: true });
    const steps = screen.getByRole("list", { name: "Hand-off" });
    expect(steps).toHaveTextContent("Connect to Living Room");
    expect(screen.getByText("Connect to Living Room").closest("li")).toHaveAttribute(
      "aria-current",
      "step"
    );
  });

  it("moves focus to play/pause once the TV has the title", async () => {
    const { store } = setup({ tv: { loading: true } });
    expect(screen.getByRole("status")).toHaveTextContent("Starting on the TV…");
    expect(screen.getByText("Start on the TV").closest("li")).toHaveAttribute(
      "aria-current",
      "step"
    );
    act(() => store.report(report()));
    expect(screen.getByRole("button", { name: "Pause" })).toHaveFocus();
    await waitFor(() =>
      expect(screen.queryByRole("list", { name: "Hand-off" })).not.toBeInTheDocument()
    );
  });

  it("says where a seek is going until the TV plays from there", () => {
    const { store } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Forward 10 seconds" }));
    expect(screen.getByRole("status")).toHaveTextContent("Going to 1:10…");
    // The TV has the target and is fetching it (a far seek on a film).
    act(() => store.report(report({ positionSec: 70, seeking: true, buffering: true })));
    expect(screen.getByRole("status")).toHaveTextContent("Going to 1:10…");
    expect(screen.getAllByRole("slider")[0]).toHaveAttribute("aria-valuetext", "1:10 of 10:00");
    act(() => store.report(report({ positionSec: 70.3 })));
    expect(screen.getByRole("status")).toHaveTextContent("Playing");
  });

  it("says when the TV is starting or buffering", () => {
    const { store } = setup({ tv: { loading: true } });
    expect(screen.getByRole("status")).toHaveTextContent("Starting on the TV…");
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
