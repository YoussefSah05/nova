import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { RemotePlaybackScreen, type RemoteState } from "./RemotePlayback";

function renderScreen(
  overrides: Partial<{
    state: RemoteState;
    isLive: boolean;
    positionSec: number;
    next: { label: string; onPlay: () => void } | null;
  }> = {}
) {
  const props = {
    onTogglePause: vi.fn(),
    onSeek: vi.fn(),
    onStop: vi.fn(),
    onVolume: vi.fn(),
    onMute: vi.fn(),
  };
  render(
    <RemotePlaybackScreen
      icon={null}
      deviceLabel="Living Room"
      title="Fixture film"
      subtitle="2024 · Drama"
      posterUrl={null}
      isLive={overrides.isLive ?? false}
      state={overrides.state ?? "playing"}
      positionSec={overrides.positionSec ?? 60}
      durationSec={600}
      volume={{ level: 0.5, muted: false, onChange: props.onVolume, onToggleMute: props.onMute }}
      next={overrides.next ?? null}
      stopLabel="Stop AirPlay"
      onTogglePause={props.onTogglePause}
      onSeek={props.onSeek}
      onStop={props.onStop}
    />
  );
  return props;
}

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

describe("RemotePlaybackScreen", () => {
  it("keeps its clicks away from the local player underneath", () => {
    const onSurface = vi.fn();
    const onTogglePause = vi.fn();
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
          state="playing"
          positionSec={10}
          durationSec={100}
          stopLabel="Stop AirPlay"
          onTogglePause={onTogglePause}
          onSeek={vi.fn()}
          onStop={vi.fn()}
        />
      </div>
    );
    const pause = screen.getByRole("button", { name: "Pause" });
    fireEvent.pointerDown(pause);
    fireEvent.click(pause);
    fireEvent.pointerDown(screen.getByText("Fixture film"));
    expect(onTogglePause).toHaveBeenCalledTimes(1);
    expect(onSurface).not.toHaveBeenCalled();
  });

  it("drives the TV: play/pause, ±10 s, mute, next and stop", () => {
    const onNext = vi.fn();
    const p = renderScreen({ next: { label: "S01E02 — Two", onPlay: onNext } });
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    fireEvent.click(screen.getByRole("button", { name: "Forward 10 seconds" }));
    expect(p.onSeek).toHaveBeenLastCalledWith(70);
    fireEvent.click(screen.getByRole("button", { name: "Back 10 seconds" }));
    // Holds the forward target until the TV reports it, so back is from 70.
    expect(p.onSeek).toHaveBeenLastCalledWith(60);
    fireEvent.click(screen.getByRole("button", { name: "Mute the TV" }));
    fireEvent.click(screen.getByRole("button", { name: /Next/ }));
    fireEvent.click(screen.getByRole("button", { name: "Stop AirPlay" }));
    expect(p.onTogglePause).toHaveBeenCalledTimes(1);
    expect(p.onMute).toHaveBeenCalledTimes(1);
    expect(onNext).toHaveBeenCalledTimes(1);
    expect(p.onStop).toHaveBeenCalledTimes(1);
    // The seek bar and the TV volume.
    expect(screen.getAllByRole("slider")).toHaveLength(2);
  });

  it("shows connecting with only a way out until the TV takes over", () => {
    const p = renderScreen({ state: "connecting" });
    expect(screen.getByRole("status")).toHaveTextContent("Connecting to Living Room…");
    expect(screen.getByRole("button", { name: "Pause" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Forward 10 seconds" })).toBeDisabled();
    // Only the TV volume: nothing to seek yet.
    expect(screen.getAllByRole("slider")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Stop AirPlay" }));
    expect(p.onStop).toHaveBeenCalledTimes(1);
  });

  it("has no seeking for live, and says it is live", () => {
    renderScreen({ isLive: true });
    expect(screen.getByText("LIVE")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Forward 10 seconds" })).not.toBeInTheDocument();
    expect(screen.getAllByRole("slider")).toHaveLength(1);
  });
});
