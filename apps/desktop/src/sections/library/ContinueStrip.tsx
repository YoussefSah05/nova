//! My Universe — Continue Watching: films and episodes in progress and
//! recently watched channels of this playlist. Resume is the card itself;
//! Remove is a sibling button (keyboard and touch reachable) that hides the
//! title from Continue Watching without forgetting its progress: it comes
//! back once it is watched again.

import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import { Play, Radio, X } from "lucide-react";

import type { ContinueWatchingItem } from "@/types";
import { usePlayback } from "@/app/playback";
import { errorMessage, useSession } from "@/app/session";
import { Artwork } from "@/components/Artwork";
import { browseKeys, useContinueWatching } from "@/features/browse/queries";
import { tmdbSized } from "@/lib/artwork";
import { formatRelative } from "@/lib/formatRelative";
import { continueMedia, progressPct, timeLeft } from "@/sections/home/homeFeed";

const keyOf = (item: ContinueWatchingItem) => `${item.mediaKind}-${item.mediaId}`;

export function ContinueStrip({ profileId, sourceId }: { profileId: string; sourceId: number }) {
  const qc = useQueryClient();
  const { setError } = useSession();
  const { playMedia } = usePlayback();
  const movies = useContinueWatching(profileId, sourceId, "movies");
  const series = useContinueWatching(profileId, sourceId, "series");
  const live = useContinueWatching(profileId, sourceId, "live");
  const [removing, setRemoving] = useState<Set<string>>(new Set());

  const items = useMemo(
    () =>
      [...(movies.data ?? []), ...(series.data ?? []), ...(live.data ?? [])]
        .filter((item) => item.mediaKind === "live" || item.positionSec > 0 || item.upNext)
        .filter((item) => !removing.has(keyOf(item)))
        .sort((a, b) => b.watchedAt - a.watchedAt),
    [movies.data, series.data, live.data, removing]
  );
  const pending = movies.isPending || series.isPending || live.isPending;
  const failed = movies.isError && series.isError && live.isError;

  const remove = async (item: ContinueWatchingItem) => {
    const key = keyOf(item);
    setRemoving((current) => new Set(current).add(key));
    try {
      await invoke("dismiss_continue_watching", {
        profileId,
        mediaKind: item.mediaKind,
        mediaId: item.mediaId,
      });
      await qc.invalidateQueries({ queryKey: browseKeys.continueWatching(profileId) });
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setRemoving((current) => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    }
  };

  return (
    <section aria-labelledby="universe-continue" className="flex flex-col gap-4">
      <div className="flex items-baseline justify-between gap-4">
        <h2 id="universe-continue" className="orbit-heading">
          Continue watching
          {items.length > 0 && <small>{items.length} in progress</small>}
        </h2>
      </div>
      {pending ? (
        <div
          className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4"
          role="status"
          aria-label="Loading"
        >
          {Array.from({ length: 4 }, (_, index) => (
            <div key={index} className="nova-shimmer aspect-video rounded-[14px] bg-white/[0.04]" />
          ))}
        </div>
      ) : failed ? (
        <div role="alert" className="flex items-center gap-3 text-sm text-[var(--nova-muted)]">
          Couldn't load what you were watching.
          <button
            type="button"
            className="orbit-button is-small"
            onClick={() => {
              void movies.refetch();
              void series.refetch();
              void live.refetch();
            }}
          >
            Try again
          </button>
        </div>
      ) : items.length === 0 ? (
        <p className="text-sm text-[var(--nova-muted)]">
          Nothing in progress. Start a film, an episode or a channel and it waits for you here.
        </p>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4" role="list">
          {items.map((item) => (
            <ContinueCard
              key={keyOf(item)}
              item={item}
              onResume={() => playMedia(continueMedia(item))}
              onRemove={() => void remove(item)}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function ContinueCard({
  item,
  onResume,
  onRemove,
}: {
  item: ContinueWatchingItem;
  onResume: () => void;
  onRemove: () => void;
}) {
  const pct = progressPct(item);
  const live = item.mediaKind === "live";
  const label = live
    ? `Watched ${formatRelative(item.watchedAt)}`
    : item.upNext
      ? "Up next"
      : (timeLeft(item) ?? "In progress");
  const episode =
    item.mediaKind === "episode" && item.season !== null && item.episode !== null
      ? `S${String(item.season).padStart(2, "0")}E${String(item.episode).padStart(2, "0")}${item.episodeTitle ? ` · ${item.episodeTitle}` : ""}`
      : item.subtitle;
  return (
    <li className="group relative">
      <button
        type="button"
        onClick={onResume}
        className="relative flex w-full flex-col overflow-hidden rounded-[14px] border border-white/10 bg-[var(--nova-surface)] text-left transition-[border-color,transform] duration-[160ms] hover:border-[rgba(255,193,138,0.6)] active:scale-[0.985] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--nova-focus)]"
        aria-label={`${live ? "Watch" : "Resume"} ${item.title}${episode ? `, ${episode}` : ""}, ${label}`}
        data-nav-item
      >
        <span className="relative block aspect-video w-full bg-[#101219]">
          {live ? (
            <span className="grid h-full w-full place-items-center p-[18%]">
              <Artwork
                src={item.posterUrl}
                alt=""
                className="max-h-full max-w-full object-contain"
                fallback={<Radio className="h-8 w-8 text-[var(--nova-muted)]" aria-hidden />}
              />
            </span>
          ) : (
            <Artwork
              src={tmdbSized(item.posterUrl, "w780")}
              alt=""
              className="h-full w-full object-cover"
            />
          )}
          <span
            className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/10 to-transparent"
            aria-hidden
          />
          <span className="absolute bottom-3 left-3 flex items-center gap-2 text-[13px] font-medium text-[var(--nova-text)]">
            <span className="grid h-8 w-8 place-items-center rounded-full bg-[var(--nova-starlight)] text-[#1a1206]">
              <Play size={14} fill="currentColor" aria-hidden />
            </span>
            {live ? "Watch" : item.upNext ? "Play next" : "Resume"}
          </span>
          {!live && pct > 0 && (
            <span className="absolute inset-x-0 bottom-0 h-[3px] bg-white/15" aria-hidden>
              <span
                className="block h-full bg-[var(--nova-starlight)]"
                style={{ width: `${pct}%` }}
              />
            </span>
          )}
        </span>
        <span className="flex flex-col gap-1 p-4 pr-12">
          <span className="truncate text-[15px] font-medium text-[var(--nova-text)]">
            {item.title}
          </span>
          {episode && (
            <span className="truncate text-[13px] text-[var(--nova-muted)]">{episode}</span>
          )}
          <span className="text-[12px] tabular-nums text-[var(--nova-muted)]">{label}</span>
        </span>
      </button>
      <button
        type="button"
        onClick={onRemove}
        className="absolute bottom-4 right-3 grid h-11 w-11 place-items-center rounded-full text-[var(--nova-muted)] transition-colors hover:bg-white/[0.08] hover:text-[var(--nova-text)] focus-visible:outline-2 focus-visible:outline-[var(--nova-focus)]"
        aria-label={`Remove ${item.title} from Continue watching`}
        title="Remove from Continue watching"
        data-nav-item
      >
        <X size={18} aria-hidden />
      </button>
    </li>
  );
}
