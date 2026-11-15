import { render, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { pickNext, useSpatialNavigation, type NavBox } from "./spatialNav";

const box = (left: number, top: number, w = 100, h = 150): NavBox => ({
  left,
  top,
  right: left + w,
  bottom: top + h,
});

// Two rails of four cards (110 px apart), then a ragged grid row of one.
const A = [0, 110, 220, 330].map((x) => box(x, 0));
const B = [0, 110, 220, 330].map((x) => box(x + 40, 200));
const C = [box(0, 400)];
const ALL = [...A, ...B, ...C];

describe("pickNext", () => {
  it("moves left and right within the row and stops at its ends", () => {
    expect(pickNext(A[1], ALL, "right")).toBe(2);
    expect(pickNext(A[1], ALL, "left")).toBe(0);
    expect(pickNext(A[3], ALL, "right")).toBe(-1);
    expect(pickNext(A[0], ALL, "left")).toBe(-1);
  });

  it("goes to the nearest row and the closest column", () => {
    // A[2] centre 270: B[2] centre 310, B[1] centre 200 → B[2].
    expect(pickNext(A[2], ALL, "down")).toBe(4 + 2);
    expect(pickNext(B[0], ALL, "up")).toBe(0);
    expect(pickNext(A[0], ALL, "up")).toBe(-1);
  });

  it("reaches a ragged last row from any column", () => {
    expect(pickNext(B[3], ALL, "down")).toBe(8);
    expect(pickNext(C[0], ALL, "down")).toBe(-1);
  });

  it("skips past a row it isn't aligned with only by distance, not order", () => {
    const shuffled = [C[0], B[1], A[3]];
    expect(pickNext(A[1], shuffled, "down")).toBe(1);
  });
});

function mount(markup: string) {
  document.body.innerHTML = markup;
  const rects: Record<string, NavBox> = {
    a1: box(0, 0),
    a2: box(110, 0),
    b1: box(0, 200),
    hidden: box(0, 0, 0, 0),
    other: box(220, 0),
    a3: box(220, 0),
    a4: box(330, 0),
  };
  for (const el of document.querySelectorAll<HTMLElement>("[id]")) {
    const r = rects[el.id] ?? box(0, 0, 0, 0);
    el.getBoundingClientRect = () =>
      ({
        ...r,
        x: r.left,
        y: r.top,
        width: r.right - r.left,
        height: r.bottom - r.top,
        toJSON: () => r,
      }) as DOMRect;
  }
}

function press(key: string, init: KeyboardEventInit = {}) {
  const target = document.activeElement ?? document.body;
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

const SCREENS = `
  <div class="nova-screen">
    <button id="a1" data-nav-item>A1</button>
    <button id="a2" data-nav-item>A2</button>
    <button id="b1" data-nav-item>B1</button>
    <button id="hidden" data-nav-item>Hidden</button>
    <button id="plain">Favourite</button>
  </div>
  <div class="nova-screen" inert>
    <button id="other" data-nav-item>Other screen</button>
  </div>`;

afterEach(() => {
  document.body.innerHTML = "";
});

describe("useSpatialNavigation", () => {
  it("moves focus between cards of the same screen", () => {
    renderHook(() => useSpatialNavigation());
    mount(SCREENS);
    document.getElementById("a1")!.focus();
    expect(press("ArrowRight").defaultPrevented).toBe(true);
    expect(document.activeElement?.id).toBe("a2");
    // The inert screen's card is further right; the row ends here.
    press("ArrowRight");
    expect(document.activeElement?.id).toBe("a2");
    press("ArrowDown");
    expect(document.activeElement?.id).toBe("b1");
    press("ArrowUp");
    expect(document.activeElement?.id).toBe("a1");
  });

  it("leaves other focus, modified keys and taken keys alone", () => {
    renderHook(() => useSpatialNavigation());
    mount(SCREENS);
    document.getElementById("plain")!.focus();
    expect(press("ArrowRight").defaultPrevented).toBe(false);
    expect(document.activeElement?.id).toBe("plain");

    document.getElementById("a1")!.focus();
    expect(press("ArrowRight", { shiftKey: true }).defaultPrevented).toBe(false);
    expect(press("ArrowRight", { metaKey: true }).defaultPrevented).toBe(false);
    expect(document.activeElement?.id).toBe("a1");

    const taken = (e: KeyboardEvent) => e.preventDefault();
    document.getElementById("a1")!.addEventListener("keydown", taken);
    press("ArrowRight");
    expect(document.activeElement?.id).toBe("a1");
  });

  it("stands down while the player or a modal dialog is open", () => {
    renderHook(() => useSpatialNavigation());
    mount(SCREENS);
    const { unmount } = render(<div data-player-surface />, {
      container: document.body.appendChild(document.createElement("div")),
    });
    document.getElementById("a1")!.focus();
    expect(press("ArrowRight").defaultPrevented).toBe(false);
    expect(document.activeElement?.id).toBe("a1");
    unmount();
    press("ArrowRight");
    expect(document.activeElement?.id).toBe("a2");
  });

  it("skips disabled cards and cards in an inert region of the screen", () => {
    renderHook(() => useSpatialNavigation());
    mount(`
      <div class="nova-screen">
        <button id="a1" data-nav-item>A1</button>
        <button id="a2" data-nav-item disabled>Loading</button>
        <div inert><button id="a3" data-nav-item>Inert</button></div>
        <button id="a4" data-nav-item>A4</button>
      </div>`);
    document.getElementById("a1")!.focus();
    press("ArrowRight");
    expect(document.activeElement?.id).toBe("a4");
  });

  it("lets the screen scroll past the last row, but not a rail past its end", () => {
    renderHook(() => useSpatialNavigation());
    mount(SCREENS);
    document.getElementById("b1")!.focus();
    expect(press("ArrowDown").defaultPrevented).toBe(false);
    document.getElementById("a1")!.focus();
    expect(press("ArrowUp").defaultPrevented).toBe(false);
    expect(press("ArrowLeft").defaultPrevented).toBe(true);
    expect(document.activeElement?.id).toBe("a1");
  });

  it("stands down while a modal dialog is open", () => {
    renderHook(() => useSpatialNavigation());
    mount(SCREENS + '<div role="dialog" aria-modal="true"></div>');
    document.getElementById("a1")!.focus();
    expect(press("ArrowRight").defaultPrevented).toBe(false);
    expect(document.activeElement?.id).toBe("a1");
  });
});
