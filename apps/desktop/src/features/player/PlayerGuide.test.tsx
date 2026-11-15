import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LiveChannelSummary } from "@/types";

import { GUIDE_SWITCH_ERROR, PlayerGuide } from "./PlayerGuide";
import type { PlayMedia } from "./playerTypes";

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));

function summary(id: number, category = "News"): LiveChannelSummary {
  return {
    key: `k${id}`,
    sourceId: 1,
    family: `Family ${id}`,
    title: `Channel ${id}`,
    edition: "HD",
    language: null,
    country: null,
    number: null,
    representativeId: id,
    logoUrl: null,
    category,
    region: null,
    isFavorite: false,
    isInWatchlist: false,
    variants: [],
  };
}

const playing: PlayMedia = {
  kind: "live",
  // A variant of channel 2.
  id: 20,
  title: "Channel 2",
  category: "News",
  liveChannelKey: "k2",
};

type Resolver = (target: unknown) => void;
let pendingResolve: { resolve: Resolver; reject: (e: unknown) => void } | null;
let holdResolve = false;
let failResolve = false;

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    get: () => 800,
  });
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
    configurable: true,
    get: () => 1000,
  });
  pendingResolve = null;
  holdResolve = false;
  failResolve = false;
  mocks.invoke.mockImplementation((cmd: string, args: Record<string, unknown>) => {
    switch (cmd) {
      case "list_live_channels":
        return Promise.resolve(
          (args.filters as { favoritesOnly: boolean }).favoritesOnly
            ? []
            : [summary(1), summary(2), summary(3)]
        );
      case "get_live_channel": {
        const id = args.channelId as number;
        return Promise.resolve(summary(id === 20 ? 2 : id));
      }
      case "epg_guide":
        return Promise.resolve(
          (args.channelIds as number[]).map((channelId) => ({ channelId, programs: [] }))
        );
      case "resolve_live_channel": {
        const key = args.channelKey as string;
        const target = { channel: summary(Number(key.slice(1))), channelId: 30, variantKey: "v" };
        if (failResolve) return Promise.reject(new Error("offline"));
        if (holdResolve)
          return new Promise((resolve, reject) => {
            pendingResolve = { resolve: () => resolve(target), reject };
          });
        return Promise.resolve(target);
      }
      default:
        return Promise.reject(new Error(`unexpected ${cmd}`));
    }
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  mocks.invoke.mockReset();
});

function renderGuide(media: PlayMedia = playing) {
  const props = { onPlay: vi.fn(), onError: vi.fn(), onClose: vi.fn() };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    // Strict mode, as the app runs in development: effects mount twice.
    <StrictMode>
      <QueryClientProvider client={client}>
        <div data-player-surface tabIndex={-1}>
          {children}
        </div>
      </QueryClientProvider>
    </StrictMode>
  );
  const view = render(<PlayerGuide profileId="p" sourceId={1} media={media} {...props} />, {
    wrapper,
  });
  return { ...props, ...view };
}

const row = (name: string) => screen.findByRole("button", { name: new RegExp(`^${name}`) });

describe("PlayerGuide", () => {
  it("opens on the playing channel within its category", async () => {
    renderGuide();
    const current = await row("Channel 2");
    await waitFor(() => expect(current).toHaveAttribute("aria-current", "true"));
    await waitFor(() => expect(current).toHaveFocus());
    expect(screen.getByRole("button", { name: "News" })).toHaveAttribute("aria-pressed", "true");
    const list = mocks.invoke.mock.calls.find(([cmd]) => cmd === "list_live_channels");
    expect(list?.[1]).toMatchObject({ sourceId: 1, filters: { category: "News" } });
  });

  it("switches to the chosen channel", async () => {
    const { onPlay, onError } = renderGuide();
    await userEvent.dblClick(await row("Channel 3"));
    await waitFor(() => expect(onPlay).toHaveBeenCalledOnce());
    expect(onPlay.mock.calls[0][0]).toMatchObject({ kind: "live", id: 30, liveChannelKey: "k3" });
    expect(onError).not.toHaveBeenCalled();
  });

  it("only closes when the playing channel is chosen", async () => {
    const { onPlay, onClose } = renderGuide();
    const current = await row("Channel 2");
    await waitFor(() => expect(current).toHaveFocus());
    await userEvent.keyboard("{Enter}");
    expect(onClose).toHaveBeenCalledOnce();
    expect(onPlay).not.toHaveBeenCalled();
  });

  it("keeps the sheet and reports a failed switch", async () => {
    failResolve = true;
    const { onPlay, onError, onClose } = renderGuide();
    await userEvent.dblClick(await row("Channel 3"));
    await waitFor(() => expect(onError).toHaveBeenCalledWith(GUIDE_SWITCH_ERROR));
    expect(onPlay).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Guide" })).toBeInTheDocument();
  });

  it("resolves one switch at a time and drops it once closed", async () => {
    holdResolve = true;
    const { onPlay, onError, unmount } = renderGuide();
    const target = await row("Channel 3");
    await userEvent.dblClick(target);
    await userEvent.dblClick(await row("Channel 1"));
    await waitFor(() => expect(pendingResolve).not.toBeNull());
    const resolves = mocks.invoke.mock.calls.filter(([cmd]) => cmd === "resolve_live_channel");
    expect(resolves).toHaveLength(1);

    unmount();
    await act(async () => pendingResolve?.resolve(undefined));
    expect(onPlay).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it("changes scope from the chips", async () => {
    renderGuide();
    await row("Channel 2");
    await userEvent.click(screen.getByRole("button", { name: "Favourites" }));
    expect(await screen.findByText("No favourite channels yet.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "All channels" }));
    expect(await row("Channel 1")).toBeInTheDocument();
    const last = mocks.invoke.mock.calls.filter(([cmd]) => cmd === "list_live_channels").at(-1);
    expect(last?.[1]).toMatchObject({ filters: { category: null, favoritesOnly: false } });
  });

  it("starts on the first row when the playing channel isn't listed", async () => {
    renderGuide({ ...playing, id: 9, liveChannelKey: "k9" });
    const first = await row("Channel 1");
    await waitFor(() => expect(first).toHaveFocus());
    expect(first).toHaveAttribute("aria-current", "true");
    await userEvent.keyboard("{ArrowDown}");
    await waitFor(() => expect(screen.getByRole("button", { name: /^Channel 2/ })).toHaveFocus());
  });

  it("starts on all channels when the playing one has no category", async () => {
    renderGuide({ ...playing, category: null });
    await row("Channel 2");
    expect(screen.queryByRole("button", { name: "News" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "All channels" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
  });
});
