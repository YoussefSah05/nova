//! Hooks every Orbit section shares: the Orbit/List view preference, what
//! opening an entry does, and the series episode overlay.

import { useCallback, useEffect, useState } from "react";

import type { SeriesSummary } from "@/types";
import { useActivate } from "@/app/useActivate";
import type { OrbitEntry } from "./entries";
import { EpisodesPanel } from "./EpisodesPanel";

export type BrowseView = "orbit" | "list";

/// The Orbit/List choice per section, kept across launches.
export function useViewPreference(section: string, fallback: BrowseView = "orbit") {
  const storageKey = `nova.view.${section}`;
  const [view, setView] = useState<BrowseView>(() => {
    try {
      const saved = window.localStorage?.getItem(storageKey);
      return saved === "orbit" || saved === "list" ? saved : fallback;
    } catch {
      return fallback;
    }
  });
  useEffect(() => {
    try {
      window.localStorage?.setItem(storageKey, view);
    } catch {
      // Private storage: the choice lasts the session.
    }
  }, [storageKey, view]);
  return [view, setView] as const;
}

/// Selecting an entry opens its page; a single channel has none, so the
/// stage reveals its details instead of tuning in (no accidental play).
export function useOpenEntry() {
  const activate = useActivate();
  return useCallback(
    (entry: OrbitEntry) => {
      if (entry.kind === "live" && (entry.item.memberCount ?? 1) <= 1) return false;
      activate(entry.item);
      return true;
    },
    [activate]
  );
}

/// The series episode browser over the stage.
export function useEpisodesOverlay() {
  const [series, setSeries] = useState<SeriesSummary | null>(null);
  const openFor = useCallback((entry: OrbitEntry) => {
    if (entry.item.series) setSeries(entry.item.series);
  }, []);
  const overlay = series ? (
    <EpisodesPanel series={series} onClose={() => setSeries(null)} />
  ) : undefined;
  return { overlay, openEpisodes: openFor };
}
