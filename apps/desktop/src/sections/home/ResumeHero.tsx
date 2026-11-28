//! Home's hero. With something in progress: that title, full bleed, ready to
//! resume (the rest in progress follow in the Continue row). Otherwise a
//! spotlight on a title new in the library.

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CheckIcon, InfoIcon, PlayIcon, PlusIcon } from "@/components/icons";

import type { ContinueWatchingItem } from "@/types";
import { Button } from "@/components/ui/button";
import { AmbientGlow, useAmbientColor } from "@/lib/ambient";
import { useArtworkSrc } from "@/lib/artwork";
import { cn } from "@/lib/utils";
import { continueEpisodeLabel } from "@/features/browse/continueWatching";
import { canonicalMovieQuery } from "@/features/browse/detail/data";
import { movieToItem, type BrowseItem } from "@/features/browse/queries";
import { TitleLogo } from "@/features/browse/TitleLogo";
import { fallbackGradient } from "@/features/browse/fallbackArt";
import { useMinute } from "@/features/browse/guide";
import { useTitleArt, useTitleArtFor } from "@/features/browse/titleArt";
import { useActivate } from "@/app/useActivate";
import { useLibraryActions } from "@/app/libraryActions";
import { usePlayback } from "@/app/playback";
import { useSession } from "@/app/session";
import { clockTime, continueMedia, greeting, progressPct, timeLeft } from "./homeFeed";
import { useScreenActive } from "@/lib/screenActive";
import { useNavActions } from "@/app/navigation/useNav";

function useGreetingLine(name: string): string {
  useMinute();
  const now = new Date();
  const day = now.toLocaleDateString(undefined, { weekday: "long" });
  const time = now.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  return `${greeting(now)}, ${name} · ${day} ${time}`;
}

export function ResumeHero({
  item,
  spotlight,
}: {
  item: ContinueWatchingItem | null;
  spotlight: BrowseItem | null;
}) {
  if (item) return <ResumeFrame item={item} />;
  if (spotlight) return <SpotlightFrame item={spotlight} />;
  return <GreetingOnly />;
}

/// Backdrop, ambient tint and scrims. The image fades in once decoded, over
/// a fixed box, so nothing below it moves.
function HeroBackdrop({ src, title }: { src: string | null | undefined; title: string }) {
  const [usable, onError] = useArtworkSrc(src);
  const ambient = useAmbientColor(usable);
  const [loaded, setLoaded] = useState(false);
  return (
    <div aria-hidden className="absolute inset-0 overflow-hidden">
      {usable ? (
        <img
          src={usable}
          alt=""
          decoding="async"
          fetchPriority="high"
          onLoad={() => setLoaded(true)}
          onError={onError}
          className={cn(
            "h-full w-full object-cover object-top transition-opacity duration-500 ease-[cubic-bezier(0.16,1,0.3,1)]",
            loaded ? "opacity-100" : "opacity-0"
          )}
        />
      ) : (
        <div className="h-full w-full opacity-60" style={{ background: fallbackGradient(title) }} />
      )}
      <AmbientGlow color={ambient} className="h-[80%] mix-blend-screen" />
      {/* Cinematic scrims: a soft left falloff for the title, a deep floor
          that melts into the canvas, and a little shade under the top bar. */}
      <div className="absolute inset-0 bg-[linear-gradient(90deg,rgba(5,5,7,0.92)_0%,rgba(5,5,7,0.55)_35%,rgba(5,5,7,0)_70%)]" />
      <div className="absolute inset-x-0 bottom-0 h-[62%] bg-[linear-gradient(0deg,#050507_0%,rgba(5,5,7,0.85)_22%,rgba(5,5,7,0)_100%)]" />
      <div className="absolute inset-x-0 top-0 h-40 bg-gradient-to-b from-black/45 to-transparent" />
    </div>
  );
}

const FRAME = "nova-home-frame w-full";

function ResumeFrame({ item }: { item: ContinueWatchingItem }) {
  const { profile } = useSession();
  const { playMedia } = usePlayback();
  const activate = useActivate();
  const line = useGreetingLine(profile.name);
  const entityId = item.mediaKind === "vod" ? item.entityId : null;
  const art = useTitleArtFor(profile.id, entityId ? { kind: "movie", entityId } : null);
  // Shares the movie page's cache: "Details" opens it already loaded.
  const { data: detail } = useQuery({
    subscribed: useScreenActive(),
    ...canonicalMovieQuery(profile.id, entityId),
    enabled: entityId !== null,
    staleTime: 5 * 60 * 1000,
  });
  const pct = progressPct(item);
  const left = timeLeft(item);
  const sub = item.mediaKind === "episode" ? continueEpisodeLabel(item) : null;

  return (
    <section aria-label="Continue watching" className={FRAME}>
      <HeroBackdrop src={art?.backdropUrl ?? item.posterUrl} title={item.title} />
      <div className="absolute bottom-[212px] left-[var(--page-gutter)] right-[var(--page-gutter)] flex max-w-[680px] flex-col gap-4">
        <p className="nova-eyebrow text-white/75">{line}</p>
        <TitleLogo
          title={item.title}
          logoUrl={art?.logoUrl}
          as="h1"
          className="nova-hero-title drop-shadow-[0_4px_24px_rgba(0,0,0,0.5)]"
          logoClassName="max-h-36 md:max-h-44 max-w-[min(34rem,90%)] drop-shadow-[0_6px_24px_rgba(0,0,0,0.55)]"
        />
        {sub && <p className="text-[17px] font-medium text-white/85">{sub}</p>}
        {pct > 0 && (
          <div className="flex w-full max-w-[360px] flex-col gap-2">
            <div className="flex justify-between text-[12px] font-medium tabular-nums text-white/75">
              <span>Stopped at {clockTime(item.positionSec)}</span>
              {left && <span>{left}</span>}
            </div>
            <div className="h-[5px] overflow-hidden rounded-full bg-white/[0.2]">
              <div className="h-full rounded-full bg-primary" style={{ width: `${pct}%` }} />
            </div>
          </div>
        )}
        <div className="mt-2 flex items-center gap-3">
          <Button
            data-nav-item
            size="lg"
            onClick={() => playMedia(continueMedia(item))}
            className="gap-2.5"
          >
            <PlayIcon className="h-4 w-4 fill-current" strokeWidth={1.5} aria-hidden />
            {item.upNext ? "Play next episode" : "Resume"}
          </Button>
          {detail && (
            <Button variant="glass" size="lg" onClick={() => activate(movieToItem(detail))}>
              <InfoIcon className="h-4 w-4" strokeWidth={1.5} aria-hidden />
              Details
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}

function SpotlightFrame({ item }: { item: BrowseItem }) {
  const { profile } = useSession();
  const { playItem } = usePlayback();
  const { toggleWatchlist } = useLibraryActions();
  const activate = useActivate();
  const line = useGreetingLine(profile.name);
  const art = useTitleArt(profile.id, item);
  const overview = item.movie?.overview ?? item.series?.overview ?? null;
  const backdrop = item.movie?.backdropUrl ?? item.series?.backdropUrl ?? null;

  return (
    <section aria-label="Spotlight" className={FRAME}>
      <HeroBackdrop src={art?.backdropUrl ?? backdrop ?? item.posterUrl} title={item.title} />
      <div className="absolute bottom-[212px] left-[var(--page-gutter)] right-[var(--page-gutter)] flex max-w-[680px] flex-col gap-4">
        <p className="nova-eyebrow">
          <span className="text-primary">New in your library</span>
          <span className="text-white/60"> · {line}</span>
        </p>
        <TitleLogo
          title={item.title}
          logoUrl={art?.logoUrl}
          as="h1"
          className="nova-hero-title drop-shadow-[0_4px_24px_rgba(0,0,0,0.5)]"
          logoClassName="max-h-36 md:max-h-44 max-w-[min(34rem,90%)] drop-shadow-[0_6px_24px_rgba(0,0,0,0.55)]"
        />
        {item.subtitle && (
          <p className="text-[15px] font-medium text-white/80">
            {item.subtitle.replace(" / ", " · ")}
          </p>
        )}
        {overview && (
          <p className="line-clamp-2 max-w-xl text-[15px] leading-relaxed text-white/75">
            {overview}
          </p>
        )}
        <div className="mt-2 flex items-center gap-3">
          <Button
            size="lg"
            onClick={() => (item.kind === "series" ? activate(item) : void playItem(item))}
            className="gap-2.5"
          >
            <PlayIcon className="h-4 w-4 fill-current" strokeWidth={1.5} aria-hidden />
            {item.kind === "series" ? "Choose episode" : "Play"}
          </Button>
          <Button variant="glass" size="lg" onClick={() => activate(item)}>
            <InfoIcon className="h-4 w-4" strokeWidth={1.5} aria-hidden />
            Details
          </Button>
          <Button
            variant="glass"
            size="iconLg"
            aria-label={
              item.isInWatchlist
                ? `Remove ${item.title} from My List`
                : `Add ${item.title} to My List`
            }
            aria-pressed={item.isInWatchlist}
            onClick={() => void toggleWatchlist(item, !item.isInWatchlist)}
          >
            {item.isInWatchlist ? (
              <CheckIcon strokeWidth={2} aria-hidden />
            ) : (
              <PlusIcon strokeWidth={2} aria-hidden />
            )}
          </Button>
        </div>
      </div>
    </section>
  );
}

function GreetingOnly() {
  const { profile } = useSession();
  const { switchTo } = useNavActions();
  const line = useGreetingLine(profile.name);
  return (
    <section
      aria-label="Welcome"
      className="relative border-b border-border px-[var(--page-gutter)] pb-12 pt-[140px]"
    >
      <p className="nova-eyebrow">{line}</p>
      <h1 className="mt-4 max-w-lg font-display text-3xl font-medium">
        What will you watch tonight?
      </h1>
      <p className="mt-4 max-w-md text-sm leading-relaxed text-text-secondary">
        Explore your films, settle into a series, or see what’s on the air.
      </p>
      <div className="mt-6 flex flex-wrap gap-3">
        <Button onClick={() => switchTo("movies")}>Explore films</Button>
        <Button variant="secondary" onClick={() => switchTo("live")}>
          Watch live TV
        </Button>
      </div>
    </section>
  );
}
