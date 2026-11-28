//! Arrow-key navigation between cards, by where they are on screen. Each
//! card's main button carries `data-nav-item`. Left and Right stay in the
//! card's row; Up and Down go to the nearest row above or below and the card
//! there closest in horizontal position. Rows and grids need no markup, and a
//! virtualized grid works with the rows it has mounted.

import { useEffect } from "react";

export type NavDirection = "left" | "right" | "up" | "down";

export interface NavBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/// Edges closer than this count as touching (sub-pixel layout).
const EPS = 1;

const DIRECTIONS: Record<string, NavDirection> = {
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down",
};

const centreX = (b: NavBox) => (b.left + b.right) / 2;
const overlapsVertically = (a: NavBox, b: NavBox) =>
  Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > EPS;

/// Index of the box to move to from `from`, or -1 when there is none.
export function pickNext(from: NavBox, boxes: NavBox[], dir: NavDirection): number {
  let best = -1;
  if (dir === "left" || dir === "right") {
    // The nearest card in the same row, by the gap between edges.
    let bestGap = Infinity;
    boxes.forEach((b, i) => {
      if (!overlapsVertically(from, b)) return;
      const gap = dir === "right" ? b.left - from.right : from.left - b.right;
      if (gap < -EPS) return;
      if (gap < bestGap) {
        bestGap = gap;
        best = i;
      }
    });
    return best;
  }
  // The nearest row in that direction: the smallest gap to a card past the
  // current one's edge. Then, among the cards of that row, the closest centre.
  const gapOf = (b: NavBox) => (dir === "down" ? b.top - from.bottom : from.top - b.bottom);
  let rowGap = Infinity;
  let row: NavBox | null = null;
  for (const b of boxes) {
    const gap = gapOf(b);
    if (gap < -EPS) continue;
    if (gap < rowGap) {
      rowGap = gap;
      row = b;
    }
  }
  if (!row) return -1;
  let bestDx = Infinity;
  const x = centreX(from);
  boxes.forEach((b, i) => {
    if (gapOf(b) < -EPS || !overlapsVertically(b, row)) return;
    const dx = Math.abs(centreX(b) - x);
    if (dx < bestDx) {
      bestDx = dx;
      best = i;
    }
  });
  return best;
}

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
    : false;
}

/// Moves focus between `data-nav-item` elements of the focused one's screen
/// on arrow keys. Keys another handler took (`preventDefault`), modified keys
/// and focus outside a card are left alone.
export function useSpatialNavigation(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const dir = DIRECTIONS[e.key];
      if (!dir || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      const from = e.target instanceof HTMLElement ? e.target : null;
      if (!from?.matches("[data-nav-item]")) return;
      // The player and modal dialogs sit over the screen and own the keys,
      // even while focus is still on the card that opened them.
      if (document.querySelector('[data-player-surface], [role="dialog"][aria-modal="true"]'))
        return;
      const scope = from.closest(".nova-screen") ?? document.body;
      const items: HTMLElement[] = [];
      const boxes: NavBox[] = [];
      for (const el of scope.querySelectorAll<HTMLElement>("[data-nav-item]")) {
        // A disabled card (still loading) can't take focus: skip it.
        if (el === from || el.closest("[inert]") || el.matches(":disabled")) continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        items.push(el);
        boxes.push(r);
      }
      const next = items[pickNext(from.getBoundingClientRect(), boxes, dir)];
      // Past the last row the screen scrolls as usual, so content above or
      // below the cards stays reachable; at a row's end nothing happens (no
      // sideways scroll of the rail without the focus).
      if (!next) {
        if (dir === "left" || dir === "right") e.preventDefault();
        // Past the first card of a row: on to the sidebar's current section.
        if (dir === "left") document.querySelector<HTMLElement>("[data-rail-current]")?.focus();
        return;
      }
      e.preventDefault();
      next.focus({ preventScroll: true });
      next.scrollIntoView?.({
        block: "nearest",
        inline: "nearest",
        behavior: prefersReducedMotion() ? "auto" : "smooth",
      });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
