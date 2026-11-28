//! The cinema panel under the shrunk video: a live channel strip, the episode
//! browser, or an info card for a film.

import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

import { cn } from "@/lib/utils";
import type { ChannelGroup } from "@/types";
import { fetchChannelsInGroup, type BrowseItem } from "@/features/browse/queries";
import { Artwork } from "@/components/Artwork";
import { ChannelTile as BrandTile } from "@/features/browse/ChannelTile";
import { useChannelGuide } from "@/features/browse/guide";
import { GuideLine } from "@/features/browse/GuideViews";

import { CinemaEpisodeBrowser } from "./CinemaEpisodeBrowser";
import type { PlayMedia } from "./playerTypes";
import { isPlayingChannel, resolveLiveChannelMedia } from "./liveChannelMedia";

// YouTube-style cinema panel below the (shrunk) video. Live shows a channel
// strip for in-player switching; VOD/episodes show an info card. The panel is
// opaque so the non-video area never shows the desktop through the transparent
// window.
export function CinemaPanel({
  media,
  isLive,
  profileId,
  sourceId,
  currentMediaId,
  onSelectMedia,
}: {
  media: PlayMedia;
  isLive: boolean;
  profileId: string;
  sourceId: number | null;
  currentMediaId: number;
  onSelectMedia: (m: PlayMedia) => void;
}) {
  return (
    <div className="h-56 shrink-0 overflow-hidden border-t border-white/10 bg-card">
      {isLive ? (
        <CinemaChannelStrip
          profileId={profileId}
          sourceId={sourceId}
          currentChannelId={currentMediaId}
          group={media.channelGroup}
          category={media.category}
          region={media.region}
          onSelectChannel={onSelectMedia}
        />
      ) : media.kind === "episode" ? (
        <CinemaEpisodeBrowser
          profileId={profileId}
          currentEpisodeId={currentMediaId}
          fallbackPoster={media.posterUrl}
          seriesDisplayTitle={media.title}
          onSelectMedia={onSelectMedia}
        />
      ) : (
        <div className="flex h-full items-center gap-5 px-8">
          <div className="aspect-[2/3] h-40 shrink-0 overflow-hidden rounded-lg bg-neutral-800">
            <Artwork
              src={media.posterUrl}
              alt=""
              className="h-full w-full object-cover"
              loading="lazy"
            />
          </div>
          <div className="min-w-0">
            <p className="text-lg font-semibold text-white">{media.title}</p>
            {media.subtitle && <p className="mt-1 text-sm text-white/55">{media.subtitle}</p>}
          </div>
        </div>
      )}
    </div>
  );
}

/// One tile in a cinema row. `channelId` shows what that channel is airing.
function ChannelTile({
  title,
  logoUrl,
  active,
  onClick,
  profileId,
  channelId,
}: {
  title: string;
  logoUrl: string | null;
  active: boolean;
  onClick: () => void;
  profileId: string;
  channelId?: number;
}) {
  const guide = useChannelGuide(channelId, { profileId, enabled: channelId != null });
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "group flex w-28 flex-shrink-0 flex-col items-center gap-1.5 rounded-lg p-2 text-center transition-colors",
        active ? "text-[var(--og-accent)]" : "text-white/85 hover:text-[var(--og-accent-soft)]"
      )}
      aria-current={active || undefined}
    >
      <div className="aspect-video w-full overflow-hidden rounded-lg shadow-md shadow-black/40">
        <BrandTile logoUrl={logoUrl} title={title} />
      </div>
      <span
        className={cn(
          "line-clamp-2 text-[11px] font-medium",
          active && "underline decoration-[var(--og-accent)] underline-offset-4"
        )}
      >
        {title}
      </span>
      <GuideLine guide={guide} className="w-full text-left" />
    </button>
  );
}

/// Two-layer cinema browser for live: layer 1 = the playing channel's brand
/// bundle; layer 2 = more channels of the same type (preferring the same region).
function CinemaChannelStrip({
  profileId,
  sourceId,
  currentChannelId,
  group,
  category,
  region,
  onSelectChannel,
}: {
  profileId: string;
  sourceId: number | null;
  currentChannelId: number;
  group?: string | null;
  category?: string | null;
  region?: string | null;
  onSelectChannel: (m: PlayMedia) => void;
}) {
  const [bundle, setBundle] = useState<BrowseItem[]>([]);
  const [suggestions, setSuggestions] = useState<ChannelGroup[]>([]);

  // Layer 1 — the brand bundle.
  useEffect(() => {
    if (sourceId == null || !group) {
      setBundle([]);
      return;
    }
    let cancelled = false;
    fetchChannelsInGroup(profileId, sourceId, group)
      .then((c) => !cancelled && setBundle(c))
      .catch(() => !cancelled && setBundle([]));
    return () => {
      cancelled = true;
    };
  }, [profileId, sourceId, group]);

  // Layer 2 — more of the same type, region preferred.
  useEffect(() => {
    if (sourceId == null || !category) {
      setSuggestions([]);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const groups = await invoke<ChannelGroup[]>("list_channel_groups", {
          profileId,
          sourceId,
          limit: 40,
          offset: 0,
          filters: { category, region: region ?? null },
        });
        if (!cancelled) setSuggestions(groups.filter((g) => g.group !== group));
      } catch {
        if (!cancelled) setSuggestions([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [profileId, sourceId, category, region, group]);

  const hasBundle = bundle.length > 1;
  return (
    <div className="flex h-full flex-col gap-3 overflow-y-auto px-6 py-3">
      {hasBundle && (
        <div className="flex flex-col gap-1.5">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            More from this group
          </p>
          <div className="-mx-1 flex gap-3 overflow-x-auto px-1 [scrollbar-width:thin]">
            {bundle.map((c) => (
              <ChannelTile
                profileId={profileId}
                key={c.key}
                title={c.title}
                logoUrl={c.posterUrl}
                channelId={c.id}
                active={isPlayingChannel(c, currentChannelId)}
                onClick={() => {
                  const channel = c.liveChannel;
                  if (!channel) return;
                  resolveLiveChannelMedia(profileId, channel)
                    .then(onSelectChannel)
                    .catch(() => undefined);
                }}
              />
            ))}
          </div>
        </div>
      )}
      {suggestions.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            {category ? `More ${category}` : "More channels"}
          </p>
          <div className="-mx-1 flex gap-3 overflow-x-auto px-1 [scrollbar-width:thin]">
            {suggestions.map((g) => (
              <ChannelTile
                profileId={profileId}
                key={g.group}
                title={g.title}
                logoUrl={g.logoUrl}
                active={false}
                onClick={() =>
                  onSelectChannel({
                    kind: "live",
                    id: g.representativeId,
                    title: g.title,
                    subtitle: [g.region, g.category].filter(Boolean).join(" / ") || null,
                    posterUrl: g.logoUrl,
                    channelGroup: g.group,
                    category: g.category,
                    region: g.region,
                  })
                }
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
