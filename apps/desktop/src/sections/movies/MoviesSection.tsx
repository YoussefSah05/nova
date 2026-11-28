//! Movies — the cinema corridor. A forward camera journey through the real
//! film catalog (NOVA Orbit), with genre, decade, collection, sort and search
//! as DOM controls. The same catalog is one toggle away as the flat,
//! virtualized grid.

import { useCallback, useDeferredValue, useEffect, useMemo, useState } from "react";

import type { ContentSort } from "@/types";
import { useLibraryActions } from "@/app/libraryActions";
import { useScreenScroll } from "@/app/screenContext";
import { useSession } from "@/app/session";
import { useActivate } from "@/app/useActivate";
import { BrowseBoundary } from "@/features/browse/BrowseBoundary";
import { BrowseGrid } from "@/features/browse/BrowseGrid";
import {
  useBrowseCount,
  useContinueWatching,
  useLibraryCollections,
  useMovieDecades,
  useMovieGenres,
  useOrbitCatalog,
  type BrowseFilters,
} from "@/features/browse/queries";
import { memoryScope } from "@/features/orbit/browseMemory";
import { EntryDetail } from "@/features/orbit/details";
import { titleEntry } from "@/features/orbit/entries";
import { OrbitStage } from "@/features/orbit/OrbitStage";
import { useOpenEntry, useViewPreference } from "@/features/orbit/hooks";
import { CatalogToolbar, FlatLayout, OrbitState } from "@/features/orbit/section";
import { NoPlaylist } from "@/sections/shared/NoPlaylist";

const ANY = "any";
const SORTS: { value: ContentSort; label: string }[] = [
  { value: "recentlyAdded", label: "Recently added" },
  { value: "title", label: "A–Z" },
  { value: "year", label: "Newest first" },
  { value: "rating", label: "Best rated" },
];
/// Genre chips shown inline; the rest stay reachable through search.
const GENRE_CHIPS = 7;

export function MoviesSection() {
  const { profile, activeSourceId, sources, sourcesLoaded } = useSession();
  const scrollRef = useScreenScroll();
  const activate = useActivate();
  const openEntry = useOpenEntry();
  const { toggleFavorite, toggleWatchlist } = useLibraryActions();
  const [view, setView] = useViewPreference("movies");
  const [search, setSearch] = useState("");
  const [genre, setGenre] = useState<string>(ANY);
  const [decade, setDecade] = useState<string>(ANY);
  const [collection, setCollection] = useState<string>(ANY);
  const [sort, setSort] = useState<ContentSort>("recentlyAdded");
  useEffect(() => {
    setSearch("");
    setGenre(ANY);
    setDecade(ANY);
    setCollection(ANY);
  }, [activeSourceId]);
  const query = useDeferredValue(search.trim());
  const genres = useMovieGenres(profile.id, activeSourceId).data;
  const decades = useMovieDecades(profile.id, activeSourceId).data;
  const collections = useLibraryCollections(profile.id, activeSourceId).data;
  const { data: total } = useBrowseCount("movies", profile.id, activeSourceId);
  const decadeFrom = decade === ANY ? null : Number(decade);
  const filters = useMemo<BrowseFilters>(
    () => ({
      query: query || null,
      genre: genre === ANY ? null : genre,
      yearFrom: decadeFrom,
      yearTo: decadeFrom === null ? null : decadeFrom + 9,
      collectionId: collection === ANY ? null : Number(collection),
      sort,
    }),
    [query, genre, decadeFrom, collection, sort]
  );
  const filtered = Boolean(
    filters.query || filters.genre || filters.yearFrom || filters.collectionId
  );
  const clear = useCallback(() => {
    setSearch("");
    setGenre(ANY);
    setDecade(ANY);
    setCollection(ANY);
  }, []);

  if (sourcesLoaded && sources.length === 0) return <NoPlaylist />;
  if (activeSourceId === null) return null;

  const toolbar = (
    <CatalogToolbar
      heading="Movies"
      count={
        total === undefined ? null : `${total.toLocaleString()} ${total === 1 ? "film" : "films"}`
      }
      chips={[
        { value: ANY, label: "All" },
        ...(genres ?? []).slice(0, GENRE_CHIPS).map((g) => ({ value: g.name, label: g.name })),
      ]}
      chip={genre}
      onChip={setGenre}
      selects={[
        ...(decades && decades.length > 0
          ? [
              {
                value: decade,
                ariaLabel: "Decade",
                onChange: setDecade,
                options: [
                  { value: ANY, label: "Any decade" },
                  ...decades.map((d) => ({ value: String(d.decade), label: `${d.decade}s` })),
                ],
              },
            ]
          : []),
        ...(collections && collections.length > 0
          ? [
              {
                value: collection,
                ariaLabel: "Collection",
                onChange: setCollection,
                options: [
                  { value: ANY, label: "Any collection" },
                  ...collections.map((c) => ({ value: String(c.id), label: c.name })),
                ],
              },
            ]
          : []),
        {
          value: sort,
          ariaLabel: "Sort films",
          onChange: (value: string) => setSort(value as ContentSort),
          options: SORTS,
        },
      ]}
      search={search}
      onSearch={setSearch}
      searchLabel="Search movies"
      view={view}
      onView={setView}
    />
  );

  if (view === "list") {
    return (
      <FlatLayout toolbar={toolbar}>
        <BrowseBoundary resetKey={`movies-list-${activeSourceId}`}>
          <section aria-label="Movie catalog">
            <BrowseGrid
              tab="movies"
              profileId={profile.id}
              sourceId={activeSourceId}
              filters={filters}
              scrollRef={scrollRef}
              onActivate={activate}
              onToggleFavorite={toggleFavorite}
              onToggleWatchlist={toggleWatchlist}
            />
          </section>
        </BrowseBoundary>
      </FlatLayout>
    );
  }

  return (
    <BrowseBoundary resetKey={`movies-orbit-${activeSourceId}`}>
      <MovieOrbit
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

function MovieOrbit({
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
  const catalog = useOrbitCatalog("movies", profileId, sourceId, filters);
  const progress = useContinueWatching(profileId, sourceId, "movies").data;
  const entries = useMemo(() => {
    const resume = new Map((progress ?? []).map((p) => [p.entityId, p] as const));
    return (catalog.data?.pages.flat() ?? []).map((item) =>
      titleEntry(item, item.entityId ? resume.get(item.entityId) : undefined)
    );
  }, [catalog.data, progress]);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = catalog;
  const onNearEnd = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  if (catalog.isPending) {
    return <OrbitState label="Movies" toolbar={toolbar} title="Opening the corridor…" busy />;
  }
  if (catalog.isError && entries.length === 0) {
    return (
      <OrbitState
        label="Movies"
        toolbar={toolbar}
        title="Couldn't load your films"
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
        label="Movies"
        toolbar={toolbar}
        title={filtered ? "No films match" : "No films in this playlist"}
        body={
          filtered
            ? "Try another genre or decade, or clear the filters."
            : "Films appear here once the playlist lists some."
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
      label="Movies"
      entries={entries}
      total={hasNextPage ? total : entries.length}
      scope={memoryScope("movies", profileId, sourceId, filters)}
      toolbar={toolbar}
      onOpen={onOpen}
      onNearEnd={onNearEnd}
      loadingMore={isFetchingNextPage}
      onListView={onListView}
      renderDetail={(entry, context) => (
        <EntryDetail
          entry={entry}
          context={context}
          eyebrowPrefix={entry.resume ? "Continue watching" : undefined}
        />
      )}
    />
  );
}
