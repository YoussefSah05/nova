//! Home's movable focus. Cards and paths are ordinary controls; the depth layer is optional.

import { lazy, Suspense, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Bookmark, Check, Info, Play, Radio, RotateCcw } from "@/components/icons";
import type { ContinueWatchingItem } from "@/types";
import type { BrowseItem } from "@/features/browse/queries";
import { movieToItem, seriesToItem } from "@/features/browse/queries";
import { canonicalMovieQuery, useRelatedTitles } from "@/features/browse/detail/data";
import { useTitleArtFor, titleArtSubject, type TitleArtSubject } from "@/features/browse/titleArt";
import { useChannelGuide, useMinute, programmeProgress } from "@/features/browse/guide";
import { continueEpisodeLabel } from "@/features/browse/continueWatching";
import { TitleLogo } from "@/features/browse/TitleLogo";
import { fallbackGradient } from "@/features/browse/fallbackArt";
import { useArtworkSrc } from "@/lib/artwork";
import { useAmbientColor } from "@/lib/ambient";
import { useEffectsAllowed } from "@/lib/effects";
import { cn } from "@/lib/utils";
import { useScreenActive } from "@/lib/screenActive";
import { TiltSurface } from "@/components/nova/TiltSurface";
import { ShaderBackdrop } from "@/components/nova/ShaderBackdrop";
import { Button } from "@/components/ui/button";
import { Artwork } from "@/components/Artwork";
import { usePlayback } from "@/app/playback";
import { useActivate } from "@/app/useActivate";
import { useLibraryActions } from "@/app/libraryActions";
import { useNavActions } from "@/app/navigation/useNav";
import { continueMedia, progressPct, timeLeft } from "./homeFeed";
import {
  fromCatalog,
  fromResume,
  initialFocus,
  unfinishedWatching,
  uniqueCandidates,
  type FocalItem,
} from "./focalData";
import "./focalAtlas.css";

const FocalDepthScene = lazy(() => import("@/components/nova/FocalDepthScene"));
let flipReady: Promise<typeof import("gsap/Flip").Flip> | null = null;
function loadFlip() {
  flipReady ??= Promise.all([import("gsap"), import("gsap/Flip")]).then(([core, plugin]) => {
    core.gsap.registerPlugin(plugin.Flip);
    return plugin.Flip;
  });
  return flipReady;
}
type Path = "watching" | "air" | "explore";
const PATHS: { id: Path; label: string; note: string }[] = [
  { id: "watching", label: "Keep watching", note: "Pick up where you left off" },
  { id: "air", label: "On air", note: "Your channels, right now" },
  { id: "explore", label: "Explore", note: "A new direction" },
];

interface Props {
  profileId: string;
  sourceId: number;
  watching: ContinueWatchingItem[];
  recentChannels: ContinueWatchingItem[];
  recentTitles: BrowseItem[];
  favoriteChannels: BrowseItem[];
  loading: boolean;
  failed: boolean;
  retry: () => void;
}

function focusSubject(focus: FocalItem | null): TitleArtSubject | null {
  if (!focus) return null;
  if (focus.kind === "catalog") return titleArtSubject(focus.item);
  const { entityId, mediaKind } = focus.item;
  if (!entityId) return null;
  return mediaKind === "vod"
    ? { kind: "movie", entityId }
    : mediaKind === "episode"
      ? { kind: "series", seriesId: entityId }
      : null;
}

function focalBackdrop(
  focus: FocalItem | null,
  enriched: string | null | undefined
): string | null {
  if (!focus) return null;
  if (focus.kind === "resume") return enriched ?? null;
  return enriched ?? focus.item.movie?.backdropUrl ?? focus.item.series?.backdropUrl ?? null;
}

export function FocalAtlas({
  profileId,
  sourceId,
  watching,
  recentChannels,
  recentTitles,
  favoriteChannels,
  loading,
  failed,
  retry,
}: Props) {
  const { switchTo } = useNavActions();
  const activate = useActivate();
  const { playMedia, playItem } = usePlayback();
  const { toggleWatchlistResult } = useLibraryActions();
  const effectsAllowed = useEffectsAllowed();
  const active = useScreenActive();
  const [selected, setSelected] = useState<FocalItem | null>(null);
  const [selectedPath, setPath] = useState<Path | null>(null);
  const path =
    selectedPath ??
    (watching.some(unfinishedWatching) ? "watching" : recentTitles.length ? "explore" : "air");
  const [watchlistOverride, setWatchlistOverride] = useState<Record<string, boolean>>({});
  const flipState = useRef<ReturnType<typeof import("gsap/Flip").Flip.getState> | null>(null);
  const tileRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const moveId = useRef(0);

  const watchingItems = watching
    .filter(unfinishedWatching)
    .sort((a, b) => b.watchedAt - a.watchedAt)
    .map((item) => fromResume(item, item.upNext ? "Up next" : "Continue watching"));
  const onAirItems = [
    ...[...recentChannels]
      .sort((a, b) => b.watchedAt - a.watchedAt)
      .map((item) => fromResume(item, "Recently watched channel")),
    ...favoriteChannels
      .filter(
        (item) =>
          (item.memberCount ?? 1) > 1 ||
          !recentChannels.some((channel) => channel.mediaId === item.id)
      )
      .map((item) => fromCatalog(item, "Favourite channel")),
  ];
  const first = initialFocus(watching, recentTitles, onAirItems);
  const focus = selected ?? first;
  const subject = focusSubject(focus);
  const art = useTitleArtFor(profileId, subject);
  const related = useRelatedTitles(profileId, sourceId, subject).data;
  const relatedItems = [
    ...(related?.collection ?? []).map((item) =>
      fromCatalog(movieToItem(item), related?.collectionName ?? "In the collection")
    ),
    ...(related?.movies ?? []).map((item) =>
      fromCatalog(movieToItem(item), `More like ${focus?.title ?? "this"}`)
    ),
    ...(related?.series ?? []).map((item) =>
      fromCatalog(seriesToItem(item), `More like ${focus?.title ?? "this"}`)
    ),
  ];
  const exploreItems = [
    ...relatedItems,
    ...recentTitles.map((item) => fromCatalog(item, "Recently added")),
  ];
  const lanes: Record<Path, FocalItem[]> = {
    watching: uniqueCandidates(watchingItems, focus),
    air: uniqueCandidates(onAirItems, focus),
    explore: uniqueCandidates(exploreItems, focus),
  };
  const currentLane = lanes[path];
  const imageUrl = focalBackdrop(focus, art?.backdropUrl);
  const [image, imageError] = useArtworkSrc(imageUrl);
  const [poster, posterError] = useArtworkSrc(focus?.item.posterUrl);
  const ambient = useAmbientColor(image ?? poster);
  const guideId =
    focus?.kind === "resume" && focus.item.mediaKind === "live"
      ? focus.item.mediaId
      : focus?.kind === "catalog" &&
          focus.item.kind === "live" &&
          (focus.item.memberCount ?? 1) === 1
        ? focus.item.id
        : null;
  const guide = useChannelGuide(guideId, { profileId });
  useMinute();
  const movieDetail = useQuery({
    subscribed: active,
    ...canonicalMovieQuery(
      profileId,
      focus?.kind === "resume" && focus.item.mediaKind === "vod" ? focus.item.entityId : null
    ),
    enabled: focus?.kind === "resume" && focus.item.mediaKind === "vod" && !!focus.item.entityId,
    staleTime: 5 * 60 * 1000,
  }).data;
  const detailItem =
    focus?.kind === "catalog" && focus.item.kind !== "live"
      ? focus.item
      : focus?.kind === "resume" && movieDetail
        ? movieToItem(movieDetail)
        : null;
  const saved = detailItem
    ? (watchlistOverride[detailItem.key] ?? detailItem.isInWatchlist)
    : false;

  useEffect(() => {
    if (!effectsAllowed || !flipState.current) return;
    const state = flipState.current;
    flipState.current = null;
    let cancelled = false;
    void loadFlip()
      .then((Flip) => {
        if (!cancelled) Flip.from(state, { duration: 0.38, ease: "power3.out", absolute: false });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [focus?.key, path, effectsAllowed]);

  async function choose(item: FocalItem, nextPath?: Path, focusAction = false) {
    const id = ++moveId.current;
    if (effectsAllowed && typeof document !== "undefined") {
      try {
        const Flip = await loadFlip();
        if (id !== moveId.current) return;
        flipState.current = Flip.getState("[data-focal-tile]");
      } catch {
        // Selection remains usable if the optional motion chunk fails to load.
      }
    }
    if (nextPath) setPath(nextPath);
    setSelected(item);
    if (focusAction)
      window.requestAnimationFrame(() =>
        document.querySelector<HTMLButtonElement>("[data-focal-play]")?.focus()
      );
  }

  function changePath(next: Path) {
    const nextItem = lanes[next][0];
    if (nextItem) void choose(nextItem, next);
    else setPath(next);
  }

  function onTileKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      const offset = event.key === "ArrowRight" ? 1 : -1;
      const next = currentLane[(index + offset + currentLane.length) % currentLane.length];
      if (next) tileRefs.current.get(next.key)?.focus();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const offset = event.key === "ArrowDown" ? 1 : -1;
      const next =
        PATHS[(PATHS.findIndex((item) => item.id === path) + offset + PATHS.length) % PATHS.length];
      changePath(next.id);
      window.requestAnimationFrame(() =>
        document.querySelector<HTMLButtonElement>(`[data-focal-path="${next.id}"]`)?.focus()
      );
    }
  }

  function play() {
    if (!focus) return;
    if (focus.kind === "resume") {
      playMedia(continueMedia(focus.item));
      return;
    }
    if (
      focus.item.kind === "series" ||
      (focus.item.kind === "live" && (focus.item.memberCount ?? 1) > 1)
    ) {
      activate(focus.item);
    } else {
      void playItem(focus.item);
    }
  }

  async function save() {
    if (!detailItem) return;
    const next = !saved;
    setWatchlistOverride((value) => ({ ...value, [detailItem.key]: next }));
    const success = await toggleWatchlistResult(detailItem, next);
    if (!success) setWatchlistOverride((value) => ({ ...value, [detailItem.key]: !next }));
  }

  if (loading)
    return (
      <div className="focal-atlas focal-loading" role="status" aria-label="Loading Home">
        <div className="nova-shimmer focal-loading-stage" />
        <div className="nova-shimmer focal-loading-rail" />
      </div>
    );
  if (!focus)
    return (
      <section className="focal-atlas focal-empty" aria-labelledby="focal-empty-title">
        <ShaderBackdrop />
        <div className="focal-empty-content nova-glass">
          <p className="nova-eyebrow">Your Home</p>
          <h1 id="focal-empty-title" className="font-display text-4xl font-medium">
            Your next favourite starts here.
          </h1>
          <p className="text-text-secondary">
            Your source has no titles or channels to show yet. Browse the library, or try loading it
            again.
          </p>
          <div className="flex flex-wrap gap-3">
            <Button onClick={() => switchTo("movies")}>
              Browse films <ArrowRight aria-hidden />
            </Button>
            {failed && (
              <Button variant="glass" onClick={retry}>
                Try again <RotateCcw aria-hidden />
              </Button>
            )}
          </div>
        </div>
      </section>
    );

  const isLive = guideId !== null;
  const progress = focus.kind === "resume" && !isLive ? progressPct(focus.item) : 0;
  const subtitle =
    focus.kind === "resume"
      ? focus.item.mediaKind === "episode"
        ? continueEpisodeLabel(focus.item)
        : focus.item.subtitle
      : focus.item.subtitle;
  const playLabel =
    focus.kind === "resume"
      ? focus.item.upNext
        ? "Play next episode"
        : isLive
          ? "Watch live"
          : "Resume"
      : focus.item.kind === "series"
        ? "Choose episode"
        : focus.item.kind === "live"
          ? (focus.item.memberCount ?? 1) > 1
            ? "Choose channel"
            : "Watch live"
          : "Play film";

  return (
    <main className="focal-atlas" aria-label="Home">
      <div className="focal-heading">
        <span className="nova-eyebrow">NOVA / HOME</span>
        <span className="focal-heading-rule" />
        <span className="text-xs text-text-tertiary">A place to start</span>
      </div>
      <section className="focal-stage" aria-label={`Focused on ${focus.title}`}>
        <div className="focal-stage-art" aria-hidden>
          {image ? (
            <img
              key={image}
              src={image}
              onError={imageError}
              alt=""
              decoding="async"
              fetchPriority="high"
            />
          ) : (
            <>
              <ShaderBackdrop />
              {poster ? (
                <div
                  className={cn(
                    "focal-poster",
                    focus.kind === "catalog" && focus.item.kind === "live" && "is-logo"
                  )}
                >
                  <img src={poster} onError={posterError} alt="" decoding="async" />
                </div>
              ) : (
                <div className="focal-monogram">
                  <span>{Array.from(focus.title)[0]}</span>
                </div>
              )}
            </>
          )}
          {image && effectsAllowed && (
            <Suspense fallback={null}>
              <FocalDepthScene color={ambient} />
            </Suspense>
          )}
          <div className="focal-stage-scrim" />
        </div>
        <div className="focal-stage-content">
          <div className="focal-kicker">
            <span className="focal-kicker-line" />
            <span>{focus.reason}</span>
            {isLive && (
              <span className="focal-live">
                <Radio aria-hidden /> LIVE
              </span>
            )}
          </div>
          <TitleLogo
            title={focus.title}
            logoUrl={art?.logoUrl}
            className="focal-title font-display"
            logoClassName="focal-title-logo"
          />
          {isLive && guide?.now ? (
            <p className="focal-subtitle">Now: {guide.now.title}</p>
          ) : (
            subtitle && <p className="focal-subtitle">{subtitle}</p>
          )}
          {isLive && guide?.next && <p className="focal-next">Next: {guide.next.title}</p>}
          {progress > 0 && (
            <div className="focal-progress" aria-label={`${progress}% watched`}>
              <div className="focal-progress-line">
                <span style={{ width: `${progress}%` }} />
              </div>
              <span>{timeLeft(focus.item as ContinueWatchingItem) ?? `${progress}% watched`}</span>
            </div>
          )}
          {isLive && guide?.now && (
            <div
              className="focal-progress"
              aria-label={`${Math.round(programmeProgress(guide.now))}% of programme elapsed`}
            >
              <div className="focal-progress-line">
                <span style={{ width: `${programmeProgress(guide.now)}%` }} />
              </div>
              <span>
                {new Date(guide.now.stopUtc * 1000).toLocaleTimeString(undefined, {
                  hour: "2-digit",
                  minute: "2-digit",
                })}{" "}
                end
              </span>
            </div>
          )}
          <div className="focal-actions">
            <Button size="lg" onClick={play} data-focal-play data-nav-item>
              <Play aria-hidden />
              {playLabel}
            </Button>
            {detailItem && (
              <Button size="lg" variant="glass" onClick={() => activate(detailItem)} data-nav-item>
                <Info aria-hidden />
                Details
              </Button>
            )}
            {detailItem && (
              <Button
                size="iconLg"
                variant="glass"
                aria-label={
                  saved ? `Remove ${focus.title} from My List` : `Add ${focus.title} to My List`
                }
                aria-pressed={saved}
                onClick={() => void save()}
                data-nav-item
              >
                {saved ? <Check aria-hidden /> : <Bookmark aria-hidden />}
              </Button>
            )}
          </div>
        </div>
        <div className="focal-index" aria-hidden>
          <span>01</span>
          <span className="focal-index-line" />
          <span>FOCUS</span>
        </div>
      </section>
      {failed && (
        <div className="focal-error" role="alert">
          <span>Some Home choices could not load. The available titles are still here.</span>
          <Button variant="ghost" size="sm" onClick={retry}>
            Try again <RotateCcw aria-hidden />
          </Button>
        </div>
      )}
      <section className="focal-choices" aria-label="Choose a direction">
        <div className="focal-choices-header">
          <div>
            <p className="nova-eyebrow">CHOOSE A DIRECTION</p>
            <h2 className="font-display text-[28px] font-medium">Where to next?</h2>
          </div>
          <p>{PATHS.find((item) => item.id === path)?.note}</p>
        </div>
        <div className="focal-paths" role="group" aria-label="Home paths">
          {PATHS.map((item, index) => (
            <button
              key={item.id}
              type="button"
              data-focal-path={item.id}
              data-nav-item
              aria-pressed={path === item.id}
              onClick={() => changePath(item.id)}
              className={cn("focal-path", path === item.id && "is-active")}
            >
              <span className="focal-path-number">0{index + 1}</span>
              <span>{item.label}</span>
              <span className="focal-path-count">
                {
                  new Set(
                    (item.id === "watching"
                      ? watchingItems
                      : item.id === "air"
                        ? onAirItems
                        : exploreItems
                    ).map((choice) => choice.key)
                  ).size
                }
              </span>
            </button>
          ))}
        </div>
        {currentLane.length ? (
          <div
            className="focal-candidates"
            aria-label={`${PATHS.find((item) => item.id === path)?.label} choices`}
          >
            {currentLane.map((item, index) => (
              <TiltSurface key={item.key} className="focal-tilt" amplitude={4}>
                <button
                  ref={(node) => {
                    if (node) tileRefs.current.set(item.key, node);
                    else tileRefs.current.delete(item.key);
                  }}
                  data-focal-tile
                  data-nav-item
                  type="button"
                  className="focal-tile"
                  onClick={(event) => void choose(item, undefined, event.detail === 0)}
                  onKeyDown={(event) => onTileKey(event, index)}
                  aria-label={`Focus ${item.title}`}
                >
                  <span className="focal-tile-art">
                    <Artwork
                      src={item.item.posterUrl}
                      alt=""
                      loading="lazy"
                      fallback={
                        <span
                          className="focal-tile-fallback"
                          style={{ background: fallbackGradient(item.title) }}
                        >
                          {item.title.slice(0, 1)}
                        </span>
                      }
                    />
                  </span>
                  <span className="focal-tile-copy">
                    <span className="focal-tile-reason">{item.reason}</span>
                    <span className="focal-tile-title">{item.title}</span>
                    <span className="focal-tile-subtitle">{item.item.subtitle}</span>
                  </span>
                  <ArrowRight className="focal-tile-arrow" aria-hidden />
                </button>
              </TiltSurface>
            ))}
          </div>
        ) : (
          <div className="focal-lane-empty">
            <p>
              {path === "watching"
                ? watchingItems.length
                  ? "Your current title is in focus."
                  : "Nothing in progress yet."
                : path === "air"
                  ? onAirItems.length
                    ? "Your channel is in focus."
                    : "No recent or favourite channels yet."
                  : exploreItems.length
                    ? "The current title is in focus."
                    : "No related titles available yet."}
            </p>
            <Button
              variant="ghost"
              onClick={() =>
                switchTo(path === "air" ? "live" : path === "watching" ? "library" : "movies")
              }
            >
              Browse {path === "air" ? "channels" : path === "watching" ? "your library" : "films"}
              <ArrowRight aria-hidden />
            </Button>
          </div>
        )}
      </section>
    </main>
  );
}
