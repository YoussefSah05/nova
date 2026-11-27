//! Command palette (⌘K / Ctrl+K). A glass overlay over the app that fuzzy-finds
//! content and exposes quick actions. Content search reuses the hybrid
//! (semantic + keyword) retrieval commands across all three types for the active
//! source; cmdk's own filtering is disabled (`shouldFilter={false}`) since the
//! backend already ranks. Selecting a result routes through the same `activate`
//! flow as a poster click. Mounted globally in `Home`.

import { useEffect, useMemo, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { invoke } from "@tauri-apps/api/core";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "cmdk";
import {
  Clapperboard,
  MonitorPlay,
  Plus,
  RotateCw,
  SearchIcon,
  Settings,
  Tv,
  Users,
} from "lucide-react";
import type { CanonicalMediaSummary, ChannelGroup, SeriesSummary } from "@/types";
import { cn } from "@/lib/utils";
import {
  channelGroupToItem,
  seriesToItem,
  movieToItem,
  type BrowseItem,
  type BrowseTab,
} from "./queries";
import { PosterFallback } from "./PosterFallback";
import { Artwork } from "@/components/Artwork";
import { ChannelTile } from "./ChannelTile";

export interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  profileId: string;
  sourceId: number | null;
  onActivate: (item: BrowseItem) => void;
  onGoToTab: (tab: BrowseTab) => void;
  onOpenSettings: () => void;
  onAddPlaylist: () => void;
  onSwitchProfile: () => void;
  onRefresh: () => void;
  /// Open the search page for what was typed (all groups, dialogue too).
  onSearchAll?: (query: string) => void;
}

interface Results {
  live: BrowseItem[];
  movies: BrowseItem[];
  series: BrowseItem[];
}

const EMPTY: Results = { live: [], movies: [], series: [] };
const PER_TYPE = 6;

export function CommandPalette(props: CommandPaletteProps) {
  const { open, onOpenChange, profileId, sourceId, onActivate } = props;
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Results>(EMPTY);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const returnFocus = useRef<HTMLElement | null>(null);
  const handoff = useRef(false);

  // Reset the query each time the palette opens.
  useEffect(() => {
    if (open) {
      handoff.current = false;
      setFailed(false);
      setQuery("");
      setResults(EMPTY);
    }
  }, [open]);

  // Debounced hybrid search across all three content types for the active source.
  useEffect(() => {
    const q = query.trim();
    if (!open || sourceId === null || q.length < 2) {
      setResults(EMPTY);
      setLoading(false);
      return;
    }
    setLoading(true);
    setFailed(false);
    setResults(EMPTY);
    let cancelled = false;
    const handle = window.setTimeout(async () => {
      const base = { profileId, sourceId, query: q, limit: PER_TYPE };
      const reads = await Promise.allSettled([
        invoke<ChannelGroup[]>("semantic_search_channels", base),
        invoke<CanonicalMediaSummary[]>("search_movies", base),
        invoke<SeriesSummary[]>("semantic_search_series", base),
      ]);
      if (cancelled) return;
      const [live, movies, series] = reads;
      setFailed(reads.some((read) => read.status === "rejected"));
      setResults({
        live: (live.status === "fulfilled" ? live.value : [])
          .slice(0, PER_TYPE)
          .map((g) => ({ ...channelGroupToItem(g), searchQuery: q })),
        movies: (movies.status === "fulfilled" ? movies.value : [])
          .slice(0, PER_TYPE)
          .map(movieToItem),
        series: (series.status === "fulfilled" ? series.value : [])
          .slice(0, PER_TYPE)
          .map(seriesToItem),
      });
      setLoading(false);
    }, 220);
    return () => {
      cancelled = true;
      window.clearTimeout(handle);
    };
  }, [open, query, profileId, sourceId, attempt]);

  const actions = useMemo(() => buildActions(props), [props]);
  const q = query.trim().toLowerCase();
  const shownActions = q ? actions.filter((a) => a.keywords.some((k) => k.includes(q))) : actions;

  const choose = (item: BrowseItem) => {
    handoff.current = true;
    onOpenChange(false);
    onActivate(item);
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="nova-fade-in fixed inset-0 z-[80] bg-background/80 backdrop-blur-sm" />
        <Dialog.Content
          onOpenAutoFocus={() => {
            returnFocus.current =
              document.activeElement instanceof HTMLElement ? document.activeElement : null;
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (!handoff.current && returnFocus.current?.isConnected) returnFocus.current.focus();
          }}
          className="nova-glass nova-fade-in fixed left-1/2 top-[12vh] z-[80] w-[calc(100vw-32px)] max-w-xl -translate-x-1/2 overflow-hidden rounded-2xl outline-none"
        >
          <Dialog.Title className="sr-only">Search Nova</Dialog.Title>
          <Dialog.Description className="sr-only">
            Search your playlist or choose an application command.
          </Dialog.Description>
          <Command
            label="Search and commands"
            shouldFilter={false}
            loop
            onKeyDown={(e) => {
              if (e.key === "Escape") onOpenChange(false);
            }}
          >
            <div className="flex items-center gap-2 border-b border-white/10 px-4">
              <SearchGlyph />
              <CommandInput
                value={query}
                onValueChange={setQuery}
                placeholder="Search content or jump to…"
                className="h-16 w-full bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
              />
              <Dialog.Close
                aria-label="Close command palette"
                className="rounded-md border border-border px-2 py-1 text-xs text-text-secondary transition-colors hover:bg-white/10"
              >
                Esc
              </Dialog.Close>
            </div>
            {loading && (
              <div
                role="status"
                className="flex items-center gap-3 border-b border-border px-4 py-3 text-xs text-text-secondary"
              >
                <span aria-hidden className="nova-shimmer h-1 w-12 rounded bg-primary/30" />
                Searching your playlist…
              </div>
            )}
            {failed && (
              <div
                role="alert"
                className="flex items-center justify-between gap-3 border-b border-border px-4 py-3 text-xs text-text-secondary"
              >
                <span>Some results couldn’t be loaded.</span>
                <button
                  type="button"
                  onClick={() => setAttempt((value) => value + 1)}
                  className="rounded-md px-2 py-1 text-primary hover:bg-white/10"
                >
                  Retry
                </button>
              </div>
            )}
            <CommandList className="max-h-[min(60vh,420px)] overflow-y-auto p-2">
              <CommandEmpty className="px-3 py-8 text-center text-sm text-muted-foreground">
                {loading
                  ? "Searching…"
                  : q.length < 2
                    ? "Type to search your catalog."
                    : failed
                      ? "Search is temporarily unavailable."
                      : "No matches."}
              </CommandEmpty>

              {props.onSearchAll && query.trim().length > 0 && (
                <Group heading="Search">
                  <Row
                    value="search-everything"
                    onSelect={() => {
                      handoff.current = true;
                      props.onSearchAll?.(query.trim());
                    }}
                  >
                    <SearchIcon className="h-4 w-4 text-muted-foreground" />
                    <span>Search everything for “{query.trim()}”</span>
                  </Row>
                </Group>
              )}

              {shownActions.length > 0 && (
                <Group heading="Actions">
                  {shownActions.map((a) => (
                    <Row
                      key={a.id}
                      value={a.id}
                      onSelect={() => {
                        handoff.current = true;
                        onOpenChange(false);
                        a.run();
                      }}
                    >
                      <a.icon className="h-4 w-4 text-muted-foreground" />
                      <span>{a.label}</span>
                    </Row>
                  ))}
                </Group>
              )}

              <ResultGroup heading="Live" items={results.live} onChoose={choose} />
              <ResultGroup heading="Movies" items={results.movies} onChoose={choose} />
              <ResultGroup heading="Series" items={results.series} onChoose={choose} />
            </CommandList>
          </Command>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

interface Action {
  id: string;
  label: string;
  icon: typeof Settings;
  keywords: string[];
  run: () => void;
}

function buildActions(p: CommandPaletteProps): Action[] {
  return [
    {
      id: "go-live",
      label: "Go to Live TV",
      icon: Tv,
      keywords: ["live", "tv", "channels"],
      run: () => p.onGoToTab("live"),
    },
    {
      id: "go-movies",
      label: "Go to Movies",
      icon: Clapperboard,
      keywords: ["movies", "films", "vod"],
      run: () => p.onGoToTab("movies"),
    },
    {
      id: "go-series",
      label: "Go to Series",
      icon: MonitorPlay,
      keywords: ["series", "shows", "tv"],
      run: () => p.onGoToTab("series"),
    },
    {
      id: "refresh",
      label: "Refresh playlist",
      icon: RotateCw,
      keywords: ["refresh", "reload", "update"],
      run: p.onRefresh,
    },
    {
      id: "add",
      label: "Add playlist",
      icon: Plus,
      keywords: ["add", "playlist", "import", "source"],
      run: p.onAddPlaylist,
    },
    {
      id: "settings",
      label: "Open Settings",
      icon: Settings,
      keywords: ["settings", "preferences", "appearance"],
      run: p.onOpenSettings,
    },
    {
      id: "switch-profile",
      label: "Switch profile",
      icon: Users,
      keywords: ["profile", "switch", "user", "account"],
      run: p.onSwitchProfile,
    },
  ];
}

function ResultGroup({
  heading,
  items,
  onChoose,
}: {
  heading: string;
  items: BrowseItem[];
  onChoose: (item: BrowseItem) => void;
}) {
  if (items.length === 0) return null;
  return (
    <>
      <CommandSeparator className="my-1 h-px bg-white/10" />
      <Group heading={heading}>
        {items.map((item) => (
          <Row key={item.key} value={item.key} onSelect={() => onChoose(item)}>
            <Thumb item={item} />
            <span className="min-w-0 flex-1">
              <span className="line-clamp-1">{item.title}</span>
              {item.subtitle && (
                <span className="line-clamp-1 text-xs text-muted-foreground">{item.subtitle}</span>
              )}
            </span>
          </Row>
        ))}
      </Group>
    </>
  );
}

function Thumb({ item }: { item: BrowseItem }) {
  const live = item.kind === "live";
  return (
    <span
      className={cn("flex h-9 shrink-0 overflow-hidden rounded-md bg-muted", live ? "w-14" : "w-6")}
    >
      {live ? (
        <ChannelTile
          logoUrl={item.posterUrl}
          title={item.title}
          logoClassName="max-h-[72%] max-w-[80%]"
        />
      ) : (
        <Artwork
          src={item.posterUrl}
          alt=""
          loading="lazy"
          decoding="async"
          className="h-full w-full object-cover"
          fallback={<PosterFallback title={item.title} />}
        />
      )}
    </span>
  );
}

function Group({ heading, children }: { heading: string; children: React.ReactNode }) {
  return (
    <CommandGroup
      heading={heading}
      className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wide [&_[cmdk-group-heading]]:text-muted-foreground"
    >
      {children}
    </CommandGroup>
  );
}

function Row({
  value,
  onSelect,
  children,
}: {
  value: string;
  onSelect: () => void;
  children: React.ReactNode;
}) {
  return (
    <CommandItem
      value={value}
      onSelect={onSelect}
      className="flex cursor-pointer select-none items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm text-foreground outline-none transition-colors data-[selected=true]:bg-white/10"
    >
      {children}
    </CommandItem>
  );
}

function SearchGlyph() {
  return (
    <svg
      className="h-4 w-4 shrink-0 text-muted-foreground"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <circle cx="11" cy="11" r="8" />
      <path d="m21 21-4.3-4.3" />
    </svg>
  );
}
