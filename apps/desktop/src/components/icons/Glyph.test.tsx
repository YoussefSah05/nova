import { render } from "@testing-library/react";
import { expect, test } from "vitest";

import { GLYPHS, Glyph, Play, strokeFor } from "./index";

const sources = import.meta.glob("../../assets/open-geometry/icons/*.svg", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

test("the glyph table matches the Open Geometry SVGs (run scripts/open-geometry-glyphs.mjs)", () => {
  const fromSvg = Object.fromEntries(
    Object.entries(sources).map(([path, svg]) => [
      path
        .split("/")
        .pop()!
        .replace(/\.svg$/, ""),
      /\bd="([^"]+)"/.exec(svg)![1],
    ])
  );
  expect(GLYPHS).toEqual(fromSvg);
});

test("a glyph is one decorative stroke in the text colour", () => {
  const { container } = render(<Play size={20} strokeWidth={3} className="x" />);
  const svg = container.querySelector("svg")!;
  expect(svg.getAttribute("aria-hidden")).toBe("true");
  expect(svg.getAttribute("stroke")).toBe("currentColor");
  expect(svg.getAttribute("fill")).toBe("none");
  // The caller's stroke width is ignored: one weight for the whole set.
  expect(svg.getAttribute("stroke-width")).toBe(String(strokeFor(20)));
  expect(svg.getAttribute("class")).toBe("nova-glyph x");
  expect(container.querySelectorAll("path")).toHaveLength(1);
});

test("a labelled glyph is exposed to assistive technology", () => {
  const { getByRole } = render(<Glyph name="live" role="img" aria-label="Live" />);
  expect(getByRole("img", { name: "Live" })).toBeTruthy();
});

test("small glyphs keep at least a 1.25 px line", () => {
  expect(strokeFor(24)).toBe(1.45);
  expect((strokeFor(14) * 14) / 24).toBeCloseTo(1.25);
});
