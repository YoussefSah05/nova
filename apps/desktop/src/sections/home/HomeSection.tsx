//! Home, "Tonight": an editorial front page of mixed modules rather than a
//! stack of identical rails — what to resume, what is on air, what to watch
//! next, what is new, what is trending, and more like what you just watched.
//! Every module reads the browse caches, which the session warms at start.

import { useMemo } from "react";
import { RECENTLY_ADDED_RAIL, useContinueWatching, useRail } from "@/features/browse/queries";
import { useSession } from "@/app/session";
import { NoPlaylist } from "@/sections/shared/NoPlaylist";
import { BecauseYouWatched, TrendingRanked } from "./Discovery";
import { homeFeed } from "./homeFeed";
import { OnAirNow } from "./OnAirNow";
import { HomeShowcase } from "./HomeShowcase";
import { showcaseSlides } from "./showcase";
import { UpNextAndNew } from "./UpNextAndNew";
import { ContinueRow } from "./ContinueRow";
import { Button } from "@/components/ui/button";

export function HomeSection() {
  const { sources, sourcesLoaded, activeSourceId } = useSession();
  if (sourcesLoaded && sources.length === 0) return <NoPlaylist />;
  if (activeSourceId === null) return null;
  return <HomeFeedView sourceId={activeSourceId} />;
}

function HomeFeedView({ sourceId }: { sourceId: number }) {
  const { profile } = useSession();
  const movieQuery = useContinueWatching(profile.id, sourceId, "movies");
  const seriesQuery = useContinueWatching(profile.id, sourceId, "series");
  const liveQuery = useContinueWatching(profile.id, sourceId, "live");
  const movies = movieQuery.data;
  const series = seriesQuery.data;
  const live = liveQuery.data;
  const feed = homeFeed(movies, series, live);
  const recentQuery = useRail("movies", profile.id, sourceId, RECENTLY_ADDED_RAIL, true);
  const recentSeriesQuery = useRail("series", profile.id, sourceId, RECENTLY_ADDED_RAIL, true);
  const recent = recentQuery.data;
  const recentSeries = recentSeriesQuery.data;
  const queries = [movieQuery, seriesQuery, liveQuery, recentQuery, recentSeriesQuery];
  const loading = queries.every((query) => query.isPending);
  const failed = queries.filter((query) => query.isError);
  const slides = useMemo(
    () => showcaseSlides(feed.hero, recent ?? [], recentSeries ?? []),
    [feed.hero, recent, recentSeries]
  );

  return (
    <div className="flex flex-col gap-16 pb-24">
      {loading ? (
        <div
          role="status"
          aria-label="Loading your programme"
          className="nova-shimmer mx-[var(--page-gutter)] mt-28 h-[440px] rounded-xl bg-card"
        />
      ) : (
        <HomeShowcase key={`${profile.id}:${sourceId}`} slides={slides} />
      )}
      <ContinueRow items={feed.alsoInProgress} />
      {failed.length > 0 && (
        <div
          role="alert"
          className="mx-[var(--page-gutter)] flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border bg-card p-5 text-sm text-text-secondary"
        >
          <p>Some of your programme couldn’t be loaded.</p>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => failed.forEach((query) => void query.refetch())}
          >
            Try again
          </Button>
        </div>
      )}
      <OnAirNow recent={feed.recentChannels} />
      <UpNextAndNew upNext={feed.upNext} />
      <TrendingRanked />
      <BecauseYouWatched seed={feed.seedMovie} />
    </div>
  );
}
