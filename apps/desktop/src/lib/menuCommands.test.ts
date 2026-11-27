import { describe, expect, it, vi } from "vitest";

import { dispatchMenuCommand, onMenuCommand } from "./menuCommands";

describe("menu commands", () => {
  it("fans a command out to every subscriber until it unsubscribes", () => {
    const a = vi.fn();
    const b = vi.fn();
    const stopA = onMenuCommand(a);
    const stopB = onMenuCommand(b);
    dispatchMenuCommand("nav:movies");
    expect(a).toHaveBeenCalledWith("nav:movies");
    expect(b).toHaveBeenCalledWith("nav:movies");
    stopA();
    dispatchMenuCommand("search");
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(2);
    stopB();
  });
});
