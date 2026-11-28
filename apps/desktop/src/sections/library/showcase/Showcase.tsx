//! A saved list presented as one of the My Universe showcases. It reads the
//! first page of the same query the grid uses (so search and order apply),
//! keeps the selection, and owns the loading, error and empty states.

import { useEffect, useMemo, useState, type ReactNode } from "react";

import {
  useBrowseGrid,
  type BrowseFilters,
  type BrowseItem,
  type BrowseTab,
} from "@/features/browse/queries";
import { ChannelRing, ChannelShelf } from "./ChannelViews";
import { SHOWCASE_LIMIT, type ShowcaseView } from "./model";
import { PlanetSphere } from "./PlanetSphere";
import { TitleGallery, TitleHeroShelf } from "./TitleViews";

export function Showcase({
  view,
  tab,
  profileId,
  sourceId,
  filters,
  emptyState,
  onActivate,
  onView,
}: {
  view: Exclude<ShowcaseView, "grid">;
  tab: BrowseTab;
  profileId: string;
  sourceId: number;
  filters: BrowseFilters;
  emptyState: ReactNode;
  onActivate: (item: BrowseItem) => void;
  onView: (view: ShowcaseView) => void;
}) {
  const query = useBrowseGrid(tab, profileId, sourceId, filters, 0);
  const all = query.data?.items;
  const limit = SHOWCASE_LIMIT[view];
  const items = useMemo(() => (all ?? []).slice(0, limit), [all, limit]);
  const listKey = items.map((i) => i.key).join("|");
  const [active, setActive] = useState(0);
  useEffect(() => setActive(0), [listKey]);
  const index = Math.min(active, Math.max(items.length - 1, 0));

  if (query.isPending) {
    return (
      <div className="universe-state" role="status">
        <span className="universe-sphere-spinner" aria-hidden />
        <p className="universe-empty-body">
          Gathering your saved {tab === "live" ? "channels" : "titles"}…
        </p>
      </div>
    );
  }
  if (query.isError) {
    return (
      <div className="universe-state" role="alert">
        <p className="universe-empty-title">Couldn't load this list</p>
        <p className="universe-empty-body">Nova couldn't read your saved items just now.</p>
        <button
          type="button"
          className="orbit-button is-primary"
          onClick={() => void query.refetch()}
        >
          Try again
        </button>
      </div>
    );
  }
  if (items.length === 0) return <>{emptyState}</>;

  const more = (all?.length ?? 0) > items.length || query.data?.nextOffset != null;
  const note = more ? (
    <p className="universe-note">
      Showing the first {items.length}.{" "}
      <button type="button" className="universe-link" onClick={() => onView("grid")}>
        See them all in Grid
      </button>
    </p>
  ) : null;

  let body: ReactNode;
  if (view === "sphere") {
    body = (
      <PlanetSphere
        kind={tab === "live" ? "channel" : "title"}
        items={items}
        active={index}
        onActive={setActive}
        onPrimary={onActivate}
        onFallback={() => onView(tab === "live" ? "shelf" : "hero")}
        fallbackLabel={tab === "live" ? "the shelf" : "the hero view"}
        profileId={profileId}
      />
    );
  } else if (tab === "live") {
    const Channels = view === "ring" ? ChannelRing : ChannelShelf;
    body = <Channels items={items} active={index} onActive={setActive} onWatch={onActivate} />;
  } else {
    const Titles = view === "gallery" ? TitleGallery : TitleHeroShelf;
    body = (
      <Titles
        items={items}
        active={index}
        onActive={setActive}
        onOpen={onActivate}
        profileId={profileId}
      />
    );
  }
  return (
    <div className="flex flex-col gap-4">
      {body}
      {note}
    </div>
  );
}
