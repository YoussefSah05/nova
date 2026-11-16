import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { createPlaybackClock } from "./playbackClock";
import { LiveBar, PlaybackTimeLabel, SeekBar } from "./SeekBar";

describe("PlaybackTimeLabel", () => {
  it("switches between elapsed and remaining time on click", () => {
    const clock = createPlaybackClock({ positionSec: 83, durationSec: 2_700 });
    render(<PlaybackTimeLabel clock={clock} />);
    const button = screen.getByRole("button", { name: "Show time remaining" });
    expect(button).toHaveTextContent("1:23 / 45:00");
    fireEvent.click(button);
    expect(screen.getByRole("button", { name: "Show elapsed time" })).toHaveTextContent(
      "-43:37 / 45:00"
    );
  });

  it("shows a pending seek target in place of the playhead", () => {
    const clock = createPlaybackClock({ positionSec: 83, durationSec: 2_700 });
    render(<PlaybackTimeLabel clock={clock} previewSec={600} />);
    expect(screen.getByRole("button")).toHaveTextContent("10:00 / 45:00");
  });
});

describe("SeekBar", () => {
  // The slider measures its thumb.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  // jsdom has no PointerEvent, so fired pointer events lose their coordinates.
  if (typeof window.PointerEvent === "undefined") {
    vi.stubGlobal("PointerEvent", class extends MouseEvent {});
  }

  function hoverAt(bar: HTMLElement, pct: number) {
    bar.getBoundingClientRect = () =>
      ({ left: 0, width: 400, top: 0, height: 10, right: 400, bottom: 10 }) as DOMRect;
    fireEvent.pointerMove(bar, { clientX: pct * 400 });
  }

  it("marks chapter starts and names the hovered chapter", () => {
    const clock = createPlaybackClock({ positionSec: 0, durationSec: 1_000 });
    const { container } = render(
      <SeekBar
        clock={clock}
        onSeek={() => {}}
        chapters={[
          { timeSec: 0, title: "Opening" },
          { timeSec: 250, title: "The heist" },
        ]}
      />
    );
    // The mark at 0 is not drawn.
    expect(container.querySelectorAll("[data-chapter-tick]")).toHaveLength(1);
    hoverAt(container.querySelector("[data-seekbar]") as HTMLElement, 0.5);
    expect(screen.getByText("The heist")).toBeInTheDocument();
    expect(screen.getByText("8:20")).toBeInTheDocument();
  });

  it("draws duplicate chapter times without key clashes", () => {
    const clock = createPlaybackClock({ positionSec: 0, durationSec: 1_000 });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { container } = render(
      <SeekBar
        clock={clock}
        onSeek={() => {}}
        chapters={[
          { timeSec: 300, title: "A" },
          { timeSec: 300, title: "B" },
        ]}
      />
    );
    expect(container.querySelectorAll("[data-chapter-tick]")).toHaveLength(2);
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it("shows the thumbnail for the hovered time", () => {
    const clock = createPlaybackClock({ positionSec: 0, durationSec: 1_000 });
    const thumbnailAt = vi.fn(() => "data:image/jpeg;base64,AA==");
    const { container } = render(
      <SeekBar clock={clock} onSeek={() => {}} thumbnailAt={thumbnailAt} />
    );
    hoverAt(container.querySelector("[data-seekbar]") as HTMLElement, 0.25);
    expect(thumbnailAt).toHaveBeenLastCalledWith(250);
    expect(container.querySelector("img")?.getAttribute("src")).toBe("data:image/jpeg;base64,AA==");
  });
});

describe("LiveBar", () => {
  it("shows a Live status at the edge and a Go live button behind it", () => {
    const clock = createPlaybackClock({ positionSec: 100, durationSec: 0 });
    const jump = vi.fn();
    const view = render(<LiveBar clock={clock} isAtLiveEdge={() => true} onJumpToLive={jump} />);
    expect(screen.getByRole("status")).toHaveTextContent("Live");
    expect(screen.queryByRole("button")).toBeNull();

    view.rerender(<LiveBar clock={clock} isAtLiveEdge={() => false} onJumpToLive={jump} />);
    fireEvent.click(screen.getByRole("button", { name: "Go live" }));
    expect(jump).toHaveBeenCalledOnce();
  });
});
