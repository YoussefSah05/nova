import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { createPlaybackClock } from "./playbackClock";
import { PlaybackTimeLabel } from "./SeekBar";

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
