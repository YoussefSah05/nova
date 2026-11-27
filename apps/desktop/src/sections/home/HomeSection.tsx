//! Focal Atlas: one title at the centre, with three real paths through the library.

import { useSession } from "@/app/session";
import {
  FAVORITES_RAIL,
  RECENTLY_ADDED_RAIL,
  useContinueWatching,
  useRail,
} from "@/features/browse/queries";
import { NoPlaylist } from "@/sections/shared/NoPlaylist";
import { FocalAtlas } from "./FocalAtlas";

export function HomeSection() {
  const { sources, sourcesLoaded, activeSourceId, profile } = useSession();
  if (sourcesLoaded && sources.length === 0) return <NoPlaylist />;
  if (activeSourceId === null) return null;
  return (
    <HomeFocusView
      key={`${profile.id}:${activeSourceId}`}
      profileId={profile.id}
      sourceId={activeSourceId}
    />
  );
}

function HomeFocusView({ profileId, sourceId }: { profileId: string; sourceId: number }) {
  const movies = useContinueWatching(profileId, sourceId, "movies");
  const series = useContinueWatching(profileId, sourceId, "series");
  const live = useContinueWatching(profileId, sourceId, "live");
  const recentMovies = useRail("movies", profileId, sourceId, RECENTLY_ADDED_RAIL, true);
  const recentSeries = useRail("series", profileId, sourceId, RECENTLY_ADDED_RAIL, true);
  const favoriteLive = useRail("live", profileId, sourceId, FAVORITES_RAIL, true);
  const queries = [movies, series, live, recentMovies, recentSeries, favoriteLive];

  return (
    <FocalAtlas
      profileId={profileId}
      sourceId={sourceId}
      watching={[...(movies.data ?? []), ...(series.data ?? [])]}
      recentChannels={live.data ?? []}
      recentTitles={[...(recentMovies.data ?? []), ...(recentSeries.data ?? [])]}
      favoriteChannels={favoriteLive.data ?? []}
      loading={queries.every((query) => query.isPending)}
      failed={queries.some((query) => query.isError)}
      retry={() =>
        queries.filter((query) => query.isError).forEach((query) => void query.refetch())
      }
    />
  );
}
