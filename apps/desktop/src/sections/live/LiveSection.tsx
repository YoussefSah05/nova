//! Live — the broadcast space. By default a gallery of 16:9 broadcast
//! surfaces (the current programme's still, or the channel logo) in the Orbit
//! focal system, with the programme on now, what's next, progress from the
//! guide's timestamps, local time zone and guide freshness. LIVE shows only
//! while a programme is on air; nothing tunes in until Watch live.
//!
//! The conventional guide (category rail, time/channel grid) and the logo
//! wall stay one toggle away. Opening the section asks Rust to refresh a
//! stale guide (once per twelve hours per playlist).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

import type { Channel, Program } from "@/types";
import { SearchIcon } from "@/components/icons";

import { useLibraryActions } from "@/app/libraryActions";
import { useSession } from "@/app/session";
import { useActivate } from "@/app/useActivate";
import { BrowseBoundary } from "@/features/browse/BrowseBoundary";
import { BrowseGrid } from "@/features/browse/BrowseGrid";
import { formatGuideTime, useMinute } from "@/features/browse/guide";
import { useCountries, useRegions, type BrowseFilters } from "@/features/browse/queries";
import {
  useGuideChannels,
  useGuidePrograms,
  useLiveOverview,
  type GuideScope,
} from "@/features/live/data";
import { LiveGuide } from "@/features/live/LiveGuide";
import { guideWindow } from "@/features/live/timeline";
import { memoryScope } from "@/features/orbit/browseMemory";
import { EntryDetail } from "@/features/orbit/details";
import { channelEntry, type OrbitEntry } from "@/features/orbit/entries";
import { OrbitStage } from "@/features/orbit/OrbitStage";
import { useOpenEntry } from "@/features/orbit/hooks";
import { OrbitState } from "@/features/orbit/section";
import "@/features/orbit/orbit.css";
import { cn } from "@/lib/utils";
import { NoPlaylist } from "@/sections/shared/NoPlaylist";

type Mode = "broadcast" | "guide" | "wall";
const MODES: { value: Mode; label: string }[] = [
  { value: "broadcast", label: "Broadcast" },
  { value: "guide", label: "Guide" },
  { value: "wall", label: "Wall" },
];
/// A rail entry: every channel, favourites, or one category.
type Slice =
  | { kind: "all" }
  | { kind: "favourites" }
  | { kind: "category"; name: string }
  | { kind: "region"; name: string }
  | { kind: "country"; name: string };

/// Search waits this long after the last keystroke.
const SEARCH_DEBOUNCE_MS = 200;
/// How often an open Live section re-checks its guide's freshness.
const FRESHNESS_BUCKET_MS = 12 * 3600 * 1000;
/// Category chips shown in the broadcast toolbar.
const CATEGORY_CHIPS = 8;
/// Schedules loaded around the focused channel (behind / ahead).
const SCHEDULE_BEHIND = 2;
const SCHEDULE_AHEAD = 6;

function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return debounced;
}

function useStoredMode(): [Mode, (mode: Mode) => void] {
  const [mode, setMode] = useState<Mode>(() => {
    try {
      const saved = window.localStorage?.getItem("nova.view.live");
      return saved === "guide" || saved === "wall" || saved === "broadcast" ? saved : "broadcast";
    } catch {
      return "broadcast";
    }
  });
  const set = useCallback((next: Mode) => {
    setMode(next);
    try {
      window.localStorage?.setItem("nova.view.live", next);
    } catch {
      // Private storage: the choice lasts the session.
    }
  }, []);
  return [mode, set];
}

/// Playlists whose guide freshness was checked, per twelve-hour bucket.
const checked = new Set<string>();

export function LiveSection() {
  const { profile, activeSourceId, sources, sourcesLoaded } = useSession();
  const activate = useActivate();
  const { toggleFavorite, toggleWatchlist } = useLibraryActions();
  const { data: overview } = useLiveOverview(profile.id, activeSourceId);
  const [mode, setMode] = useStoredMode();
  const [slice, setSlice] = useState<Slice>({ kind: "all" });
  const [search, setSearch] = useState("");
  const query = useDebounced(search.trim(), SEARCH_DEBOUNCE_MS) || null;
  const regions = useRegions(profile.id, activeSourceId).data;
  const countries = useCountries(profile.id, activeSourceId).data;
  const wallRef = useRef<HTMLDivElement>(null);
  const minute = useMinute();

  // A new playlist starts on every channel.
  useEffect(() => {
    setSlice({ kind: "all" });
    setSearch("");
  }, [activeSourceId]);

  const bucket = Math.floor((minute * 60_000) / FRESHNESS_BUCKET_MS);
  useEffect(() => {
    if (activeSourceId === null) return;
    const key = `${profile.id}:${activeSourceId}:${bucket}`;
    if (checked.has(key)) return;
    checked.add(key);
    void invoke("epg_refresh_if_stale", { profileId: profile.id, sourceId: activeSourceId }).catch(
      () => checked.delete(key)
    );
  }, [profile.id, activeSourceId, bucket]);

  const scope = useMemo<GuideScope>(
    () => ({
      kind: "playlist",
      category: slice.kind === "category" ? slice.name : null,
      region: slice.kind === "region" ? slice.name : null,
      country: slice.kind === "country" ? slice.name : null,
      favoritesOnly: slice.kind === "favourites",
      query,
    }),
    [slice, query]
  );
  const wallFilters = useMemo<BrowseFilters>(
    () => ({
      category: scope.kind === "playlist" ? scope.category : null,
      region: scope.kind === "playlist" ? scope.region : null,
      country: scope.kind === "playlist" ? scope.country : null,
      favoritesOnly: scope.kind === "playlist" && scope.favoritesOnly,
      query,
    }),
    [scope, query]
  );
  const sliceKey = JSON.stringify(slice);

  if (sourcesLoaded && sources.length === 0) return <NoPlaylist />;
  if (activeSourceId === null) return null;

  const summary = overview
    ? `${overview.channels.toLocaleString()} ${overview.channels === 1 ? "channel" : "channels"} · ${
        overview.withGuide === 0
          ? "no programme guide yet"
          : `${overview.withGuide.toLocaleString()} with a guide`
      }`
    : null;
  const sliceLabel =
    slice.kind === "all"
      ? "every channel"
      : slice.kind === "favourites"
        ? "favourites"
        : slice.name;
  const emptyLabel = query
    ? `No channel matches “${query}” in ${sliceLabel}.`
    : `No channels in ${sliceLabel}.`;

  const modeToggle = (
    <div className="orbit-chips" role="group" aria-label="Live layout">
      {MODES.map((option) => (
        <button
          key={option.value}
          type="button"
          className="orbit-chip"
          aria-pressed={mode === option.value}
          onClick={() => setMode(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
  const searchField = (
    <label className="orbit-field">
      <SearchIcon size={15} aria-hidden />
      <input
        type="search"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        placeholder="Search channels"
        aria-label="Search channels"
      />
    </label>
  );
  const clock = (
    <span className="flex items-center gap-2 text-[13px] tabular-nums text-[var(--nova-muted)]">
      <span aria-hidden className="h-2 w-2 rounded-full bg-[var(--nova-starlight)]" />
      Now {formatGuideTime(minute * 60)}
    </span>
  );

  if (mode === "broadcast") {
    const chips = [
      { slice: { kind: "all" } as Slice, label: "All" },
      { slice: { kind: "favourites" } as Slice, label: "Favourites" },
      ...(overview?.categories ?? [])
        .slice(0, CATEGORY_CHIPS)
        .map((c) => ({ slice: { kind: "category", name: c.name } as Slice, label: c.name })),
    ];
    const toolbar = (
      <>
        <h1 className="orbit-heading">
          Live
          {summary && <small>{summary}</small>}
        </h1>
        <div className="orbit-chips" role="group" aria-label="Channel categories">
          {chips.map((chip) => (
            <button
              key={chip.label}
              type="button"
              className="orbit-chip"
              aria-pressed={JSON.stringify(chip.slice) === sliceKey}
              onClick={() => setSlice(chip.slice)}
            >
              {chip.label}
            </button>
          ))}
        </div>
        <span className="orbit-spacer" />
        {clock}
        {searchField}
        {modeToggle}
      </>
    );
    return (
      <BrowseBoundary resetKey={`live-broadcast-${activeSourceId}-${sliceKey}`}>
        <Broadcast
          key={sliceKey}
          profileId={profile.id}
          sourceId={activeSourceId}
          scope={scope}
          toolbar={toolbar}
          emptyLabel={emptyLabel}
          filtered={slice.kind !== "all" || Boolean(query)}
          onClear={() => {
            setSlice({ kind: "all" });
            setSearch("");
          }}
          onGuide={() => setMode("guide")}
        />
      </BrowseBoundary>
    );
  }

  return (
    <div className="flex min-h-screen flex-col gap-5 px-[var(--page-gutter)] pb-6 pt-[calc(var(--nova-header)+var(--safe-top,0px)+16px)] lg:h-screen">
      <header className="flex shrink-0 flex-wrap items-center gap-3 border-b border-border pb-4">
        <h1 className="orbit-heading">
          Live
          {summary && <small>{summary}</small>}
        </h1>
        <span className="flex-1" />
        {clock}
        {searchField}
        {modeToggle}
      </header>

      <div className="flex min-h-[650px] flex-1 flex-col gap-4 lg:min-h-0 lg:flex-row">
        <nav
          aria-label="Categories"
          className="flex w-full shrink-0 flex-row gap-1 overflow-x-auto overscroll-contain pb-1 [scrollbar-width:thin] lg:w-52 lg:flex-col lg:overflow-y-auto lg:overflow-x-hidden lg:pr-1"
        >
          <RailItem
            label="All channels"
            count={overview?.channels}
            on={slice.kind === "all"}
            onPick={() => setSlice({ kind: "all" })}
          />
          <RailItem
            label="Favourites"
            on={slice.kind === "favourites"}
            onPick={() => setSlice({ kind: "favourites" })}
          />
          {(overview?.categories.length ?? 0) > 0 && (
            <span className="mx-3 my-2 h-px bg-white/[0.08]" aria-hidden />
          )}
          {overview?.categories.map((c) => (
            <RailItem
              key={c.name}
              label={c.name}
              count={c.count}
              on={slice.kind === "category" && slice.name === c.name}
              onPick={() => setSlice({ kind: "category", name: c.name })}
            />
          ))}
          <RailGroup
            title="Regions"
            names={regions}
            picked={slice.kind === "region" ? slice.name : null}
            onPick={(name) => setSlice({ kind: "region", name })}
          />
          <RailGroup
            title="Countries"
            names={countries}
            picked={slice.kind === "country" ? slice.name : null}
            onPick={(name) => setSlice({ kind: "country", name })}
          />
        </nav>

        <BrowseBoundary resetKey={`live-${activeSourceId}-${mode}-${sliceKey}`}>
          {mode === "guide" ? (
            <LiveGuide key={sliceKey} scope={scope} emptyLabel={emptyLabel} />
          ) : (
            <div
              ref={wallRef}
              className="min-h-0 flex-1 overflow-y-auto overscroll-contain pr-1 [scrollbar-width:thin]"
            >
              <BrowseGrid
                tab="live"
                profileId={profile.id}
                sourceId={activeSourceId}
                filters={wallFilters}
                scrollRef={wallRef}
                onActivate={activate}
                onToggleFavorite={toggleFavorite}
                onToggleWatchlist={toggleWatchlist}
              />
            </div>
          )}
        </BrowseBoundary>
      </div>
    </div>
  );
}

/// The broadcast gallery: channels of the slice as 16:9 surfaces, schedules
/// read for the channels around the focus only.
function Broadcast({
  profileId,
  sourceId,
  scope,
  toolbar,
  emptyLabel,
  filtered,
  onClear,
  onGuide,
}: {
  profileId: string;
  sourceId: number;
  scope: GuideScope;
  toolbar: React.ReactNode;
  emptyLabel: string;
  filtered: boolean;
  onClear: () => void;
  onGuide: () => void;
}) {
  const openEntry = useOpenEntry();
  const minute = useMinute();
  const nowSec = minute * 60;
  const halfHour = Math.floor(nowSec / 1800);
  // The window moves on the half hour only, so its queries stay cached.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const window = useMemo(() => guideWindow(nowSec), [halfHour]);
  const query = useGuideChannels(profileId, sourceId, scope);
  const channels = useMemo(() => query.data?.pages.flat() ?? [], [query.data]);
  const [active, setActive] = useState(0);
  const { programs } = useGuidePrograms(
    profileId,
    channels,
    Math.max(0, active - SCHEDULE_BEHIND),
    active + SCHEDULE_AHEAD,
    window,
    active
  );
  const entries = useStableEntries(channels, programs, nowSec);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = query;
  const onNearEnd = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  if (query.isPending) {
    return <OrbitState label="Live" toolbar={toolbar} title="Tuning the broadcast space…" busy />;
  }
  if (query.isError && channels.length === 0) {
    return (
      <OrbitState
        label="Live"
        toolbar={toolbar}
        title="Couldn't load the channels"
        body="The playlist didn't answer. Nothing was changed."
        alert
        action={
          <button
            type="button"
            className="orbit-button is-primary"
            onClick={() => void query.refetch()}
          >
            Try again
          </button>
        }
      />
    );
  }
  if (entries.length === 0) {
    return (
      <OrbitState
        label="Live"
        toolbar={toolbar}
        title="No channels here"
        body={emptyLabel}
        action={
          filtered ? (
            <button type="button" className="orbit-button" onClick={onClear}>
              Show every channel
            </button>
          ) : null
        }
      />
    );
  }
  return (
    <OrbitStage
      label="Live"
      entries={entries}
      scope={memoryScope("live", profileId, sourceId, scope)}
      toolbar={toolbar}
      onOpen={openEntry}
      onNearEnd={onNearEnd}
      loadingMore={isFetchingNextPage}
      onListView={onGuide}
      onActiveChange={setActive}
      renderDetail={(entry, context) => (
        <EntryDetail entry={entry} context={context} onGuide={onGuide} />
      )}
    />
  );
}

/// Broadcast entries rebuilt only where a channel, its schedule or the
/// on-air programme changed, so the stage sees a stable array between
/// minute ticks and schedule loads.
function useStableEntries(channels: Channel[], programs: Map<number, Program[]>, nowSec: number) {
  const previous = useRef<{
    entries: OrbitEntry[];
    sources: Map<string, [Channel, Program[] | undefined, string | null]>;
  }>({
    entries: [],
    sources: new Map(),
  });
  const sources = new Map<string, [Channel, Program[] | undefined, string | null]>();
  let changed = channels.length !== previous.current.entries.length;
  const entries = channels.map((channel, index) => {
    const list = programs.get(channel.id);
    const entry = channelEntry(channel, list, nowSec);
    const nowKey = `${entry.artUrl ?? ""}|${list ? onAirTitle(list, nowSec) : "?"}`;
    const key = entry.key;
    sources.set(key, [channel, list, nowKey]);
    const before = previous.current.sources.get(key);
    const old = previous.current.entries[index];
    if (
      before &&
      old?.key === key &&
      before[0] === channel &&
      before[1] === list &&
      before[2] === nowKey
    ) {
      return old;
    }
    changed = true;
    return entry;
  });
  if (!changed) return previous.current.entries;
  previous.current = { entries, sources };
  return entries;
}

function onAirTitle(list: Program[], nowSec: number): string {
  const now = list.find((p) => p.startUtc <= nowSec && p.stopUtc > nowSec);
  return now ? `${now.startUtc}:${now.title}` : "";
}

function RailGroup({
  title,
  names,
  picked,
  onPick,
}: {
  title: string;
  names: string[] | undefined;
  picked: string | null;
  onPick: (name: string) => void;
}) {
  // One value says nothing about the playlist: no group.
  if (!names || names.length < 2) return null;
  return (
    <>
      <span className="mx-3 mb-1 mt-4 text-xs uppercase tracking-[0.1em] text-muted-foreground">
        {title}
      </span>
      {names.map((name) => (
        <RailItem key={name} label={name} on={picked === name} onPick={() => onPick(name)} />
      ))}
    </>
  );
}

function RailItem({
  label,
  count,
  on,
  onPick,
}: {
  label: string;
  count?: number;
  on: boolean;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onPick}
      className={cn(
        "flex h-9 shrink-0 items-center justify-between gap-3 rounded-[10px] px-3 text-left text-sm transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        on
          ? "border-l-2 border-primary bg-primary/10 font-medium text-primary"
          : "text-white/70 hover:bg-white/[0.04]"
      )}
    >
      <span className="truncate">{label}</span>
      {count !== undefined && (
        <span className="shrink-0 text-xs tabular-nums text-white/50">
          {count.toLocaleString()}
        </span>
      )}
    </button>
  );
}
