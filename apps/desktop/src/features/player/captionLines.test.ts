import { describe, expect, it } from "vitest";

import { breakCaptionLines, MAX_LINE_CHARS } from "./captionLines";

describe("breakCaptionLines", () => {
  it("keeps a short caption on one line", () => {
    expect(breakCaptionLines("  Hello there.  ")).toBe("Hello there.");
  });

  // Same case as the Rust `break_lines` test, so both renderers agree.
  it("breaks a long caption at the clause, within the line limit", () => {
    const lines = breakCaptionLines(
      "If you want to come with us tonight, you need to be ready by eight"
    ).split("\n");
    expect(lines).toEqual([
      "If you want to come with us tonight,",
      "you need to be ready by eight",
    ]);
    for (const line of lines) expect([...line].length).toBeLessThanOrEqual(MAX_LINE_CHARS);
  });

  it("never ends the first line on an article", () => {
    const [first] = breakCaptionLines(
      "We drove all night through the mountains and the rain to reach the coast"
    ).split("\n");
    expect(first.split(" ").at(-1)).not.toBe("the");
  });

  it("breaks after a spaced dash, as at a comma", () => {
    const [first] = breakCaptionLines(
      "The plan was simple - we leave before dawn and never look back"
    ).split("\n");
    expect(first).toBe("The plan was simple -");
  });

  it("leaves text that already has a line break alone", () => {
    expect(
      breakCaptionLines("one line\nand another that is quite a bit longer than the limit")
    ).toBe("one line\nand another that is quite a bit longer than the limit");
  });
});
