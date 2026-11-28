import { describe, expect, it } from "vitest";

import { describePlaybackError } from "./playbackError";

describe("describePlaybackError", () => {
  it("explains an engine load failure and keeps the engine's words as detail", () => {
    expect(describePlaybackError("loading failed")).toEqual({
      title: "This stream didn't open",
      reason: "The provider didn't send playable video. It may be offline right now.",
      detail: "loading failed",
    });
  });

  it("tells access refusals apart from network failures", () => {
    expect(describePlaybackError("HTTP error 403 Forbidden").title).toBe(
      "This stream isn't available to you"
    );
    expect(describePlaybackError("Connection timed out").title).toBe("Couldn't reach the provider");
    expect(describePlaybackError("HTTP error 404 Not Found").title).toBe(
      "This stream is no longer there"
    );
  });

  it("falls back to a neutral reason for unknown messages", () => {
    const copy = describePlaybackError("something odd");
    expect(copy.title).toBe("Playback stopped");
    expect(copy.detail).toBe("something odd");
  });
});
