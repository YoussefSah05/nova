import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { CanonicalMediaSummary, Channel, LiveChannelSummary, SeriesSummary } from "@/types";
import {
  browseKeys,
  channelToItem,
  liveChannelToItem,
  type BrowseItem,
  invalidateMembershipRails,
  fetchBrowsePage,
  patchItemEverywhere,
  seriesToItem,
  useBrowseGrid,
  type BrowsePage,
} from "./queries";
const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
function movie(id: number): CanonicalMediaSummary {
  return {
    entityId: `mov-${id}`,
    kind: "movie",
    title: "Same Movie",
    sourceTitle: "Same Movie FHD",
    year: 2024,
    category: "Movies",
    posterUrl: null,
    backdropUrl: null,
    overview: null,
    isFavorite: false,
    isInWatchlist: false,
    addedAt: null,
    dedupGroup: null,
    genres: [],
    runtimeMin: null,
    rating: null,
    ratingSource: null,
    badges: [],
    versionCount: 1,
  };
}
beforeEach(() => mocks.invoke.mockReset());
it("advances by full database pages; canonical movies are never grouped client-side", async () => {
  // Entity resolution decides which copies are one film; the client shows one
  // card per canonical entity, even when raw titles look alike.
  mocks.invoke.mockResolvedValueOnce(Array.from({ length: 200 }, (_, i) => movie(i)));
  const page = await fetchBrowsePage("movies", "p", 1, {}, 0);
  expect(page.items).toHaveLength(200);
  expect(page.items.every((item) => !item.variants?.length)).toBe(true);
  expect(page.nextOffset).toBe(200);
  mocks.invoke.mockResolvedValueOnce([movie(200)]);
  const last = await fetchBrowsePage("movies", "p", 1, {}, page.nextOffset!);
  expect(last.nextOffset).toBeNull();
  expect(mocks.invoke).toHaveBeenLastCalledWith(
    "list_movies",
    expect.objectContaining({ limit: 200, offset: 200 })
  );
});
it("releases inactive grid pages instead of accumulating catalog objects", async () => {
  mocks.invoke.mockResolvedValue([movie(1)]);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result, rerender, unmount } = renderHook(
    ({ offset }) => useBrowseGrid("movies", "p", 1, {}, offset),
    { initialProps: { offset: 0 }, wrapper }
  );
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  for (const offset of [200, 400, 600, 800]) {
    rerender({ offset });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    await waitFor(() => expect(client.getQueryCache().getAll()).toHaveLength(1));
  }
  unmount();
  client.clear();
});
it("favorite updates and rollback work with bounded page payloads", async () => {
  mocks.invoke.mockResolvedValue([movie(1)]);
  const page = await fetchBrowsePage("movies", "p", 1, {}, 0);
  const client = new QueryClient();
  const key = [...browseKeys.grid("p", 1, "movies", {}), 0];
  client.setQueryData(key, page);
  const undo = patchItemEverywhere(client, "p", 1, "movie-mov-1", { isFavorite: true });
  expect(client.getQueryData<BrowsePage>(key)?.items[0].isFavorite).toBe(true);
  undo();
  expect(client.getQueryData<BrowsePage>(key)?.items[0].isFavorite).toBe(false);
  client.clear();
});
it("movies are canonical entities addressed by entity id, not provider rows", async () => {
  mocks.invoke.mockResolvedValueOnce([movie(1), { ...movie(2), sourceTitle: "Other Film" }]);
  const page = await fetchBrowsePage("movies", "p", 1, {}, 0);
  expect(mocks.invoke).toHaveBeenCalledWith(
    "list_movies",
    expect.objectContaining({ profileId: "p", sourceId: 1 })
  );
  expect(page.items.map((item) => [item.kind, item.key, item.entityId])).toEqual([
    ["movie", "movie-mov-1", "mov-1"],
    ["movie", "movie-mov-2", "mov-2"],
  ]);
  expect(JSON.stringify(page.items)).not.toMatch(/streamUrl|http/);
});
it("a toggle patches show cards read as summaries, and rolls back", () => {
  const client = new QueryClient();
  const show: SeriesSummary = {
    seriesTitle: "Dark",
    sourceId: 1,
    category: null,
    episodeCount: 26,
    seasonCount: 3,
    posterUrl: null,
    isFavorite: false,
    isInWatchlist: false,
    addedAt: null,
    canonicalTitle: null,
    backdropUrl: null,
    overview: null,
    displayTitle: "Dark",
    entityId: "ser-1",
  };
  const key = [...browseKeys.source("p", 1), "seriesCards", ["Dark"]];
  client.setQueryData(key, [show]);
  const undo = patchItemEverywhere(client, "p", 1, seriesToItem(show).key, { isFavorite: true });
  expect(client.getQueryData<SeriesSummary[]>(key)?.[0].isFavorite).toBe(true);
  undo();
  expect(client.getQueryData<SeriesSummary[]>(key)?.[0].isFavorite).toBe(false);
  client.clear();
});

it("refreshes saved grids and their counts without invalidating unrelated views", async () => {
  const client = new QueryClient();
  const saved = { watchlistOnly: true };
  const grid = [...browseKeys.grid("p", 1, "movies", saved), 0];
  const count = browseKeys.count("p", 1, "movies", saved);
  const regular = [...browseKeys.grid("p", 1, "movies", {}), 0];
  const otherSource = [...browseKeys.grid("p", 2, "movies", saved), 0];
  for (const key of [grid, count, regular, otherSource]) client.setQueryData(key, []);
  invalidateMembershipRails(client, "p", 1, "movies");
  expect(client.getQueryState(grid)?.isInvalidated).toBe(true);
  expect(client.getQueryState(count)?.isInvalidated).toBe(true);
  expect(client.getQueryState(regular)?.isInvalidated).toBe(false);
  expect(client.getQueryState(otherSource)?.isInvalidated).toBe(false);
  client.clear();
});
it("a live channel's favourite reaches Broadcast and the guide, whichever view set it", () => {
  const client = new QueryClient();
  const summary: LiveChannelSummary = {
    key: "arte",
    sourceId: 1,
    family: "Arte",
    title: "Arte",
    edition: "",
    language: null,
    country: "fr",
    number: null,
    representativeId: 42,
    logoUrl: null,
    category: null,
    region: null,
    isFavorite: false,
    isInWatchlist: false,
    variants: [],
  };
  const broadcastItem = liveChannelToItem(summary);
  const guideRow = broadcastItem.channel!;
  const orbitKey = [...browseKeys.grid("p", 1, "live", {}), "orbit"];
  const guideKey = [...browseKeys.source("p", 1), "guideChannels", { kind: "playlist" }];
  const reset = () => {
    client.setQueryData(orbitKey, { pages: [[broadcastItem]], pageParams: [0] });
    client.setQueryData(guideKey, { pages: [[guideRow]], pageParams: [0] });
  };
  const orbit = () =>
    client.getQueryData<{ pages: BrowseItem[][] }>(orbitKey)!.pages[0][0].isFavorite;
  const guide = () => client.getQueryData<{ pages: Channel[][] }>(guideKey)!.pages[0][0].isFavorite;

  // Set from Broadcast (a `live-channel-…` item).
  reset();
  const undo = patchItemEverywhere(client, "p", 1, broadcastItem, { isFavorite: true });
  expect([orbit(), guide()]).toEqual([true, true]);
  undo();
  expect([orbit(), guide()]).toEqual([false, false]);

  // Set from a guide row (a `live-<id>` item).
  reset();
  patchItemEverywhere(client, "p", 1, channelToItem(guideRow), { isFavorite: true });
  expect([orbit(), guide()]).toEqual([true, true]);
  client.clear();
});
it("a live favourite refreshes the guide's Favourites list", async () => {
  const client = new QueryClient();
  const favourites = [
    ...browseKeys.source("p", 1),
    "guideChannels",
    { kind: "playlist", favoritesOnly: true },
  ];
  const all = [
    ...browseKeys.source("p", 1),
    "guideChannels",
    { kind: "playlist", favoritesOnly: false },
  ];
  client.setQueryData(favourites, { pages: [[]], pageParams: [0] });
  client.setQueryData(all, { pages: [[]], pageParams: [0] });
  invalidateMembershipRails(client, "p", 1, "live");
  expect(client.getQueryState(favourites)?.isInvalidated).toBe(true);
  expect(client.getQueryState(all)?.isInvalidated).toBe(false);
  client.clear();
});
