//! What Orbit shows: one entry per title or channel, normalized across
//! content kinds. The kind decides the aspect ratio (portrait posters, 16:9
//! broadcast surfaces) and the primary action (Play, Resume, Watch live).

import type { Channel, ContinueWatchingItem, Program } from "@/types";
import { channelToItem, type BrowseItem } from "@/features/browse/queries";
import { nowAndLater } from "@/features/live/timeline";
import type { OrbitShape } from "./pose";

export type OrbitKind = "movie" | "series" | "live";

export interface OrbitEntry {
  key: string;
  kind: OrbitKind;
  shape: OrbitShape;
  title: string;
  /// Artwork that fills the plane: poster, or a programme still for live.
  artUrl: string | null;
  /// Drawn inset on obsidian when there is no artwork (a channel logo).
  logoUrl: string | null;
  item: BrowseItem;
  /// Where the viewer stopped, when the title is in progress.
  resume?: ContinueWatchingItem;
  /// Live: the channel's programmes in the guide window (undefined while
  /// loading, empty when the channel has no guide).
  programs?: Program[];
}

export function kindOf(item: BrowseItem): OrbitKind {
  if (item.kind === "series") return "series";
  if (item.kind === "live") return "live";
  return "movie";
}

export function titleEntry(item: BrowseItem, resume?: ContinueWatchingItem): OrbitEntry {
  const kind = kindOf(item);
  return {
    key: item.key,
    kind,
    shape: kind === "live" ? "landscape" : "portrait",
    title: item.title,
    artUrl: kind === "live" ? null : item.posterUrl,
    logoUrl: kind === "live" ? item.posterUrl : null,
    item,
    resume,
  };
}

/// A channel as a broadcast surface: the current programme's still when the
/// guide has one, otherwise the channel logo.
export function channelEntry(
  channel: Channel,
  programs: Program[] | undefined,
  nowSec: number,
  item: BrowseItem = channelToItem(channel)
): OrbitEntry {
  const { now } = nowAndLater(programs ?? [], nowSec);
  return {
    key: item.key,
    kind: "live",
    shape: "landscape",
    title: channel.name,
    artUrl: now?.iconUrl ?? null,
    logoUrl: channel.logoUrl,
    item,
    programs,
  };
}

/// A verified on-air state: a programme whose start/stop span now. Without
/// guide data a channel is never labelled LIVE.
export function onAir(entry: OrbitEntry, nowSec: number): Program | null {
  if (entry.kind !== "live" || !entry.programs) return null;
  const { now } = nowAndLater(entry.programs, nowSec);
  return now && now.startUtc <= nowSec && nowSec < now.stopUtc ? now : null;
}
