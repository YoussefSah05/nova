import type { ContinueWatchingItem } from "@/types";
import type { BrowseItem } from "@/features/browse/queries";

export type FocalItem =
  | { key: string; kind: "resume"; title: string; item: ContinueWatchingItem; reason: string }
  | { key: string; kind: "catalog"; title: string; item: BrowseItem; reason: string };

export const fromResume = (item: ContinueWatchingItem, reason: string): FocalItem => ({
  key: `resume-${item.mediaKind}-${item.mediaId}`,
  kind: "resume",
  title: item.title,
  item,
  reason,
});

export const fromCatalog = (item: BrowseItem, reason: string): FocalItem => ({
  key: item.key,
  kind: "catalog",
  title: item.title,
  item,
  reason,
});

export const unfinishedWatching = (item: ContinueWatchingItem): boolean =>
  item.upNext || !item.durationSec || item.positionSec < item.durationSec * 0.96;

export function initialFocus(
  watching: ContinueWatchingItem[],
  recentTitles: BrowseItem[],
  channels: FocalItem[]
): FocalItem | null {
  const unfinished = watching.filter(unfinishedWatching);
  const newest = [...unfinished].sort((a, b) => b.watchedAt - a.watchedAt)[0];
  if (newest) return fromResume(newest, newest.upNext ? "Up next for you" : "Continue watching");
  const recent =
    recentTitles.find((item) => item.movie?.backdropUrl || item.posterUrl) ?? recentTitles[0];
  if (recent) return fromCatalog(recent, "Recently added");
  return channels[0] ?? null;
}

export function uniqueCandidates(
  items: FocalItem[],
  focus: FocalItem | null,
  limit = 8
): FocalItem[] {
  const seen = new Set(focus ? [focus.key] : []);
  return items
    .filter((item) => {
      if (seen.has(item.key)) return false;
      seen.add(item.key);
      return true;
    })
    .slice(0, limit);
}
