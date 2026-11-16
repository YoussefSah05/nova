import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { RemotePlaybackScreen } from "./RemotePlayback";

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
          label="Playing on AirPlay"
          title="Fixture film"
          isLive={false}
          positionSec={10}
          durationSec={100}
          paused={false}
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
});
