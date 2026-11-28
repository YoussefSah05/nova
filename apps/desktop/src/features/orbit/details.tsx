//! Details of the focused Orbit entry, per content kind:
//! - Movies (cinema corridor): year, runtime, certification, genres, version
//!   badges, rating, synopsis; Play or Resume, My List, Trailer, Details.
//! - Series (story worlds): years, seasons, status; Resume or Start, My List,
//!   Episodes (opens the in-stage episode browser), Details.
//! - Live (broadcast space): verified LIVE only while a programme is on now,
//!   current and next programmes with progress from their timestamps, local
//!   time zone and guide freshness; Watch live, Favourite, Guide.
//! Facts that need a lookup (certification, trailer, title logo) load only for
//! a title the viewer settled on.

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import { Clapperboard, Info, ListVideo, Play, Rows3 } from "lucide-react";

import type { ContinueWatchingItem, SeriesEpisode } from "@/types";
import { useLibraryActions } from "@/app/libraryActions";
import { usePlayback } from "@/app/playback";
import { useSession } from "@/app/session";
import { useTitleFacts, useSeriesResume } from "@/features/browse/detail/data";
import { formatRuntime } from "@/features/browse/detail/meta";
import { formatGuideTime, programmeProgress, useMinute } from "@/features/browse/guide";
import { titleArtSubject, useTitleArtFor } from "@/features/browse/titleArt";
import { useGuideUpdatedAt } from "@/features/live/data";
import { nowAndLater, timeLeft as programmeLeft } from "@/features/live/timeline";
import { episodeToMedia } from "@/features/player/episodeMedia";
import { formatRelative } from "@/lib/formatRelative";
import { continueMedia, progressPct, timeLeft } from "@/sections/home/homeFeed";
import { onAir, type OrbitEntry } from "./entries";
import { Badge, OrbitDetail, RatingFact } from "./OrbitDetail";
import { useSettled } from "./useSettled";
import type { OrbitDetailContext } from "./OrbitStage";

export interface EntryDetailProps {
  entry: OrbitEntry;
  context: OrbitDetailContext;
  /// Series: open the episode browser.
  onEpisodes?: (entry: OrbitEntry) => void;
  /// Live: show the flat guide.
  onGuide?: () => void;
  /// Shown before the kind in the eyebrow ("Continue watching"…).
  eyebrowPrefix?: string;
}

export function EntryDetail(props: EntryDetailProps) {
  switch (props.entry.kind) {
    case "movie":
      return <MovieDetail {...props} />;
    case "series":
      return <SeriesDetail {...props} />;
    case "live":
      return <LiveDetail {...props} />;
  }
}

/// The settled entry's lookup subject (null while the viewer is moving).
function useSettledSubject(entry: OrbitEntry) {
  const settled = useSettled(entry.key);
  return settled === entry.key ? titleArtSubject(entry.item) : null;
}

function eyebrowText(prefix: string | undefined, kind: string) {
  return prefix ? (
    <>
      {prefix} <span aria-hidden>·</span> {kind}
    </>
  ) : (
    kind
  );
}

function resumeProgress(resume: ContinueWatchingItem | undefined) {
  if (!resume || resume.upNext || resume.positionSec <= 0) return null;
  return { pct: progressPct(resume), label: timeLeft(resume) ?? "In progress" };
}

function MovieDetail({ entry, context, eyebrowPrefix }: EntryDetailProps) {
  const { profile } = useSession();
  const { playItem, playMedia } = usePlayback();
  const { toggleWatchlist } = useLibraryActions();
  const subject = useSettledSubject(entry);
  const facts = useTitleFacts(profile.id, subject).data;
  const art = useTitleArtFor(profile.id, subject);
  const movie = entry.item.movie;
  const runtime = movie?.runtimeMin ?? facts?.runtimeMin ?? null;
  const rating = movie?.rating ?? facts?.rating ?? null;
  const genres = movie?.genres?.length ? movie.genres : facts?.genre ? [facts.genre] : [];
  const resume = entry.resume;
  const progress = resumeProgress(resume);

  return (
    <OrbitDetail
      context={context}
      eyebrow={eyebrowText(eyebrowPrefix, "Movie")}
      title={entry.title}
      logoUrl={art?.logoUrl}
      facts={[
        movie?.year ?? null,
        runtime ? formatRuntime(runtime) : null,
        genres.length ? genres.slice(0, 2).join(", ") : null,
        facts?.certification ? <Badge>{facts.certification}</Badge> : null,
        ...(movie?.badges ?? []).slice(0, 2).map((badge) => <Badge key={badge}>{badge}</Badge>),
        rating ? (
          <RatingFact rating={rating} source={movie?.ratingSource ?? facts?.ratingSource} />
        ) : null,
      ]}
      overview={movie?.overview ?? facts?.plot ?? null}
      note={movie && movie.versionCount > 1 ? `${movie.versionCount} versions available` : null}
      progress={progress}
      primary={{
        label: progress ? "Resume" : "Play",
        icon: <Play size={18} fill="currentColor" aria-hidden />,
        onClick: () =>
          progress && resume ? playMedia(continueMedia(resume)) : void playItem(entry.item),
      }}
      saved={{
        saved: entry.item.isInWatchlist,
        onToggle: () => void toggleWatchlist(entry.item, !entry.item.isInWatchlist),
      }}
      actions={
        <>
          {facts?.trailerUrl && (
            <button
              type="button"
              className="orbit-button"
              onClick={() =>
                void invoke("open_trailer", { url: facts.trailerUrl }).catch(() => undefined)
              }
            >
              <Clapperboard size={18} aria-hidden /> Trailer
            </button>
          )}
          <button type="button" className="orbit-button" onClick={context.open}>
            <Info size={18} aria-hidden /> Details
          </button>
        </>
      }
    />
  );
}

const STATUS: Record<string, string> = {
  "Returning Series": "Still airing",
  "In Production": "In production",
  Ended: "Ended",
  Canceled: "Cancelled",
};

function SeriesDetail({ entry, context, onEpisodes, eyebrowPrefix }: EntryDetailProps) {
  const { profile } = useSession();
  const { playMedia } = usePlayback();
  const { toggleWatchlist } = useLibraryActions();
  const qc = useQueryClient();
  const subject = useSettledSubject(entry);
  const series = entry.item.series;
  const facts = useTitleFacts(profile.id, subject).data;
  const art = useTitleArtFor(profile.id, subject);
  const resumeQuery = useSeriesResume(profile.id, subject && series ? series : EMPTY_SERIES);
  const resume = entry.resume ?? (subject ? (resumeQuery.data ?? undefined) : undefined);
  const [starting, setStarting] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  if (!series) return null;

  const firstYear = series.firstYear ?? facts?.firstYear ?? null;
  const lastYear = series.lastYear ?? facts?.lastYear ?? null;
  const years = firstYear
    ? lastYear && lastYear !== firstYear
      ? `${firstYear}–${lastYear}`
      : String(firstYear)
    : null;
  const seasons = facts?.seasons.filter((s) => s.number > 0).length || series.seasonCount;
  const status = series.status ?? facts?.status ?? null;
  const genres = series.genres?.length ? series.genres : facts?.genre ? [facts.genre] : [];
  const rating = series.rating ?? facts?.rating ?? null;
  const code =
    resume && resume.season !== null && resume.episode !== null
      ? `S${String(resume.season).padStart(2, "0")}E${String(resume.episode).padStart(2, "0")}`
      : null;
  const progress = resumeProgress(resume);

  const start = async () => {
    setFailed(null);
    setStarting(true);
    try {
      const episodes = await qc.fetchQuery({
        queryKey: ["series-episodes", profile.id, series.entityId],
        queryFn: () =>
          invoke<SeriesEpisode[]>("list_series_episodes", {
            profileId: profile.id,
            seriesId: series.entityId,
          }),
        staleTime: 5 * 60 * 1000,
      });
      const first =
        [...episodes]
          .filter((ep) => ep.season > 0 || ep.numbering !== "seasonEpisode")
          .sort((a, b) => a.season - b.season || a.episode - b.episode)[0] ?? episodes[0];
      if (!first) {
        setFailed("This series has no playable episodes yet.");
        return;
      }
      playMedia(episodeToMedia(first, series.posterUrl, series.displayTitle));
    } catch {
      setFailed("Couldn't load the episodes. Check the connection and try again.");
    } finally {
      setStarting(false);
    }
  };

  return (
    <OrbitDetail
      context={context}
      eyebrow={eyebrowText(eyebrowPrefix, "Series")}
      title={entry.title}
      logoUrl={art?.logoUrl}
      facts={[
        years,
        seasons > 0 ? `${seasons} season${seasons === 1 ? "" : "s"}` : null,
        genres.length ? genres.slice(0, 2).join(", ") : null,
        status ? (STATUS[status] ?? status) : null,
        facts?.certification ? <Badge>{facts.certification}</Badge> : null,
        rating ? (
          <RatingFact rating={rating} source={series.ratingSource ?? facts?.ratingSource} />
        ) : null,
      ]}
      overview={series.overview ?? facts?.plot ?? null}
      note={failed ? <span role="alert">{failed}</span> : null}
      progress={progress}
      primary={
        resume
          ? {
              label: resume.upNext ? `Next · ${code ?? "episode"}` : `Resume ${code ?? ""}`.trim(),
              icon: <Play size={18} fill="currentColor" aria-hidden />,
              onClick: () => playMedia(continueMedia(resume)),
            }
          : {
              label: starting ? "Opening…" : "Start watching",
              icon: <Play size={18} fill="currentColor" aria-hidden />,
              onClick: () => void start(),
              busy: starting,
            }
      }
      saved={{
        saved: entry.item.isInWatchlist,
        onToggle: () => void toggleWatchlist(entry.item, !entry.item.isInWatchlist),
      }}
      actions={
        <>
          {onEpisodes && (
            <button type="button" className="orbit-button" onClick={() => onEpisodes(entry)}>
              <ListVideo size={18} aria-hidden /> Episodes
            </button>
          )}
          <button type="button" className="orbit-button" onClick={context.open}>
            <Info size={18} aria-hidden /> Details
          </button>
        </>
      }
    />
  );
}

/// `useSeriesResume` needs a series; this one is never queried (no entity).
const EMPTY_SERIES = {
  seriesTitle: "",
  sourceId: -1,
  category: null,
  episodeCount: 0,
  seasonCount: 0,
  posterUrl: null,
  isFavorite: false,
  isInWatchlist: false,
  addedAt: null,
  canonicalTitle: null,
  backdropUrl: null,
  overview: null,
  displayTitle: "",
  entityId: null,
};

const TIME_ZONE = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "local time";
  } catch {
    return "local time";
  }
})();

function LiveDetail({ entry, context, onGuide, eyebrowPrefix }: EntryDetailProps) {
  const { profile, activeSourceId } = useSession();
  const { playItem } = usePlayback();
  const { toggleFavorite } = useLibraryActions();
  const minute = useMinute();
  const nowSec = minute * 60;
  const updatedAt = useGuideUpdatedAt(profile.id, activeSourceId);
  const channel = entry.item.channel;
  const programs = entry.programs;
  const now = onAir(entry, nowSec);
  const { later } = nowAndLater(programs ?? [], nowSec, 3);
  const bundle = (entry.item.memberCount ?? 0) > 1;
  const pct = now ? programmeProgress(now, nowSec * 1000) : 0;

  const eyebrow = (
    <>
      {eyebrowPrefix && (
        <>
          {eyebrowPrefix} <span aria-hidden>·</span>{" "}
        </>
      )}
      {now ? <span className="is-live">LIVE</span> : null}
      <span>
        {channel?.category ?? "Live TV"}
        {programs !== undefined && !now && (
          <>
            {" "}
            <span aria-hidden>·</span> {programs.length === 0 ? "Schedule unavailable" : "Off air"}
          </>
        )}
      </span>
    </>
  );

  const schedule =
    programs === undefined ? (
      <div className="orbit-schedule" role="status">
        <h3>On now</h3>
        <p className="orbit-schedule-meta">Loading the schedule…</p>
      </div>
    ) : programs.length === 0 ? (
      <div className="orbit-schedule">
        <h3>Schedule</h3>
        <p className="orbit-schedule-now">Schedule unavailable</p>
        <p className="orbit-schedule-meta">This channel has no programme guide.</p>
      </div>
    ) : (
      <div className="orbit-schedule">
        <h3>On now</h3>
        {now ? (
          <>
            <p className="orbit-schedule-now">{now.title}</p>
            <p className="orbit-schedule-meta">
              {formatGuideTime(now.startUtc)}–{formatGuideTime(now.stopUtc)} ·{" "}
              {programmeLeft(now, nowSec)}
            </p>
            <div
              className="orbit-schedule-bar"
              role="progressbar"
              aria-label="Programme progress"
              aria-valuenow={Math.round(pct)}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <span style={{ width: `${pct}%` }} />
            </div>
          </>
        ) : (
          <>
            <p className="orbit-schedule-now">Off air</p>
            <p className="orbit-schedule-meta">Nothing is scheduled right now.</p>
          </>
        )}
        {later.length > 0 && (
          <>
            <h3 className="mt-4">Up next</h3>
            <ol>
              {later.map((program) => (
                <li key={`${program.startUtc}-${program.title}`}>
                  <time dateTime={new Date(program.startUtc * 1000).toISOString()}>
                    {formatGuideTime(program.startUtc)}
                  </time>
                  <p>{program.title}</p>
                </li>
              ))}
            </ol>
          </>
        )}
        <p className="orbit-schedule-foot">
          Times in {TIME_ZONE}
          {updatedAt
            ? ` · Guide updated ${formatRelative(updatedAt)}`
            : updatedAt === null
              ? " · Guide not refreshed yet"
              : ""}
        </p>
      </div>
    );

  return (
    <OrbitDetail
      context={context}
      eyebrow={eyebrow}
      title={now?.title ?? entry.title}
      facts={[
        channel?.category ?? entry.item.subtitle,
        now?.subTitle ?? null,
        now?.category ?? null,
      ]}
      overview={now?.description ?? null}
      primary={
        bundle
          ? { label: "Choose a feed", icon: <Rows3 size={18} aria-hidden />, onClick: context.open }
          : {
              label: "Watch live",
              icon: <Play size={18} fill="currentColor" aria-hidden />,
              onClick: () => void playItem(entry.item),
            }
      }
      saved={
        bundle
          ? null
          : {
              saved: entry.item.isFavorite,
              onToggle: () => void toggleFavorite(entry.item, !entry.item.isFavorite),
              label: entry.item.isFavorite ? "Favourite" : "Add favourite",
            }
      }
      actions={
        onGuide ? (
          <button type="button" className="orbit-button" onClick={onGuide}>
            <Rows3 size={18} aria-hidden /> Guide
          </button>
        ) : null
      }
      extra={schedule}
    />
  );
}
