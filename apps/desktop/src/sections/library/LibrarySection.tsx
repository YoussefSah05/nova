//! My Universe: Continue watching and Saved (watchlist, favourites,
//! history). It opens on Orbit, a spatial journey through the saved films and
//! series; the List view (the Orbit / List switch in the header) is the flat,
//! efficient way through large lists. The choice is remembered.

import { useCallback, useDeferredValue, useMemo, useState } from "react";
import { BookmarkIcon, HeartIcon, HistoryIcon, Search } from "@/components/icons";

import { useSession } from "@/app/session";
import { useActivate } from "@/app/useActivate";
import { useLibraryActions } from "@/app/libraryActions";
import { useScreenScroll } from "@/app/screenContext";
import { useNavActions } from "@/app/navigation/useNav";
import { SimpleSelect } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { BrowseBoundary } from "@/features/browse/BrowseBoundary";
import { BrowseGrid } from "@/features/browse/BrowseGrid";
import { useOrbitCatalog, type BrowseFilters, type BrowseTab } from "@/features/browse/queries";
import { memoryScope } from "@/features/orbit/browseMemory";
import { EntryDetail } from "@/features/orbit/details";
import { titleEntry } from "@/features/orbit/entries";
import { OrbitStage } from "@/features/orbit/OrbitStage";
import { useEpisodesOverlay, useOpenEntry, useViewPreference } from "@/features/orbit/hooks";
import { OrbitState, ViewToggle } from "@/features/orbit/section";
import { NoPlaylist } from "@/sections/shared/NoPlaylist";
import "@/features/orbit/orbit.css";
import "./universe.css";
import { ContinueStrip } from "./ContinueStrip";
import { LibraryHistory } from "./LibraryHistory";
import { useShowcaseView } from "./showcase/model";
import { ShowcaseSwitch } from "./showcase/parts";
import { Showcase } from "./showcase/Showcase";
import "./showcase/showcase.css";

const SAVED: BrowseFilters = { watchlistOnly: true, sort: "title" };
const SELECT =
  "orbit-field h-9 min-w-[132px] max-w-[220px] border-white/15 text-[13px] [&>span]:truncate";

export function LibrarySection() {
  const { profile, activeSourceId, sources, sourcesLoaded } = useSession();
  // "universe", not the old "library" key: Orbit became the default, and a
  // List choice saved under the old default should not keep it from showing.
  const [view, setView] = useViewPreference("universe", "orbit");
  if (sourcesLoaded && sources.length === 0) return <NoPlaylist />;
  if (activeSourceId === null) return null;
  if (view === "orbit") {
    return (
      <SavedOrbit
        key={`${profile.id}:${activeSourceId}`}
        profileId={profile.id}
        sourceId={activeSourceId}
        onView={setView}
      />
    );
  }
  return (
    <div className="flex flex-col gap-10 px-[var(--page-gutter)] pb-16 pt-[calc(var(--nova-header)+var(--safe-top,0px)+28px)]">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="m-0 text-[clamp(36px,4vw,56px)] font-light uppercase leading-none tracking-[0.08em] text-[var(--nova-text)]">
            My Universe
          </h1>
          <p className="mt-3 max-w-xl text-[15px] leading-relaxed text-[var(--nova-muted)]">
            What you're in the middle of, the titles you saved, and the channels you love.
          </p>
        </div>
        <ViewToggle view="list" onView={setView} />
      </header>
      <BrowseBoundary resetKey={`continue-${activeSourceId}`}>
        <ContinueStrip
          key={`${profile.id}:${activeSourceId}`}
          profileId={profile.id}
          sourceId={activeSourceId}
        />
      </BrowseBoundary>
      <section aria-labelledby="universe-saved" className="flex flex-col gap-5">
        <h2 id="universe-saved" className="orbit-heading">
          Saved
        </h2>
        <LibraryViews
          key={`${profile.id}:${activeSourceId}`}
          profileId={profile.id}
          sourceId={activeSourceId}
        />
      </section>
    </div>
  );
}

/// Saved films and series as one spatial journey.
function SavedOrbit({
  profileId,
  sourceId,
  onView,
}: {
  profileId: string;
  sourceId: number;
  onView: (view: "orbit" | "list") => void;
}) {
  const openEntry = useOpenEntry();
  const { overlay, openEpisodes } = useEpisodesOverlay();
  const films = useOrbitCatalog("movies", profileId, sourceId, SAVED);
  const shows = useOrbitCatalog("series", profileId, sourceId, SAVED);
  const entries = useMemo(() => {
    const a = films.data?.pages.flat() ?? [];
    const b = shows.data?.pages.flat() ?? [];
    const out = [];
    for (let index = 0; index < Math.max(a.length, b.length); index++) {
      if (a[index]) out.push(titleEntry(a[index]));
      if (b[index]) out.push(titleEntry(b[index]));
    }
    return out;
  }, [films.data, shows.data]);
  const onNearEnd = useCallback(() => {
    if (films.hasNextPage && !films.isFetchingNextPage) void films.fetchNextPage();
    if (shows.hasNextPage && !shows.isFetchingNextPage) void shows.fetchNextPage();
  }, [films, shows]);
  const toolbar = (
    <>
      <h1 className="orbit-heading">My Universe</h1>
      <span className="orbit-spacer" />
      <ViewToggle view="orbit" onView={onView} />
    </>
  );
  if (entries.length === 0) {
    if (films.isPending || shows.isPending) {
      return (
        <OrbitState label="My Universe" toolbar={toolbar} title="Gathering your universe…" busy />
      );
    }
    if (films.isError && shows.isError) {
      return (
        <OrbitState
          label="My Universe"
          toolbar={toolbar}
          title="Couldn't load your saved titles"
          alert
          action={
            <button
              type="button"
              className="orbit-button is-primary"
              onClick={() => {
                void films.refetch();
                void shows.refetch();
              }}
            >
              Try again
            </button>
          }
        />
      );
    }
    return (
      <OrbitState
        label="My Universe"
        toolbar={toolbar}
        title="Nothing saved yet"
        body="Add films and series to My List and travel through them here."
        action={
          <button type="button" className="orbit-button" onClick={() => onView("list")}>
            Back to My Universe
          </button>
        }
      />
    );
  }
  return (
    <OrbitStage
      label="My Universe"
      entries={entries}
      scope={memoryScope("universe", profileId, sourceId)}
      toolbar={toolbar}
      onOpen={openEntry}
      onNearEnd={onNearEnd}
      onListView={() => onView("list")}
      overlay={overlay}
      renderDetail={(entry, context) => (
        <EntryDetail entry={entry} context={context} onEpisodes={openEpisodes} />
      )}
    />
  );
}

function LibraryViews({ profileId, sourceId }: { profileId: string; sourceId: number }) {
  return (
    <Tabs defaultValue="watchlist" className="flex flex-col gap-8">
      <TabsList aria-label="My Universe views" className="universe-tabs">
        <TabsTrigger value="watchlist" className="universe-tab">
          <BookmarkIcon size={16} strokeWidth={1.5} aria-hidden />
          Watchlist
        </TabsTrigger>
        <TabsTrigger value="favourites" className="universe-tab">
          <HeartIcon size={16} strokeWidth={1.5} aria-hidden />
          Favourites
        </TabsTrigger>
        <TabsTrigger value="history" className="universe-tab">
          <HistoryIcon size={16} strokeWidth={1.5} aria-hidden />
          History
        </TabsTrigger>
      </TabsList>
      {(["watchlist", "favourites"] as const).map((view) => (
        <TabsContent key={view} value={view}>
          <BrowseBoundary>
            <SavedView view={view} profileId={profileId} sourceId={sourceId} />
          </BrowseBoundary>
        </TabsContent>
      ))}
      <TabsContent value="history">
        <BrowseBoundary>
          <LibraryHistory profileId={profileId} sourceId={sourceId} />
        </BrowseBoundary>
      </TabsContent>
    </Tabs>
  );
}

function SavedView({
  view,
  profileId,
  sourceId,
}: {
  view: "watchlist" | "favourites";
  profileId: string;
  sourceId: number;
}) {
  const [tab, setTab] = useState<BrowseTab>("movies");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<"title" | "recentlyAdded">("title");
  const [showcase, setShowcase] = useShowcaseView(tab);
  const query = useDeferredValue(search.trim());
  const scrollRef = useScreenScroll();
  const activate = useActivate();
  const { switchTo } = useNavActions();
  const { toggleFavorite, toggleWatchlist } = useLibraryActions();
  const filters = useMemo<BrowseFilters>(
    () => ({
      query: query || null,
      sort,
      watchlistOnly: view === "watchlist",
      favoritesOnly: view === "favourites",
    }),
    [query, sort, view]
  );
  const emptyState = (
    <div className="universe-empty">
      <span className="universe-empty-mark" aria-hidden>
        {view === "watchlist" ? (
          <BookmarkIcon size={22} strokeWidth={1.4} />
        ) : (
          <HeartIcon size={22} strokeWidth={1.4} />
        )}
      </span>
      <p className="universe-empty-title">
        {query
          ? "No saved titles match"
          : view === "watchlist"
            ? "Something to look forward to"
            : "Keep your favourites close"}
      </p>
      <p className="universe-empty-body">
        {query
          ? "Try another title or clear your search."
          : view === "watchlist"
            ? "Add titles with the plus button. They’ll be waiting here in this playlist."
            : "Use the heart on any title to save it here in this playlist."}
      </p>
      <button
        type="button"
        className="orbit-button mt-2"
        onClick={() => (query ? setSearch("") : switchTo(tab))}
      >
        {query
          ? "Clear search"
          : `Browse ${tab === "movies" ? "films" : tab === "series" ? "shows" : "channels"}`}
      </button>
    </div>
  );
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-3">
        <SimpleSelect
          value={tab}
          onChange={setTab}
          ariaLabel="Saved media type"
          className={SELECT}
          options={[
            { value: "movies", label: "Films" },
            { value: "series", label: "Shows" },
            { value: "live", label: "Channels" },
          ]}
        />
        <label className="orbit-field">
          <Search size={15} strokeWidth={1.6} aria-hidden />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search saved titles"
            placeholder="Search saved titles"
            className="!w-56"
          />
        </label>
        {tab === "live" ? (
          <p className="m-0 text-[13px] text-[var(--nova-muted)]">Grouped by channel family</p>
        ) : (
          <SimpleSelect
            value={sort}
            onChange={setSort}
            ariaLabel="Saved title order"
            className={SELECT}
            options={[
              { value: "title", label: "A–Z" },
              { value: "recentlyAdded", label: "Recently added to playlist" },
            ]}
          />
        )}
        <span className="universe-switch-gap" aria-hidden />
        <ShowcaseSwitch tab={tab} view={showcase} onView={setShowcase} />
      </div>
      {showcase === "grid" ? (
        <BrowseGrid
          tab={tab}
          profileId={profileId}
          sourceId={sourceId}
          filters={filters}
          scrollRef={scrollRef}
          layout={tab === "series" ? "landscape" : "poster"}
          onActivate={activate}
          onToggleFavorite={toggleFavorite}
          onToggleWatchlist={toggleWatchlist}
          emptyState={emptyState}
        />
      ) : (
        <Showcase
          view={showcase}
          tab={tab}
          profileId={profileId}
          sourceId={sourceId}
          filters={filters}
          emptyState={emptyState}
          onActivate={activate}
          onView={setShowcase}
        />
      )}
    </div>
  );
}
