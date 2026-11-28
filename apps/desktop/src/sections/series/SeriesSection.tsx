//! Series — story worlds. The same camera journey as Movies over the real
//! series catalog; each show resumes where the viewer stopped (or starts),
//! and Episodes opens a season selector and episode list over the stage
//! without leaving it. The list view keeps the flat grid plus the shows in
//! progress and this week's schedule.

import { useCallback, useDeferredValue, useEffect, useMemo, useState } from "react";

import type { ContentSort, SeriesStatus } from "@/types";
import { useLibraryActions } from "@/app/libraryActions";
import { useScreenScroll } from "@/app/screenContext";
import { useSession } from "@/app/session";
import { useActivate } from "@/app/useActivate";
import { BrowseBoundary } from "@/features/browse/BrowseBoundary";
import { BrowseGrid } from "@/features/browse/BrowseGrid";
import {
  FAVORITES_RAIL,
  WATCHLIST_RAIL,
  useBrowseCount,
  useOrbitCatalog,
  useRail,
  useSeriesGenres,
  type BrowseFilters,
} from "@/features/browse/queries";
import { memoryScope } from "@/features/orbit/browseMemory";
import { EntryDetail } from "@/features/orbit/details";
import { titleEntry } from "@/features/orbit/entries";
import { OrbitStage } from "@/features/orbit/OrbitStage";
import { useEpisodesOverlay, useOpenEntry, useViewPreference } from "@/features/orbit/hooks";
import { CatalogToolbar, FlatLayout, OrbitState } from "@/features/orbit/section";
import { NoPlaylist } from "@/sections/shared/NoPlaylist";
import { ContinueShows } from "./ContinueShows";
import { ThisWeek } from "./ThisWeek";
import { useShowsInProgress, useWarmShowFacts, useWeekSchedule } from "./useShows";

const ANY = "any";
const SORTS: { value: ContentSort; label: string }[] = [
  { value: "recentlyAdded", label: "Recently updated" },
  { value: "title", label: "A–Z" },
  { value: "year", label: "Newest first" },
  { value: "rating", label: "Best rated" },
];
const STATUS_OPTIONS = [
  { value: ANY, label: "Any status" },
  { value: "airing", label: "Still airing" },
  { value: "ended", label: "Ended" },
];
const GENRE_CHIPS = 7;

export function SeriesSection() {
  const { profile, activeSourceId, sources, sourcesLoaded } = useSession();
  const scrollRef = useScreenScroll();
  const activate = useActivate();
  const openEntry = useOpenEntry();
  const { toggleFavorite, toggleWatchlist } = useLibraryActions();
  const [view, setView] = useViewPreference("series");
  const [search, setSearch] = useState("");
  const [genre, setGenre] = useState<string>(ANY);
  const [status, setStatus] = useState<string>(ANY);
  const [sort, setSort] = useState<ContentSort>("recentlyAdded");
  useEffect(() => {
    setSearch("");
    setGenre(ANY);
    setStatus(ANY);
  }, [activeSourceId]);
  const query = useDeferredValue(search.trim());
  const genres = useSeriesGenres(profile.id, activeSourceId).data;
  const { data: total } = useBrowseCount("series", profile.id, activeSourceId);
  const progress = useShowsInProgress();
  const { shows: airing, week } = useWeekSchedule();
  const watchlist = useRail("series", profile.id, activeSourceId, WATCHLIST_RAIL, true).data;
  const favourites = useRail("series", profile.id, activeSourceId, FAVORITES_RAIL, true).data;
  const followed = useMemo(
    () => [
      ...progress.cards.values(),
      ...[...(watchlist ?? []), ...(favourites ?? [])].flatMap((item) =>
        item.series ? [item.series] : []
      ),
    ],
    [progress.cards, watchlist, favourites]
  );
  useWarmShowFacts(followed);
  const filters = useMemo<BrowseFilters>(
    () => ({
      query: query || null,
      genre: genre === ANY ? null : genre,
      status: status === ANY ? null : (status as SeriesStatus),
      sort,
    }),
    [query, genre, status, sort]
  );
  const filtered = Boolean(filters.query || filters.genre || filters.status);
  const clear = useCallback(() => {
    setSearch("");
    setGenre(ANY);
    setStatus(ANY);
  }, []);

  if (sourcesLoaded && sources.length === 0) return <NoPlaylist />;
  if (activeSourceId === null) return null;

  const toolbar = (
    <CatalogToolbar
      heading="Series"
      count={
        total === undefined
          ? null
          : `${total.toLocaleString()} ${total === 1 ? "show" : "shows"}${airing.length ? ` · ${airing.length} new this week` : ""}`
      }
      chips={[
        { value: ANY, label: "All" },
        ...(genres ?? []).slice(0, GENRE_CHIPS).map((g) => ({ value: g.name, label: g.name })),
      ]}
      chip={genre}
      onChip={setGenre}
      selects={[
        { value: status, ariaLabel: "Status", onChange: setStatus, options: STATUS_OPTIONS },
        {
          value: sort,
          ariaLabel: "Sort series",
          onChange: (value: string) => setSort(value as ContentSort),
          options: SORTS,
        },
      ]}
      search={search}
      onSearch={setSearch}
      searchLabel="Search series"
      view={view}
      onView={setView}
    />
  );

  if (view === "list") {
    return (
      <FlatLayout toolbar={toolbar}>
        {!filtered && progress.items.length > 0 && (
          <ContinueShows items={progress.items} cards={progress.cards} />
        )}
        {!filtered && <ThisWeek week={week} />}
        <BrowseBoundary resetKey={`series-list-${activeSourceId}`}>
          <section aria-label="Series catalog">
            <BrowseGrid
              tab="series"
              layout="landscape"
              profileId={profile.id}
              sourceId={activeSourceId}
              filters={filters}
              scrollRef={scrollRef}
              onActivate={activate}
              onToggleFavorite={toggleFavorite}
              onToggleWatchlist={toggleWatchlist}
            />
          </section>
          {filters.status && (
            <p className="text-xs text-[var(--nova-muted)]">
              Status is known for shows Nova has details for. Opening or following a show adds its
              details.
            </p>
          )}
        </BrowseBoundary>
      </FlatLayout>
    );
  }

  return (
    <BrowseBoundary resetKey={`series-orbit-${activeSourceId}`}>
      <SeriesOrbit
        key={JSON.stringify(filters)}
        profileId={profile.id}
        sourceId={activeSourceId}
        filters={filters}
        filtered={filtered}
        total={filtered ? undefined : total}
        toolbar={toolbar}
        onClear={clear}
        onOpen={openEntry}
        onListView={() => setView("list")}
      />
    </BrowseBoundary>
  );
}

function SeriesOrbit({
  profileId,
  sourceId,
  filters,
  filtered,
  total,
  toolbar,
  onClear,
  onOpen,
  onListView,
}: {
  profileId: string;
  sourceId: number;
  filters: BrowseFilters;
  filtered: boolean;
  total: number | undefined;
  toolbar: React.ReactNode;
  onClear: () => void;
  onOpen: ReturnType<typeof useOpenEntry>;
  onListView: () => void;
}) {
  const catalog = useOrbitCatalog("series", profileId, sourceId, filters);
  const { overlay, openEpisodes } = useEpisodesOverlay();
  const entries = useMemo(
    () => (catalog.data?.pages.flat() ?? []).map((item) => titleEntry(item)),
    [catalog.data]
  );
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = catalog;
  const onNearEnd = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  if (catalog.isPending) {
    return <OrbitState label="Series" toolbar={toolbar} title="Opening story worlds…" busy />;
  }
  if (catalog.isError && entries.length === 0) {
    return (
      <OrbitState
        label="Series"
        toolbar={toolbar}
        title="Couldn't load your series"
        body="The catalog didn't answer. Your playlist is unchanged."
        alert
        action={
          <button
            type="button"
            className="orbit-button is-primary"
            onClick={() => void catalog.refetch()}
          >
            Try again
          </button>
        }
      />
    );
  }
  if (entries.length === 0) {
    return (
      <OrbitState
        label="Series"
        toolbar={toolbar}
        title={filtered ? "No series match" : "No series in this playlist"}
        body={
          filtered
            ? "Try another genre or status, or clear the filters."
            : "Series appear here once the playlist lists some."
        }
        action={
          filtered ? (
            <button type="button" className="orbit-button" onClick={onClear}>
              Clear filters
            </button>
          ) : null
        }
      />
    );
  }
  return (
    <OrbitStage
      label="Series"
      entries={entries}
      total={hasNextPage ? total : entries.length}
      scope={memoryScope("series", profileId, sourceId, filters)}
      toolbar={toolbar}
      onOpen={onOpen}
      onNearEnd={onNearEnd}
      loadingMore={isFetchingNextPage}
      onListView={onListView}
      overlay={overlay}
      renderDetail={(entry, context) => (
        <EntryDetail entry={entry} context={context} onEpisodes={openEpisodes} />
      )}
    />
  );
}
