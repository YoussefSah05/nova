import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CaptionPicker } from "./CaptionPicker";
import { PlayerSyncMenu } from "./PlayerSyncMenu";
import { MAX_DELAY_SEC, formatDelay, stepDelay, subtitleTrackLabel } from "./subtitleSync";
import type { NativeTrack } from "./playerTypes";

afterEach(cleanup);

const sub = (over: Partial<NativeTrack>): NativeTrack => ({
  id: 3,
  kind: "sub",
  title: null,
  lang: "fre",
  selected: false,
  ...over,
});

describe("delays", () => {
  it("steps on a 0.1 s grid without float drift and stays within the limit", () => {
    let d = 0;
    for (let i = 0; i < 3; i++) d = stepDelay(d, 1);
    expect(d).toBe(0.3);
    expect(stepDelay(MAX_DELAY_SEC, 1)).toBe(MAX_DELAY_SEC);
    expect(stepDelay(-MAX_DELAY_SEC, -1)).toBe(-MAX_DELAY_SEC);
  });

  it("formats with a sign", () => {
    expect(formatDelay(0)).toBe("0 s");
    expect(formatDelay(0.2)).toBe("+0.2 s");
    expect(formatDelay(-1.25)).toBe("−1.3 s");
  });
});

describe("subtitle track labels", () => {
  it("marks forced and image subtitles", () => {
    expect(subtitleTrackLabel(sub({}))).toBe("FRE");
    expect(subtitleTrackLabel(sub({ forced: true, codec: "hdmv_pgs_subtitle" }))).toBe(
      "FRE · Forced · Image"
    );
  });
});

describe("file subtitles in the captions menu", () => {
  it("lists the file's tracks with Off and reports the pick", () => {
    const onFileSubtitle = vi.fn();
    const onClose = vi.fn();
    render(
      <CaptionPicker
        mode="off"
        onChange={vi.fn()}
        open
        onClose={onClose}
        fileSubtitles={[sub({ id: 3 }), sub({ id: 4, lang: "eng", title: "SDH" })]}
        fileSubtitleId={3}
        onFileSubtitle={onFileSubtitle}
      />
    );
    expect(screen.getByRole("menuitemradio", { name: "FRE" })).toHaveAttribute(
      "aria-checked",
      "true"
    );
    fireEvent.click(screen.getByRole("menuitemradio", { name: "SDH (ENG)" }));
    expect(onFileSubtitle).toHaveBeenCalledWith(4);
    fireEvent.click(screen.getByRole("menuitemradio", { name: "File subtitles off" }));
    expect(onFileSubtitle).toHaveBeenLastCalledWith(null);
    expect(onClose).toHaveBeenCalled();
  });

  it("hides the section when the file has no subtitles", () => {
    render(<CaptionPicker mode="off" onChange={vi.fn()} open onClose={vi.fn()} />);
    expect(screen.queryByRole("group", { name: "Subtitles in this file" })).toBeNull();
  });
});

describe("PlayerSyncMenu", () => {
  function open(audioDelay: number | null, subDelay = 0) {
    const onAudioDelay = vi.fn();
    const onSubDelay = vi.fn();
    render(
      <PlayerSyncMenu
        open
        onToggle={vi.fn()}
        onClose={vi.fn()}
        audioDelay={audioDelay}
        onAudioDelay={onAudioDelay}
        subDelay={subDelay}
        onSubDelay={onSubDelay}
      />
    );
    return { onAudioDelay, onSubDelay };
  }

  it("steps and resets each offset", () => {
    const { onAudioDelay, onSubDelay } = open(0.2, -0.5);
    fireEvent.click(screen.getByRole("button", { name: "Audio: later" }));
    expect(onAudioDelay).toHaveBeenCalledWith(0.3);
    fireEvent.click(screen.getByRole("button", { name: "Subtitles: earlier" }));
    expect(onSubDelay).toHaveBeenCalledWith(-0.6);
    fireEvent.click(screen.getAllByRole("button", { name: "Reset" })[1]);
    expect(onSubDelay).toHaveBeenLastCalledWith(0);
    expect(screen.getByText("−0.5 s")).toBeInTheDocument();
  });

  it("leaves out audio when the engine can't shift it", () => {
    open(null);
    expect(screen.queryByRole("button", { name: "Audio: later" })).toBeNull();
    expect(screen.getByRole("button", { name: "Subtitles: later" })).toBeInTheDocument();
  });
});
