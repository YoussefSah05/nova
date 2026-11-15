import { act, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { createPlaybackClock, usePlaybackClock, type PlaybackClock } from "./playbackClock";

describe("createPlaybackClock", () => {
  it("notifies listeners only when a value changes", () => {
    const clock = createPlaybackClock();
    const listener = vi.fn();
    const unsubscribe = clock.subscribe(listener);

    clock.set({ positionSec: 1 });
    clock.set({ positionSec: 1 });
    clock.set({ durationSec: 0 });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(clock.get()).toEqual({ positionSec: 1, durationSec: 0, bufferedEndSec: 0 });

    unsubscribe();
    clock.set({ positionSec: 2 });
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

function Seconds({ clock, onRender }: { clock: PlaybackClock; onRender: () => void }) {
  onRender();
  const seconds = usePlaybackClock(clock, (t) => Math.floor(t.positionSec));
  return <span data-testid="seconds">{seconds}</span>;
}

function Parent({
  clock,
  onParent,
  onChild,
}: {
  clock: PlaybackClock;
  onParent: () => void;
  onChild: () => void;
}) {
  onParent();
  return <Seconds clock={clock} onRender={onChild} />;
}

describe("usePlaybackClock", () => {
  it("re-renders only the subscriber, at the selector's granularity", () => {
    const clock = createPlaybackClock();
    const onParent = vi.fn();
    const onChild = vi.fn();
    render(<Parent clock={clock} onParent={onParent} onChild={onChild} />);
    expect(onParent).toHaveBeenCalledTimes(1);
    expect(onChild).toHaveBeenCalledTimes(1);

    act(() => clock.set({ positionSec: 0.4 }));
    act(() => clock.set({ positionSec: 0.8 }));
    expect(onChild).toHaveBeenCalledTimes(1);

    act(() => clock.set({ positionSec: 1.2 }));
    expect(screen.getByTestId("seconds").textContent).toBe("1");
    expect(onChild).toHaveBeenCalledTimes(2);
    expect(onParent).toHaveBeenCalledTimes(1);
  });

  it("follows the clock as soon as it is enabled", () => {
    const clock = createPlaybackClock({ positionSec: 5 });
    function Probe({ enabled }: { enabled: boolean }) {
      const value = usePlaybackClock(clock, (t) => t.positionSec, { enabled, fallback: 0 });
      return <span data-testid="value">{value}</span>;
    }
    const { rerender } = render(<Probe enabled={false} />);
    expect(screen.getByTestId("value").textContent).toBe("0");
    rerender(<Probe enabled />);
    expect(screen.getByTestId("value").textContent).toBe("5");
    act(() => clock.set({ positionSec: 7 }));
    expect(screen.getByTestId("value").textContent).toBe("7");
  });

  it("returns the fallback and ignores changes while disabled", () => {
    const clock = createPlaybackClock({ positionSec: 5 });
    function Probe() {
      const value = usePlaybackClock(clock, (t) => t.positionSec, { enabled: false, fallback: 0 });
      return <span data-testid="value">{value}</span>;
    }
    render(<Probe />);
    act(() => clock.set({ positionSec: 9 }));
    expect(screen.getByTestId("value").textContent).toBe("0");
  });
});
