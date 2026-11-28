import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PlayingContext } from "@/app/playback";
import { ScreenActiveContext } from "@/lib/screenActive";
import { setLowPower, useEffectsAllowed } from "./effects";

function mockMedia(matching: string[]) {
  vi.stubGlobal("WebGL2RenderingContext", class {});
  vi.stubGlobal(
    "matchMedia",
    (query: string) =>
      ({
        matches: matching.includes(query),
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList
  );
}

function wrapper({ playing = false, active = true }) {
  return ({ children }: { children: ReactNode }) => (
    <PlayingContext.Provider value={playing}>
      <ScreenActiveContext.Provider value={active}>{children}</ScreenActiveContext.Provider>
    </PlayingContext.Provider>
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  setLowPower(false);
});

describe("useEffectsAllowed", () => {
  it("allows effects on a visible screen with nothing playing", () => {
    mockMedia([]);
    const { result } = renderHook(useEffectsAllowed, { wrapper: wrapper({}) });
    expect(result.current).toBe(true);
  });

  it("stops effects while the player is open", () => {
    mockMedia([]);
    const { result } = renderHook(useEffectsAllowed, { wrapper: wrapper({ playing: true }) });
    expect(result.current).toBe(false);
  });

  it("stops effects on a hidden screen", () => {
    mockMedia([]);
    const { result } = renderHook(useEffectsAllowed, { wrapper: wrapper({ active: false }) });
    expect(result.current).toBe(false);
  });

  it("respects reduced motion and reduced transparency", () => {
    mockMedia(["(prefers-reduced-motion: reduce)"]);
    expect(renderHook(useEffectsAllowed, { wrapper: wrapper({}) }).result.current).toBe(false);
    mockMedia(["(prefers-reduced-transparency: reduce)"]);
    expect(renderHook(useEffectsAllowed, { wrapper: wrapper({}) }).result.current).toBe(false);
  });

  it("stays off where WebGL2 is unavailable", () => {
    vi.stubGlobal(
      "matchMedia",
      () =>
        ({
          matches: false,
          addEventListener() {},
          removeEventListener() {},
        }) as unknown as MediaQueryList
    );
    expect(renderHook(useEffectsAllowed, { wrapper: wrapper({}) }).result.current).toBe(false);
  });

  it("follows Low Power Mode", () => {
    mockMedia([]);
    const { result } = renderHook(useEffectsAllowed, { wrapper: wrapper({}) });
    act(() => setLowPower(true));
    expect(result.current).toBe(false);
    act(() => setLowPower(false));
    expect(result.current).toBe(true);
  });
});
