import { beforeEach, expect, it } from "vitest";

import type { BrowseItem } from "@/features/browse/queries";
import type { CanonicalMediaSummary } from "@/types";
import { initials, readShowcaseView, ringStep, showcaseOptions, titleMeta, wrap } from "./model";

beforeEach(() => window.localStorage.clear());

it("offers channel and title showcases, defaulting to Sphere and Hero", () => {
  expect(showcaseOptions("live").map((o) => o.value)).toEqual(["sphere", "shelf", "ring", "grid"]);
  expect(showcaseOptions("movies").map((o) => o.value)).toEqual([
    "hero",
    "gallery",
    "sphere",
    "grid",
  ]);
  expect(readShowcaseView("live")).toBe("sphere");
  expect(readShowcaseView("series")).toBe("hero");
});

it("ignores a saved view that does not belong to the media type", () => {
  window.localStorage.setItem("nova.universe.showcase.movies", "ring");
  expect(readShowcaseView("movies")).toBe("hero");
  window.localStorage.setItem("nova.universe.showcase.live", "shelf");
  expect(readShowcaseView("live")).toBe("shelf");
});

it("steps around a ring the short way", () => {
  expect(wrap(-1, 8)).toBe(7);
  expect(ringStep(7, 0, 8)).toBe(-1);
  expect(ringStep(3, 0, 8)).toBe(3);
  expect(ringStep(5, 0, 8)).toBe(-3);
});

it("builds monograms and film meta lines", () => {
  expect(initials("National Geographic")).toBe("NG");
  expect(initials("MTV")).toBe("MTV");
  expect(initials("Nickelodeon")).toBe("NI");
  expect(initials("  ")).toBe("•");
  const movie = {
    year: 2022,
    runtimeMin: 137,
    rating: 7.04,
    genres: [],
  } as unknown as CanonicalMediaSummary;
  expect(titleMeta({ movie, subtitle: null } as BrowseItem)).toBe("2022 · 2 h 17 min · ★ 7.0");
  const short = {
    year: null,
    runtimeMin: 45,
    rating: null,
    genres: ["Drama"],
  } as unknown as CanonicalMediaSummary;
  expect(titleMeta({ movie: short, subtitle: null } as BrowseItem)).toBe("45 min");
  expect(titleMeta({ subtitle: "Drama" } as BrowseItem)).toBe("Drama");
});
