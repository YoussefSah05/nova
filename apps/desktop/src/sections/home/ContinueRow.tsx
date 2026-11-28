//! Continue watching: the rest of what's in progress, right under the hero
//! and overlapping its floor. Landscape artwork with how far you got and how
//! much is left; one press resumes. Hidden when nothing else is in progress.

import { PlayIcon } from "@/components/icons";

import { Artwork } from "@/components/Artwork";
import { usePlayback } from "@/app/playback";
import { continueEpisodeLabel } from "@/features/browse/continueWatching";
import { PosterFallback } from "@/features/browse/PosterFallback";
import { tmdbSized } from "@/lib/artwork";
import type { ContinueWatchingItem } from "@/types";
import { continueMedia, progressPct, timeLeft } from "./homeFeed";

export function ContinueRow({ items }: { items: ContinueWatchingItem[] }) {
  const { playMedia } = usePlayback();
  if (items.length === 0) return null;
  return (
    <section aria-labelledby="home-continue" className="relative z-10 -mt-8 flex flex-col gap-4">
      <h2 id="home-continue" className="nova-row-title px-[var(--page-gutter)]">
        Continue watching
      </h2>
      <div className="flex gap-4 overflow-x-auto px-[var(--page-gutter)] pb-4 pt-1 [scrollbar-width:none]">
        {items.map((item) => {
          const pct = progressPct(item);
          const left = timeLeft(item);
          const sub = item.mediaKind === "episode" ? continueEpisodeLabel(item) : item.subtitle;
          return (
            <button
              key={`${item.mediaKind}-${item.mediaId}`}
              type="button"
              data-card
              data-nav-item
              onClick={() => playMedia(continueMedia(item))}
              aria-label={`Resume ${item.title}${left ? `, ${left}` : ""}`}
              className="group/cw flex w-[300px] shrink-0 flex-col gap-2.5 rounded-[var(--radius-card)] text-left focus-visible:outline-none"
            >
              <span className="relative block aspect-video w-full overflow-hidden rounded-[var(--radius-card)] bg-white/[0.05] shadow-[var(--shadow-edge),0_12px_28px_rgba(0,0,0,0.45)] transition-transform duration-300 ease-[var(--ease-enter)] group-hover/cw:-translate-y-1 group-focus-visible/cw:-translate-y-1 group-focus-visible/cw:ring-2 group-focus-visible/cw:ring-ring group-focus-visible/cw:ring-offset-2 group-focus-visible/cw:ring-offset-background motion-reduce:transform-none">
                <Artwork
                  src={tmdbSized(item.posterUrl, "w780")}
                  alt=""
                  loading="lazy"
                  decoding="async"
                  className="h-full w-full object-cover transition-[filter] duration-300 group-hover/cw:brightness-110"
                  fallback={<PosterFallback title={item.title} />}
                />
                <span className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/10 to-transparent" />
                <span className="nova-glass-control absolute left-1/2 top-1/2 flex h-12 w-12 -translate-x-1/2 -translate-y-1/2 scale-90 items-center justify-center rounded-full text-white opacity-0 transition-[opacity,transform] duration-200 group-hover/cw:scale-100 group-hover/cw:opacity-100 group-focus-visible/cw:scale-100 group-focus-visible/cw:opacity-100">
                  <PlayIcon className="h-5 w-5 fill-current" strokeWidth={1.5} aria-hidden />
                </span>
                {left && (
                  <span className="absolute bottom-3 right-3 text-[11px] font-semibold tabular-nums text-white/85">
                    {left}
                  </span>
                )}
                {pct > 0 && (
                  <span className="absolute inset-x-3 bottom-2 h-[3px] overflow-hidden rounded-full bg-white/25">
                    <span
                      className="block h-full rounded-full bg-primary"
                      style={{ width: `${pct}%` }}
                    />
                  </span>
                )}
              </span>
              <span className="flex min-w-0 flex-col gap-0.5 px-0.5">
                <span className="truncate text-[14px] font-semibold">{item.title}</span>
                {sub && <span className="truncate text-[12px] text-text-tertiary">{sub}</span>}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
