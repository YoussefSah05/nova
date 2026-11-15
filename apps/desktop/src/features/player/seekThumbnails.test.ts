import { describe, expect, it } from "vitest";

import { NO_TILES, addTile, nearestTile } from "./seekThumbnails";
import { chapterAt, sameChapters } from "./playerTypes";

describe("seek thumbnail tiles", () => {
  it("picks the tile covering the time, else the nearest loaded one", () => {
    let tiles = addTile(NO_TILES, 10, 0, "a");
    tiles = addTile(tiles, 10, 5, "f");
    expect(nearestTile(tiles, 55, 100)).toBe("f");
    expect(nearestTile(tiles, 70, 100)).toBe("f");
    expect(nearestTile(tiles, 15, 100)).toBe("a");
    expect(nearestTile(tiles, 100, 100)).toBe("f");
  });

  it("returns nothing without tiles or a duration", () => {
    expect(nearestTile(NO_TILES, 10, 100)).toBeNull();
    expect(nearestTile(addTile(NO_TILES, 10, 0, "a"), 10, 0)).toBeNull();
  });

  it("starts a fresh set when the layout changes and ignores bad indices", () => {
    const ten = addTile(NO_TILES, 10, 3, "x");
    expect(addTile(ten, 10, 10, "y")).toBe(ten);
    const twenty = addTile(ten, 20, 1, "z");
    expect(twenty.count).toBe(20);
    expect(twenty.images[3]).toBeUndefined();
    expect(twenty.images[1]).toBe("z");
  });
});

describe("chapters", () => {
  const chapters = [
    { timeSec: 0, title: "Opening" },
    { timeSec: 90, title: "Part one" },
    { timeSec: 600, title: null },
  ];

  it("finds the chapter a time falls in", () => {
    expect(chapterAt(chapters, 0)?.title).toBe("Opening");
    expect(chapterAt(chapters, 89.9)?.title).toBe("Opening");
    expect(chapterAt(chapters, 90)?.title).toBe("Part one");
    expect(chapterAt(chapters, 700)?.timeSec).toBe(600);
    expect(chapterAt([{ timeSec: 30, title: "Late" }], 10)).toBeNull();
  });

  it("compares chapter lists by value", () => {
    expect(
      sameChapters(
        chapters,
        chapters.map((c) => ({ ...c }))
      )
    ).toBe(true);
    expect(sameChapters(chapters, chapters.slice(1))).toBe(false);
    expect(sameChapters(chapters, [{ ...chapters[0], title: "x" }, ...chapters.slice(1)])).toBe(
      false
    );
  });
});
