//! Hooks and helpers the My Universe showcases share.

import { useCallback, type KeyboardEvent } from "react";

import type { BrowseItem } from "@/features/browse/queries";
import { useTitleArt } from "@/features/browse/titleArt";
import { tmdbSized } from "@/lib/artwork";
import { titleBackdrop, wrap } from "./model";

/// Arrow keys (and Home/End) move the selection; Enter runs the main action.
export function useStepKeys(
  count: number,
  active: number,
  onActive: (index: number) => void,
  onEnter?: () => void
) {
  return useCallback(
    (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || count === 0) return;
      let next: number | null = null;
      if (e.key === "ArrowRight" || e.key === "ArrowDown") next = wrap(active + 1, count);
      else if (e.key === "ArrowLeft" || e.key === "ArrowUp") next = wrap(active - 1, count);
      else if (e.key === "Home") next = 0;
      else if (e.key === "End") next = count - 1;
      else if (e.key === "Enter" && onEnter && e.target === e.currentTarget) {
        e.preventDefault();
        onEnter();
        return;
      }
      if (next === null) return;
      e.preventDefault();
      onActive(next);
    },
    [count, active, onActive, onEnter]
  );
}

/// The selected title's backdrop, for a scene to sit in front of.
export function useSelectedBackdrop(item: BrowseItem | undefined, profileId: string) {
  const art = useTitleArt(profileId, item ?? null);
  if (!item) return null;
  return (
    tmdbSized(art?.backdropUrl ?? titleBackdrop(item), "w1280") ?? tmdbSized(item.posterUrl, "w780")
  );
}

export function watchLabel(item: BrowseItem): string {
  return (item.memberCount ?? 1) > 1 ? `Open ${item.memberCount} channels` : "Watch live";
}
