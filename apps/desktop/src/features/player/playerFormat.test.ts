import { describe, expect, it } from "vitest";

import { cardCentre } from "./playerFormat";

describe("cardCentre", () => {
  it("follows the pointer inside the bar", () => {
    expect(cardCentre(300, 600, 200)).toBe(300);
  });

  it("keeps the card inside both ends", () => {
    expect(cardCentre(0, 600, 200)).toBe(100);
    expect(cardCentre(600, 600, 200)).toBe(500);
  });

  it("centres a card wider than the bar", () => {
    expect(cardCentre(10, 150, 200)).toBe(75);
  });
});
