//! Turning a live channel from a list into something the player can open,
//! and stepping to the neighbouring channel of the playing one's group.

import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

import type { LiveChannelSummary, LivePlaybackTarget } from "@/types";
import { fetchChannelsInGroup, type BrowseItem } from "@/features/browse/queries";

import type { PlayMedia } from "./playerTypes";
import { neighbour } from "./upNext";

/// Resolve a channel's best variant and describe it for the player.
export async function resolveLiveChannelMedia(
  profileId: string,
  channel: LiveChannelSummary
): Promise<PlayMedia> {
  const target = await invoke<LivePlaybackTarget>("resolve_live_channel", {
    profileId,
    sourceId: channel.sourceId,
    channelKey: channel.key,
    variantKey: null,
  });
  return {
    kind: "live",
    id: target.channelId,
    title: target.channel.title,
    subtitle: target.channel.edition,
    posterUrl: target.channel.logoUrl,
    channelGroup: target.channel.family,
    category: target.channel.category,
    region: target.channel.region,
    liveChannelKey: target.channel.key,
    liveVariantKey: target.variantKey,
  };
}

/// Whether a list entry is the channel playing (any of its variants).
export function isPlayingChannel(item: BrowseItem, channelId: number): boolean {
  return item.liveChannel?.variants.some((v) => v.channelId === channelId) ?? item.id === channelId;
}

/// Channel up/down within the playing channel's group. `zap` resolves the
/// neighbour and hands it to `onPlay`; it does nothing with fewer than two
/// channels or while a switch is resolving.
export function useChannelZap({
  profileId,
  sourceId,
  media,
  onPlay,
}: {
  profileId: string;
  sourceId: number | null;
  media: PlayMedia;
  onPlay?: (media: PlayMedia) => void;
}): { zap: (dir: -1 | 1) => void; available: boolean } {
  const [channels, setChannels] = useState<BrowseItem[]>([]);
  const group = media.kind === "live" ? (media.channelGroup ?? null) : null;
  useEffect(() => {
    setChannels([]);
    if (sourceId == null || !group) return;
    let cancelled = false;
    fetchChannelsInGroup(profileId, sourceId, group)
      .then((list) => !cancelled && setChannels(list))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [profileId, sourceId, group]);

  const busy = useRef(false);
  const latest = useRef({ channels, media, onPlay });
  latest.current = { channels, media, onPlay };
  const zap = useCallback(
    (dir: -1 | 1) => {
      const { channels: list, media: playing, onPlay: play } = latest.current;
      if (busy.current || !play) return;
      const at = list.findIndex((c) => isPlayingChannel(c, playing.id));
      const channel = neighbour(list, at, dir)?.liveChannel;
      if (!channel) return;
      busy.current = true;
      resolveLiveChannelMedia(profileId, channel)
        .then(play)
        .catch(() => undefined)
        .finally(() => {
          busy.current = false;
        });
    },
    [profileId]
  );
  return { zap, available: channels.length > 1 };
}
