import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { ScreenActiveContext } from "@/lib/screenActive";
import { SearchPage } from "./SearchPage";

vi.mock("@/app/session", () => ({
  useSession: () => ({ profile: { id: "p" }, activeSourceId: null, sourcesLoaded: true }),
}));
vi.mock("@/app/shell", () => ({
  useShell: () => ({ openSettings: vi.fn(), openAddSource: vi.fn(), searchRequest: null }),
}));
vi.mock("@/features/browse/queries", async (original) => ({
  ...(await original<typeof import("@/features/browse/queries")>()),
  useMovieGenres: () => ({ data: [] }),
  useSeriesGenres: () => ({ data: [] }),
}));
vi.mock("@/features/search/data", async (original) => {
  const settled = () => ({ data: [], isFetching: false, isError: false });
  return {
    ...(await original<typeof import("@/features/search/data")>()),
    useSearchMovies: settled,
    useSearchSeries: settled,
    useSearchChannels: settled,
    useSearchMoments: settled,
    useSemanticSearchAvailable: () => ({ data: true }),
  };
});

it("does not steal focus when a hidden deferred screen loads, and focuses only on first activation", async () => {
  const user = userEvent.setup();
  const page = (active: boolean) => (
    <>
      <button>Outside</button>
      <ScreenActiveContext.Provider value={active}>
        <SearchPage />
      </ScreenActiveContext.Provider>
    </>
  );
  const view = render(page(false));
  const outside = screen.getByRole("button", { name: "Outside" });
  await user.click(outside);
  expect(outside).toHaveFocus();
  view.rerender(page(true));
  expect(screen.getByRole("searchbox", { name: "Search the library" })).toHaveFocus();
  await user.click(outside);
  view.rerender(page(false));
  view.rerender(page(true));
  expect(outside).toHaveFocus();
});
