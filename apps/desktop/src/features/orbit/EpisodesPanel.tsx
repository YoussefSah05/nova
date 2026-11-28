//! Series episode browser inside the Orbit stage: a stable landscape still of
//! the selected episode, a DOM season selector and a vertical episode list
//! that scrolls on its own (never moving Orbit). Selecting an episode only
//! updates the details; Play is explicit. The season and episode are
//! remembered per series. Spoiler-safe mode (a profile setting) hides the
//! synopsis and blurs the stills of episodes not watched yet.

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Play } from "lucide-react";

import type { EpisodeView, SeriesSummary } from "@/types";
import { usePlayback } from "@/app/playback";
import { useSession } from "@/app/session";
import { Artwork } from "@/components/Artwork";
import {
  useSeasonEpisodes,
  useSeriesEpisodes,
  useSeriesResume,
} from "@/features/browse/detail/data";
import { episodeProgress, episodeViewLabel, formatRuntime } from "@/features/browse/detail/meta";
import { episodeCode } from "@/features/player/episodeMedia";
import { useProfileSettings } from "@/features/settings/useProfileSettings";
import { tmdbSized } from "@/lib/artwork";
import { cn } from "@/lib/utils";
import { memoryScope, rememberKey, rememberedKey } from "./browseMemory";

export function EpisodesPanel({ series, onClose }: { series: SeriesSummary; onClose: () => void }) {
  const { profile } = useSession();
  const { playMedia } = usePlayback();
  const { settings, setSettings } = useProfileSettings(profile.id);
  const spoilerSafe = settings.spoilerSafe;
  const all = useSeriesEpisodes(profile.id, series);
  const resume = useSeriesResume(profile.id, series).data;
  const scope = memoryScope("episodes", profile.id, series.entityId);
  const remembered = useMemo(() => {
    const value = rememberedKey(scope);
    if (!value) return null;
    const [season, episode] = value.split(":").map(Number);
    return Number.isFinite(season)
      ? { season, episode: Number.isFinite(episode) ? episode : null }
      : null;
  }, [scope]);

  const seasons = useMemo(() => {
    const numbers = new Set((all.data ?? []).map((ep) => ep.season));
    return [...numbers].sort((a, b) => (a === 0 ? 1 : b === 0 ? -1 : a - b));
  }, [all.data]);
  const [season, setSeason] = useState<number | null>(remembered?.season ?? null);
  useEffect(() => {
    if (season !== null && seasons.includes(season)) return;
    if (seasons.length === 0) return;
    const preferred = resume?.season ?? null;
    setSeason(preferred !== null && seasons.includes(preferred) ? preferred : seasons[0]);
  }, [seasons, season, resume?.season]);

  const episodes = useSeasonEpisodes(profile.id, series, season);
  const [selectedId, setSelectedId] = useState<number | null>(remembered?.episode ?? null);
  const list = useMemo(() => episodes.data ?? [], [episodes.data]);
  const selected =
    list.find((ep) => ep.id === selectedId) ??
    list.find((ep) => ep.id === resume?.mediaId) ??
    list.find((ep) => !ep.completed) ??
    list[0] ??
    null;

  useEffect(() => {
    if (season !== null) rememberKey(scope, `${season}:${selected?.id ?? ""}`);
  }, [scope, season, selected?.id]);

  // The panel takes focus on open and gives it back to Orbit on close.
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    root.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus({ preventScroll: true });
  }, []);

  const hidden = (ep: EpisodeView) => spoilerSafe && !ep.completed && ep.positionSec <= 0;
  const play = (ep: EpisodeView) =>
    playMedia({
      kind: "episode",
      id: ep.id,
      title: series.displayTitle,
      subtitle: episodeViewLabel(ep, true),
      posterUrl: ep.stillUrl ?? series.backdropUrl ?? series.posterUrl,
    });
  const still = selected?.stillUrl ?? series.backdropUrl ?? series.posterUrl;
  const progress = selected ? episodeProgress(selected) : 0;

  return (
    <div
      ref={root}
      className="orbit-episodes"
      role="dialog"
      aria-modal="false"
      aria-label={`${series.displayTitle} episodes`}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="orbit-episodes-still">
        <div className={cn("orbit-episodes-frame", selected && hidden(selected) && "is-spoiler")}>
          <Artwork src={tmdbSized(still, "w1280")} alt="" />
        </div>
        {selected ? (
          <div className="mt-6">
            <p className="orbit-eyebrow">
              {series.displayTitle} <span aria-hidden>·</span> {episodeCode(selected) ?? "Episode"}
            </p>
            <h2 className="orbit-title is-long" style={{ fontSize: "clamp(26px, 2.6vw, 38px)" }}>
              {selected.title ?? episodeCode(selected) ?? "Episode"}
            </h2>
            <p className="orbit-facts">
              {selected.runtimeMin ? <span>{formatRuntime(selected.runtimeMin)}</span> : null}
              {selected.airDate ? (
                <span>{new Date(selected.airDate).toLocaleDateString()}</span>
              ) : null}
              {selected.completed ? (
                <span className="is-watched">Watched</span>
              ) : progress > 0 ? (
                <span>{Math.round(progress * 100)}% watched</span>
              ) : null}
            </p>
            {selected.overview && (
              <p className={cn("orbit-overview", hidden(selected) && "is-spoiler-safe")}>
                {hidden(selected)
                  ? "Synopsis hidden until you watch this episode."
                  : selected.overview}
              </p>
            )}
            <div className="orbit-actions">
              <button
                type="button"
                className="orbit-button is-primary"
                onClick={() => play(selected)}
                data-autofocus
              >
                <Play size={18} fill="currentColor" aria-hidden />
                {selected.positionSec > 0 && !selected.completed
                  ? "Resume episode"
                  : "Play episode"}
              </button>
              <button type="button" className="orbit-button" onClick={onClose}>
                <ArrowLeft size={18} aria-hidden /> Back to {series.displayTitle}
              </button>
            </div>
          </div>
        ) : (
          <div className="orbit-actions">
            <button type="button" className="orbit-button" onClick={onClose} data-autofocus>
              <ArrowLeft size={18} aria-hidden /> Back
            </button>
          </div>
        )}
      </div>

      <div className="orbit-episodes-list">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h3 className="orbit-heading">Episodes</h3>
          <label className="orbit-toggle">
            <input
              type="checkbox"
              checked={spoilerSafe}
              onChange={(event) => setSettings({ spoilerSafe: event.target.checked })}
            />
            Spoiler-safe
          </label>
        </div>
        {seasons.length > 1 && (
          <div className="orbit-seasons" role="group" aria-label="Seasons">
            {seasons.map((number) => (
              <button
                key={number}
                type="button"
                className="orbit-season"
                aria-pressed={season === number}
                onClick={() => {
                  setSeason(number);
                  setSelectedId(null);
                }}
              >
                {number === 0 ? "Specials" : `Season ${number}`}
              </button>
            ))}
          </div>
        )}
        <div
          className="orbit-episode-scroll"
          role="list"
          aria-label={season === 0 ? "Specials" : `Season ${season ?? ""}`}
        >
          {all.isPending || (season !== null && episodes.isPending) ? (
            <p className="orbit-note" role="status">
              Loading episodes…
            </p>
          ) : all.isError || episodes.isError ? (
            <div className="orbit-note" role="alert">
              Couldn't load the episodes.{" "}
              <button
                type="button"
                className="underline"
                onClick={() => void (all.isError ? all.refetch() : episodes.refetch())}
              >
                Try again
              </button>
            </div>
          ) : list.length === 0 ? (
            <p className="orbit-note">No episodes are listed for this series yet.</p>
          ) : (
            list.map((ep) => {
              const pct = episodeProgress(ep);
              return (
                <div role="listitem" key={ep.id}>
                  <button
                    type="button"
                    className="orbit-episode"
                    aria-current={selected?.id === ep.id ? "true" : undefined}
                    onClick={() => setSelectedId(ep.id)}
                    onDoubleClick={() => play(ep)}
                  >
                    <span className={cn("orbit-episode-thumb", hidden(ep) && "is-spoiler")}>
                      <Artwork src={tmdbSized(ep.stillUrl ?? series.backdropUrl, "w300")} alt="" />
                      {pct > 0 && (
                        <span>
                          <span style={{ width: `${pct * 100}%` }} />
                        </span>
                      )}
                    </span>
                    <span className="min-w-0">
                      <strong>{episodeViewLabel(ep)}</strong>
                      <small>
                        {ep.runtimeMin ? formatRuntime(ep.runtimeMin) : null}
                        {ep.completed ? (
                          <span className="is-watched">{ep.runtimeMin ? " · " : ""}Watched</span>
                        ) : pct > 0 ? (
                          `${ep.runtimeMin ? " · " : ""}${Math.round(pct * 100)}%`
                        ) : null}
                      </small>
                    </span>
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
