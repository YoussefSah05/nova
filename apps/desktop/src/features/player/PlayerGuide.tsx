//! The guide over a playing live channel: a sheet over the lower part of the
//! video with the Live section's grid, scoped to the channel's category, the
//! favourites or every channel. The video keeps playing; choosing a channel
//! switches to it and closes the sheet.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import { X } from "@/components/icons";

import type { Channel, LiveChannelSummary } from "@/types";
import { useMinute } from "@/features/browse/guide";
import { useGuideChannels, useGuidePrograms, type GuideScope } from "@/features/live/data";
import { GuideGrid } from "@/features/live/GuideGrid";
import { guideWindow } from "@/features/live/timeline";
import { cn } from "@/lib/utils";

import { resolveLiveChannelMedia } from "./liveChannelMedia";
import { usePlayerOverlayFocus } from "./playerOverlayFocus";
import type { PlayMedia } from "./playerTypes";

export const GUIDE_SWITCH_ERROR =
  "Couldn’t switch to that channel. The current channel is still playing; choose it again or try another.";

type ScopeKind = "category" | "favorites" | "all";

function scopeFor(kind: ScopeKind, category: string | null): GuideScope {
  return {
    kind: "playlist",
    category: kind === "category" ? category : null,
    region: null,
    country: null,
    favoritesOnly: kind === "favorites",
    query: null,
  };
}

export function PlayerGuide({
  profileId,
  sourceId,
  media,
  onPlay,
  onError,
  onClose,
}: {
  profileId: string;
  sourceId: number;
  /// The live channel playing.
  media: PlayMedia;
  onPlay: (media: PlayMedia) => void;
  onError: (message: string) => void;
  onClose: () => void;
}) {
  const category = media.category ?? null;
  const [scopeKind, setScopeKind] = useState<ScopeKind>(category ? "category" : "all");
  const scope = useMemo(() => scopeFor(scopeKind, category), [scopeKind, category]);

  const minute = useMinute();
  const nowSec = minute * 60;
  const halfHour = Math.floor(nowSec / 1800);
  // As in the Live section: the window moves on the half hour only.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const window = useMemo(() => guideWindow(nowSec), [halfHour]);

  // Guide rows are keyed by a channel's representative id; the player plays
  // one of its variants.
  const playing = useQuery({
    queryKey: ["playerGuide", profileId, "channel", media.id] as const,
    queryFn: () =>
      invoke<LiveChannelSummary | null>("get_live_channel", { profileId, channelId: media.id }),
    staleTime: 5 * 60_000,
  });
  const playingId = playing.data?.representativeId ?? media.id;

  const query = useGuideChannels(profileId, sourceId, scope);
  const channels = useMemo(() => query.data?.pages.flat() ?? [], [query.data]);
  const [range, setRange] = useState<[number, number]>([0, -1]);
  const onVisibleRows = useCallback(
    (first: number, last: number) =>
      setRange((prev) => (prev[0] === first && prev[1] === last ? prev : [first, last])),
    []
  );
  // The viewer's choice, else (once the playing channel is known) the playing
  // channel when it is in the loaded rows, else the first row. The grid
  // reveals that row once and the viewer's own moves take over from there.
  const [chosenId, setChosenId] = useState<number | null>(null);
  const playingLoaded = channels.some((c) => c.id === playingId);
  const startId =
    playing.isPending || channels.length === 0 ? null : playingLoaded ? playingId : channels[0].id;
  const selectedId = chosenId ?? startId;
  const selectedIndex = channels.findIndex((c) => c.id === selectedId);
  const { programs, failed } = useGuidePrograms(
    profileId,
    channels,
    range[0],
    range[1],
    window,
    selectedIndex
  );
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = query;
  const onLoadMore = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  const { ref: focusRef, restoreFocus } = usePlayerOverlayFocus<HTMLDivElement>();
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const setSheet = useCallback(
    (el: HTMLDivElement | null) => {
      sheetRef.current = el;
      focusRef(el);
    },
    [focusRef]
  );
  // Keys reach the guide (and Escape closes it) before the playing channel's
  // row has loaded and taken focus.
  useEffect(() => sheetRef.current?.focus({ preventScroll: true }), []);

  // A switch belongs to the sheet that started it: one at a time, and its
  // result is dropped once the sheet closes or another channel plays.
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const switching = useRef(false);
  const close = useCallback(() => {
    restoreFocus();
    onClose();
  }, [restoreFocus, onClose]);
  const onSelect = useCallback((c: Channel) => setChosenId(c.id), []);
  const onPlayChannel = useCallback(
    (c: Channel) => {
      // Until the playing channel is known, a row could be it under another id.
      if (playing.isPending) return;
      if (c.id === playingId) {
        close();
        return;
      }
      if (switching.current) return;
      switching.current = true;
      invoke<LiveChannelSummary | null>("get_live_channel", { profileId, channelId: c.id })
        .then((summary) => {
          if (!summary) throw new Error("channel not found");
          return resolveLiveChannelMedia(profileId, summary);
        })
        .then((target) => {
          if (!alive.current) return;
          restoreFocus();
          onPlay(target);
        })
        .catch(() => {
          if (alive.current) onError(GUIDE_SWITCH_ERROR);
        })
        .finally(() => {
          switching.current = false;
        });
    },
    [playing.isPending, playingId, profileId, close, restoreFocus, onPlay, onError]
  );

  const scopes: { kind: ScopeKind; label: string }[] = [
    ...(category ? [{ kind: "category" as const, label: category }] : []),
    { kind: "favorites", label: "Favourites" },
    { kind: "all", label: "All channels" },
  ];

  return (
    <div
      ref={setSheet}
      data-controls
      role="dialog"
      aria-label="Guide"
      tabIndex={-1}
      className="nova-glass absolute inset-x-0 bottom-0 z-40 flex h-[min(58%,440px)] min-h-[260px] flex-col rounded-t-2xl border-t border-white/10 text-white shadow-2xl focus:outline-none nova-fade-in"
      onPointerDown={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      // Scrolling the guide is not the player's wheel volume or seek.
      onWheel={(e) => e.stopPropagation()}
    >
      <div className="flex shrink-0 items-center gap-3 px-4 py-2.5">
        <h2 className="font-display text-base font-medium">Guide</h2>
        <div
          role="group"
          aria-label="Channels shown"
          className="flex min-w-0 gap-1.5 overflow-x-auto"
        >
          {scopes.map((s) => (
            <button
              key={s.kind}
              type="button"
              aria-pressed={scopeKind === s.kind}
              onClick={() => {
                setScopeKind(s.kind);
                setChosenId(null);
              }}
              className={cn(
                "shrink-0 truncate rounded-full px-3 py-1 text-xs font-medium transition-colors",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                scopeKind === s.kind
                  ? "bg-white text-black"
                  : "bg-white/10 text-white/80 hover:bg-white/15"
              )}
            >
              {s.label}
            </button>
          ))}
        </div>
        <span className="ml-auto hidden text-xs text-white/50 sm:inline">
          Enter to watch · G or Esc to close
        </span>
        <button
          type="button"
          aria-label="Close guide"
          onClick={close}
          className="rounded p-1 transition-colors hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="h-4 w-4" aria-hidden />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-hidden border-t border-white/[0.06] bg-[#0a0a0c]/90">
        {query.isLoading ? (
          <div className="nova-shimmer h-full bg-white/[0.03]" />
        ) : query.isError && channels.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-white/60">
            <p>Couldn’t load the channels.</p>
            <button
              type="button"
              onClick={() => void query.refetch()}
              className="rounded-md bg-white/10 px-3 py-1.5 text-xs font-medium hover:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Retry
            </button>
          </div>
        ) : channels.length === 0 ? (
          <p className="flex h-full items-center justify-center text-sm text-white/60">
            {scopeKind === "favorites" ? "No favourite channels yet." : "No channels here."}
          </p>
        ) : (
          <GuideGrid
            key={scopeKind}
            channels={channels}
            programs={programs}
            failed={failed}
            window={window}
            nowSec={nowSec}
            selectedId={selectedId}
            onSelect={onSelect}
            onPlay={onPlayChannel}
            onVisibleRows={onVisibleRows}
            hasMore={!!hasNextPage}
            onLoadMore={onLoadMore}
            revealSelected
          />
        )}
      </div>
    </div>
  );
}
