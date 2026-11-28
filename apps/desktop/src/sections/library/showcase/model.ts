//! My Universe showcases: the ways a saved list can be presented, the choice
//! kept per media type, and the small pure helpers the views share.

import { useEffect, useState } from "react";

import type { BrowseItem, BrowseTab } from "@/features/browse/queries";

export type ShowcaseView = "grid" | "shelf" | "ring" | "gallery" | "hero" | "sphere";

export interface ShowcaseOption {
  value: ShowcaseView;
  label: string;
}

const CHANNEL_VIEWS: ShowcaseOption[] = [
  { value: "sphere", label: "Sphere" },
  { value: "shelf", label: "Shelf" },
  { value: "ring", label: "Ring" },
  { value: "grid", label: "Grid" },
];
const TITLE_VIEWS: ShowcaseOption[] = [
  { value: "hero", label: "Hero" },
  { value: "gallery", label: "Gallery" },
  { value: "sphere", label: "Sphere" },
  { value: "grid", label: "Grid" },
];

export function showcaseOptions(tab: BrowseTab): ShowcaseOption[] {
  return tab === "live" ? CHANNEL_VIEWS : TITLE_VIEWS;
}

function defaultView(tab: BrowseTab): ShowcaseView {
  return tab === "live" ? "sphere" : "hero";
}

function storageKey(tab: BrowseTab) {
  return `nova.universe.showcase.${tab}`;
}

export function readShowcaseView(tab: BrowseTab): ShowcaseView {
  try {
    const saved = window.localStorage?.getItem(storageKey(tab));
    if (saved && showcaseOptions(tab).some((o) => o.value === saved)) return saved as ShowcaseView;
  } catch {
    // Private storage: the default for this session.
  }
  return defaultView(tab);
}

/// The showcase for a media type, remembered across launches.
export function useShowcaseView(tab: BrowseTab) {
  const [views, setViews] = useState<Record<BrowseTab, ShowcaseView>>(() => ({
    live: readShowcaseView("live"),
    movies: readShowcaseView("movies"),
    series: readShowcaseView("series"),
  }));
  const view = views[tab];
  useEffect(() => {
    try {
      window.localStorage?.setItem(storageKey(tab), view);
    } catch {
      // Private storage: the choice lasts the session.
    }
  }, [tab, view]);
  const setView = (next: ShowcaseView) => setViews((prev) => ({ ...prev, [tab]: next }));
  return [view, setView] as const;
}

/// How many titles each showcase presents at once; the grid shows them all.
export const SHOWCASE_LIMIT: Record<Exclude<ShowcaseView, "grid">, number> = {
  sphere: 16,
  ring: 12,
  shelf: 60,
  gallery: 40,
  hero: 40,
};

/// The wide art for a title: its backdrop, else the poster (shown blurred).
export function titleBackdrop(item: BrowseItem): string | null {
  return item.movie?.backdropUrl ?? item.series?.backdropUrl ?? null;
}

/// "2022 · 2 h 17 min · ★ 7.0" for a film; the category line for a show.
export function titleMeta(item: BrowseItem): string {
  const m = item.movie;
  if (m) {
    const parts: string[] = [];
    if (m.year) parts.push(String(m.year));
    if (m.runtimeMin) {
      const h = Math.floor(m.runtimeMin / 60);
      const min = m.runtimeMin % 60;
      parts.push(h > 0 ? `${h} h${min ? ` ${min} min` : ""}` : `${min} min`);
    }
    if (m.rating) parts.push(`★ ${m.rating.toFixed(1)}`);
    if (parts.length === 0 && m.genres[0]) parts.push(m.genres[0]);
    return parts.join(" · ");
  }
  return item.subtitle ?? "";
}

export function titleOverview(item: BrowseItem): string | null {
  return item.movie?.overview ?? null;
}

/// A channel's category for the eyebrow ("Documentary"), else "Live TV".
export function channelCategory(item: BrowseItem): string {
  return item.channel?.category ?? item.subtitle?.split(" / ").pop() ?? "Live TV";
}

/// Up to two initials for a monogram when there is no logo.
export function initials(name: string): string {
  const words = name
    .replace(/[^\p{L}\p{N} ]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return "•";
  if (words.length === 1) {
    const word = words[0];
    return (word.length <= 4 ? word : word.slice(0, 2)).toUpperCase();
  }
  return (words[0][0] + words[1][0]).toUpperCase();
}

/// Wrap an index into `[0, n)`.
export function wrap(index: number, n: number): number {
  return n === 0 ? 0 : ((index % n) + n) % n;
}

/// Shortest signed step from `active` to `index` around a ring of `n`.
export function ringStep(index: number, active: number, n: number): number {
  let step = wrap(index - active, n);
  if (step > n / 2) step -= n;
  return step;
}
