import { describe, expect, it } from "vitest";

import { applyGeometry } from "./windowEnvironment";

describe("applyGeometry", () => {
  it("writes the notch band into CSS variables and flags", () => {
    const root = document.createElement("html");
    applyGeometry({ safeTop: 38, notchLeft: 660, notchRight: 660, fullscreen: true }, root);
    expect(root.style.getPropertyValue("--safe-top")).toBe("38px");
    expect(root.style.getPropertyValue("--notch-left")).toBe("660px");
    expect(root.hasAttribute("data-fullscreen")).toBe(true);
    expect(root.hasAttribute("data-notch")).toBe(true);
  });

  it("clears the band when the window leaves fullscreen", () => {
    const root = document.createElement("html");
    applyGeometry({ safeTop: 38, notchLeft: 660, notchRight: 660, fullscreen: true }, root);
    applyGeometry({ safeTop: 0, notchLeft: 0, notchRight: 0, fullscreen: false }, root);
    expect(root.style.getPropertyValue("--safe-top")).toBe("0px");
    expect(root.hasAttribute("data-notch")).toBe(false);
    expect(root.hasAttribute("data-fullscreen")).toBe(false);
  });
});
