import { act, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PlayerNotice } from "./PlayerNotice";
import { NOTICE_EXIT_MS, NOTICE_VISIBLE_MS, usePlayerNotice } from "./usePlayerNotice";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("usePlayerNotice", () => {
  it("shows a notice, starts its exit after a second and then removes it", () => {
    const { result } = renderHook(() => usePlayerNotice());
    act(() => result.current.show("Volume 50%"));
    expect(result.current.notice).toMatchObject({ text: "Volume 50%", leaving: false });
    act(() => vi.advanceTimersByTime(NOTICE_VISIBLE_MS));
    expect(result.current.notice?.leaving).toBe(true);
    act(() => vi.advanceTimersByTime(NOTICE_EXIT_MS));
    expect(result.current.notice).toBeNull();
  });

  it("restarts the timer when a new notice replaces the old one", () => {
    const { result } = renderHook(() => usePlayerNotice());
    act(() => result.current.show("Volume 50%"));
    act(() => vi.advanceTimersByTime(NOTICE_VISIBLE_MS - 100));
    act(() => result.current.show("Volume 55%"));
    act(() => vi.advanceTimersByTime(NOTICE_VISIBLE_MS - 1));
    expect(result.current.notice).toMatchObject({ text: "Volume 55%", leaving: false });
  });

  it("renders the text in a live status region", () => {
    render(<PlayerNotice notice={{ id: 1, text: "Speed 1.5×", leaving: false }} />);
    expect(screen.getByRole("status")).toHaveTextContent("Speed 1.5×");
  });
});
