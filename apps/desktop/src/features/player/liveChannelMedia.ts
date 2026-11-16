//! Turning a live channel from a list into something the player can open,
//! and stepping to the neighbouring channel of the playing one's group.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

import type { LiveChannelSummary, LivePlaybackTarget } from "@/types";
import { errorMessage } from "@/app/session";
import { fetchChannelsInGroup, type BrowseItem } from "@/features/browse/queries";

import type { PlayMedia } from "./playerTypes";
import { neighbour } from "./upNext";

const EMPTY_CHANNELS: BrowseItem[] = [];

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
  onError,
}: {
  profileId: string;
  sourceId: number | null;
  media: PlayMedia;
  onPlay?: (media: PlayMedia) => void;
  onError?: (message: string) => void;
}): { zap: (dir: -1 | 1) => void; available: boolean } {
  const group = media.kind === "live" ? (media.channelGroup ?? null) : null;
  const listKey = JSON.stringify([profileId, sourceId, group]);
  const contextKey = JSON.stringify([listKey, media.kind, media.id, media.liveVariantKey]);
  const [result, setResult] = useState<{ key: string; channels: BrowseItem[] } | null>(null);
  const channels = result?.key === listKey ? result.channels : EMPTY_CHANNELS;
  const context = useRef({ active: false });
  const busy = useRef(false);
  useLayoutEffect(() => {
    busy.current = false;
    const current = { active: true };
    context.current = current;
    return () => {
      current.active = false;
    };
  }, [contextKey]);
  useEffect(() => {
    if (sourceId == null || !group) return;
    let cancelled = false;
    fetchChannelsInGroup(profileId, sourceId, group)
      .then((list) => !cancelled && setResult({ key: listKey, channels: list }))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [profileId, sourceId, group, listKey]);

  const zap = useCallback(
    (dir: -1 | 1) => {
      if (busy.current || !onPlay || media.kind !== "live") return;
      const at = channels.findIndex((c) => isPlayingChannel(c, media.id));
      const channel = neighbour(channels, at, dir)?.liveChannel;
      if (!channel) return;
      busy.current = true;
      const requestContext = context.current;
      resolveLiveChannelMedia(profileId, channel)
        .then((target) => {
          if (requestContext.active) onPlay(target);
        })
        .catch(() => {
          if (requestContext.active)
            onError?.(
              "Couldn’t switch channels. Try Page Up or Page Down again, or choose a channel in the guide."
            );
        })
        .finally(() => {
          if (requestContext.active) busy.current = false;
        });
    },
    [channels, media, profileId, onPlay, onError]
  );
  return { zap, available: media.kind === "live" && channels.length > 1 };
}

/// Switching the playing channel to another of its variants. It lives as long
/// as the player, not the panel page that asks for it: a result that comes
/// back after a newer pick or after the channel changed is dropped, even if
/// the page was closed meanwhile.
export function useLiveVariantSwitch({
  profileId,
  media,
  onPlay,
  onSwitched,
}: {
  profileId: string;
  media: PlayMedia;
  onPlay?: (media: PlayMedia) => void;
  /// Called once the chosen variant starts.
  onSwitched: () => void;
}): {
  choose: (channel: LiveChannelSummary, variantKey: string) => Promise<void>;
  error: string | null;
} {
  const request = useRef(0);
  const owner = `${profileId}:${media.id}`;
  const current = useRef(owner);
  const latest = useRef({ media, onPlay, onSwitched });
  useLayoutEffect(() => {
    current.current = owner;
    latest.current = { media, onPlay, onSwitched };
  });
  const [error, setError] = useState<{ owner: string; message: string } | null>(null);

  const choose = useCallback(
    async (channel: LiveChannelSummary, variantKey: string) => {
      const play = latest.current.onPlay;
      if (!play) return;
      const sequence = ++request.current;
      const from = current.current;
      setError(null);
      try {
        const target = await invoke<LivePlaybackTarget>("resolve_live_channel", {
          profileId,
          sourceId: channel.sourceId,
          channelKey: channel.key,
          variantKey,
        });
        if (sequence !== request.current || from !== current.current) return;
        play({
          ...latest.current.media,
          id: target.channelId,
          title: target.channel.title,
          subtitle: target.channel.edition,
          channelGroup: target.channel.family,
          liveChannelKey: target.channel.key,
          liveVariantKey: target.variantKey,
        });
        latest.current.onSwitched();
      } catch (e: unknown) {
        if (sequence === request.current && from === current.current)
          setError({ owner: from, message: errorMessage(e) });
      }
    },
    [profileId]
  );
  return { choose, error: error?.owner === owner ? error.message : null };
}
