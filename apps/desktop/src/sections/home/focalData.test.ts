import { describe, expect, it } from "vitest";
import type { ContinueWatchingItem } from "@/types";
import type { BrowseItem } from "@/features/browse/queries";
import { fromCatalog, fromResume, initialFocus, uniqueCandidates } from "./focalData";

const resume = (
  id: number,
  watchedAt: number,
  extra: Partial<ContinueWatchingItem> = {}
): ContinueWatchingItem => ({
  mediaKind: "vod",
  mediaId: id,
  sourceId: 1,
  title: `Film ${id}`,
  subtitle: null,
  posterUrl: null,
  positionSec: 100,
  durationSec: 1000,
  watchedAt,
  entityId: `film-${id}`,
  seriesTitle: null,
  season: null,
  episode: null,
  numbering: null,
  episodeTitle: null,
  upNext: false,
  ...extra,
});
const title = (id: number, posterUrl: string | null = null): BrowseItem => ({
  key: `movie-${id}`,
  kind: "movie",
  id,
  title: `New ${id}`,
  subtitle: null,
  posterUrl,
  tvgId: null,
  isFavorite: false,
  isInWatchlist: false,
});

describe("Focal Atlas choices", () => {
  it("starts with the newest unfinished title, even when a finished item was watched later", () => {
    const focus = initialFocus([resume(1, 4), resume(2, 8, { positionSec: 990 })], [title(3)], []);
    expect(focus?.key).toBe("resume-vod-1");
  });
  it("chooses a recent title with artwork, then a channel when there are no titles", () => {
    expect(initialFocus([], [title(1), title(2, "poster")], [])?.key).toBe("movie-2");
    expect(
      initialFocus([], [], [fromResume(resume(3, 1, { mediaKind: "live" }), "On air")])?.key
    ).toBe("resume-live-3");
  });
  it("keeps the focused item out of the path and removes repeated catalog entries", () => {
    const one = fromCatalog(title(1), "Recent");
    const two = fromCatalog(title(2), "Related");
    expect(uniqueCandidates([one, two, two], one).map((item) => item.key)).toEqual(["movie-2"]);
  });
});
