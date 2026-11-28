//! Discover — the editorial entrance to the NOVA universe: one Orbit mixing
//! what the viewer is in the middle of (Resume), favourite channels on air
//! now (Watch live), and what's new in films and series (Play). Content kind
//! decides the surface (portrait poster or 16:9 broadcast) and the primary
//! action. Category chips narrow the journey; deep catalogs live in their own
//! sections and in search.

import { useCallback, useMemo, useState } from "react";
import { useQueries } from "@tanstack/react-query";

import type { CanonicalMediaDetail, Channel } from "@/types";
import { useNavActions } from "@/app/navigation/useNav";
import { useSession } from "@/app/session";
import { canonicalMovieQuery } from "@/features/browse/detail/data";
import { useMinute } from "@/features/browse/guide";
import {
  FAVORITES_RAIL,
  RECENTLY_ADDED_RAIL,
  movieToItem,
  seriesToItem,
  useContinueWatching,
  useRail,
  useSeriesCards,
} from "@/features/browse/queries";
import { useGuidePrograms } from "@/features/live/data";
import { guideWindow } from "@/features/live/timeline";
import { memoryScope } from "@/features/orbit/browseMemory";
import { EntryDetail } from "@/features/orbit/details";
import { channelEntry, onAir, titleEntry, type OrbitEntry } from "@/features/orbit/entries";
import { OrbitStage } from "@/features/orbit/OrbitStage";
import { useEpisodesOverlay, useOpenEntry } from "@/features/orbit/hooks";
import { OrbitState, ViewToggle } from "@/features/orbit/section";
import { NoPlaylist } from "@/sections/shared/NoPlaylist";

type Filter = "all" | "continue" | "movies" | "series" | "live";
const FILTERS: { value: Filter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "continue", label: "Continue" },
  { value: "movies", label: "Movies" },
  { value: "series", label: "Series" },
  { value: "live", label: "Live" },
];
/// Titles in progress placed first.
const MAX_RESUME = 8;
/// Favourite channels placed on the path.
const MAX_LIVE = 6;

export function HomeSection() {
  const { sources, sourcesLoaded, activeSourceId, profile } = useSession();
  if (sourcesLoaded && sources.length === 0) return <NoPlaylist />;
  if (activeSourceId === null) return null;
  return (
    <Discover
      key={`${profile.id}:${activeSourceId}`}
      profileId={profile.id}
      sourceId={activeSourceId}
    />
  );
}

function Discover({ profileId, sourceId }: { profileId: string; sourceId: number }) {
  const { switchTo } = useNavActions();
  const openEntry = useOpenEntry();
  const { overlay, openEpisodes } = useEpisodesOverlay();
  const [filter, setFilter] = useState<Filter>("all");
  const minute = useMinute();
  const nowSec = minute * 60;
  const halfHour = Math.floor(nowSec / 1800);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const window = useMemo(() => guideWindow(nowSec), [halfHour]);

  const movies = useRail("movies", profileId, sourceId, RECENTLY_ADDED_RAIL, true);
  const series = useRail("series", profileId, sourceId, RECENTLY_ADDED_RAIL, true);
  const favourites = useRail("live", profileId, sourceId, FAVORITES_RAIL, true);
  const watchMovies = useContinueWatching(profileId, sourceId, "movies");
  const watchSeries = useContinueWatching(profileId, sourceId, "series");

  // Titles in progress resolve to their full catalog cards so every action
  // (My List, Details, Episodes) works on them.
  const movieProgress = useMemo(
    () =>
      (watchMovies.data ?? []).filter((m) => m.entityId && m.positionSec > 0).slice(0, MAX_RESUME),
    [watchMovies.data]
  );
  const movieCards = useQueries({
    queries: movieProgress.map((m) => ({
      ...canonicalMovieQuery(profileId, m.entityId),
      staleTime: 60_000,
    })),
  });
  const showProgress = useMemo(
    () =>
      (watchSeries.data ?? [])
        .filter((s) => s.mediaKind === "episode" && s.seriesTitle)
        .slice(0, MAX_RESUME),
    [watchSeries.data]
  );
  const showCards = useSeriesCards(
    profileId,
    sourceId,
    showProgress.map((s) => s.seriesTitle!)
  ).data;

  const channels = useMemo(
    () =>
      (favourites.data ?? [])
        .map((item) => item.channel)
        .filter((c): c is Channel => !!c)
        .slice(0, MAX_LIVE),
    [favourites.data]
  );
  const { programs } = useGuidePrograms(profileId, channels, 0, channels.length - 1, window);

  const movieCardData = movieCards.map((q) => q.data as CanonicalMediaDetail | undefined);
  const movieCardKey = movieCardData.map((d) => d?.entityId ?? "").join("|");
  const programKey = channels
    .map((c) => (programs.get(c.id) ? `${c.id}:${programs.get(c.id)!.length}` : c.id))
    .join("|");

  const groups = useMemo(() => {
    const resume: OrbitEntry[] = [];
    movieProgress.forEach((progress, index) => {
      const card = movieCardData[index];
      if (card) resume.push(titleEntry(movieToItem(card), progress));
    });
    const byTitle = new Map((showCards ?? []).map((card) => [card.seriesTitle, card] as const));
    for (const progress of showProgress) {
      const card = byTitle.get(progress.seriesTitle!);
      if (card) resume.push(titleEntry(seriesToItem(card), progress));
    }
    resume.sort((a, b) => (b.resume?.watchedAt ?? 0) - (a.resume?.watchedAt ?? 0));
    const resumeKeys = new Set(resume.map((entry) => entry.key));
    const live = channels.map((channel) => channelEntry(channel, programs.get(channel.id), nowSec));
    // On-air channels first.
    live.sort((a, b) => Number(onAir(b, nowSec) !== null) - Number(onAir(a, nowSec) !== null));
    const film = (movies.data ?? [])
      .filter((item) => !resumeKeys.has(item.key))
      .map((item) => titleEntry(item));
    const show = (series.data ?? [])
      .filter((item) => !resumeKeys.has(item.key))
      .map((item) => titleEntry(item));
    return { resume, live, film, show };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    movieProgress,
    movieCardKey,
    showProgress,
    showCards,
    channels,
    programKey,
    nowSec,
    movies.data,
    series.data,
  ]);

  const entries = useMemo(() => {
    switch (filter) {
      case "continue":
        return groups.resume;
      case "movies":
        return groups.film;
      case "series":
        return groups.show;
      case "live":
        return groups.live;
      case "all": {
        // Editorial path: in progress first, then new films and series with a
        // live channel every few steps.
        const out = [...groups.resume];
        const lanes = [groups.film, groups.show];
        let live = 0;
        const longest = Math.max(groups.film.length, groups.show.length);
        for (let index = 0; index < longest; index++) {
          for (const lane of lanes) if (lane[index]) out.push(lane[index]);
          if (index % 2 === 1 && groups.live[live]) out.push(groups.live[live++]);
        }
        while (groups.live[live]) out.push(groups.live[live++]);
        return out;
      }
    }
  }, [filter, groups]);

  const loading =
    movies.isPending ||
    series.isPending ||
    favourites.isPending ||
    watchMovies.isPending ||
    watchSeries.isPending;
  const failed = movies.isError && series.isError;
  const onListView = useCallback(
    () =>
      switchTo(
        filter === "live"
          ? "live"
          : filter === "series"
            ? "series"
            : filter === "continue"
              ? "library"
              : "movies"
      ),
    [filter, switchTo]
  );

  const toolbar = (
    <>
      <h1 className="orbit-heading">Discover</h1>
      <div className="orbit-chips" role="group" aria-label="Show">
        {FILTERS.map((option) => (
          <button
            key={option.value}
            type="button"
            className="orbit-chip"
            aria-pressed={filter === option.value}
            onClick={() => setFilter(option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>
      <span className="orbit-spacer" />
      <ViewToggle view="orbit" onView={(view) => view === "list" && onListView()} />
    </>
  );

  if (entries.length === 0) {
    if (loading)
      return <OrbitState label="Discover" toolbar={toolbar} title="Opening your universe…" busy />;
    if (failed) {
      return (
        <OrbitState
          label="Discover"
          toolbar={toolbar}
          title="Couldn't open your universe"
          body="The catalog didn't answer. Your playlist is unchanged."
          alert
          action={
            <button
              type="button"
              className="orbit-button is-primary"
              onClick={() => {
                void movies.refetch();
                void series.refetch();
              }}
            >
              Try again
            </button>
          }
        />
      );
    }
    const empty: Record<Filter, [string, string]> = {
      all: [
        "Nothing to discover yet",
        "Films, series and channels appear here once the playlist lists them.",
      ],
      continue: ["Nothing in progress", "Start a film or an episode and it waits for you here."],
      movies: ["No new films", "Films appear here once the playlist lists some."],
      series: ["No new series", "Series appear here once the playlist lists some."],
      live: [
        "No favourite channels",
        "Mark channels as favourites in Live to see what's on them here.",
      ],
    };
    return (
      <OrbitState
        label="Discover"
        toolbar={toolbar}
        title={empty[filter][0]}
        body={empty[filter][1]}
        action={
          filter === "live" ? (
            <button type="button" className="orbit-button" onClick={() => switchTo("live")}>
              Go to Live
            </button>
          ) : filter !== "all" ? (
            <button type="button" className="orbit-button" onClick={() => setFilter("all")}>
              Show everything
            </button>
          ) : null
        }
      />
    );
  }

  return (
    <OrbitStage
      key={filter}
      label="Discover"
      entries={entries}
      scope={memoryScope("discover", profileId, sourceId, filter)}
      toolbar={toolbar}
      onOpen={openEntry}
      onListView={onListView}
      overlay={overlay}
      renderDetail={(entry, context) => (
        <EntryDetail
          entry={entry}
          context={context}
          onEpisodes={openEpisodes}
          onGuide={() => switchTo("live")}
          eyebrowPrefix={entry.resume ? "Continue watching" : undefined}
        />
      )}
    />
  );
}
