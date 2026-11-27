import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Rail } from "./Rail";

const state = vi.hoisted(() => ({ reduced: false, failed: false, refetch: vi.fn() }));
vi.mock("@/lib/motion", () => ({ useReducedMotion: () => state.reduced }));
vi.mock("./queries", () => ({
  useRail: () => ({
    data: state.failed ? undefined : [{ key: "film" }],
    isLoading: false,
    isError: state.failed,
    refetch: state.refetch,
  }),
}));
vi.mock("./PosterCard", () => ({
  PosterCard: () => <span>A film</span>,
  PosterCardSkeleton: () => null,
}));
afterEach(() => {
  cleanup();
  state.reduced = false;
  state.failed = false;
  state.refetch.mockReset();
});

it("ends the loading presentation on failure and lets the viewer retry", () => {
  state.failed = true;
  render(
    <Rail
      tab="movies"
      profileId="p"
      sourceId={1}
      eager
      spec={{ id: "new", title: "New", filters: {} }}
      onActivate={() => {}}
      onToggleFavorite={() => {}}
      onToggleWatchlist={() => {}}
    />
  );
  expect(screen.getByRole("alert")).toHaveTextContent("This shelf couldn’t be loaded.");
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(state.refetch).toHaveBeenCalledOnce();
});

it.each([false, true])("retains rail controls with reduced motion set to %s", (reduced) => {
  state.reduced = reduced;
  const view = render(
    <Rail
      tab="movies"
      profileId="p"
      sourceId={1}
      eager
      spec={{ id: "new", title: "New", filters: {} }}
      onActivate={() => {}}
      onToggleFavorite={() => {}}
      onToggleWatchlist={() => {}}
    />
  );
  const track = view.container.querySelector(".overflow-x-auto") as HTMLElement;
  Object.defineProperty(track, "clientWidth", { value: 1000 });
  const scrollBy = vi.fn();
  track.scrollBy = scrollBy;
  fireEvent.click(screen.getByRole("button", { name: "Scroll right" }));
  fireEvent.click(screen.getByRole("button", { name: "Scroll left" }));
  expect(scrollBy.mock.calls).toEqual([
    [{ left: 850, behavior: reduced ? "auto" : "smooth" }],
    [{ left: -850, behavior: reduced ? "auto" : "smooth" }],
  ]);
});
