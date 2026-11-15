//! The Stream variant page of the Settings panel: the channel's provider
//! variants, switching on a pick.

import { useQuery } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import type { LiveChannelSummary } from "@/types";
import type { PlayMedia } from "./PlayerModal";
import { PanelOptions } from "./PlayerPanel";

export function LiveVariantOptions({
  profileId,
  media,
  measured,
  onChoose,
  error,
}: {
  profileId: string;
  media: PlayMedia;
  measured: string | null;
  /// Starts the switch; the player owns it (`useLiveVariantSwitch`).
  onChoose: (channel: LiveChannelSummary, variantKey: string) => void;
  error: string | null;
}) {
  const query = useQuery({
    queryKey: ["liveChannel", profileId, media.id],
    queryFn: () =>
      invoke<LiveChannelSummary | null>("get_live_channel", { profileId, channelId: media.id }),
    staleTime: 0,
  });
  const variants = query.data?.variants ?? [];
  return (
    <div>
      <p className="px-3 pb-1 pt-1 text-xs text-white/55">
        Provider-advertised quality{measured ? ` · Playing ${measured}` : ""}
      </p>
      {query.isPending && <p className="px-3 py-2">Loading variants…</p>}
      {query.isError && (
        <button
          type="button"
          className="px-3 py-2 text-left hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => void query.refetch()}
        >
          Could not load variants. Retry
        </button>
      )}
      {variants.length > 0 && (
        <PanelOptions
          label="Stream variants"
          options={variants.map((v) => ({
            key: `${v.variantKey}:${v.channelId}`,
            label: `${v.quality ?? "Quality unknown"}${v.codecs.length ? ` · ${v.codecs.join(" / ")}` : ""}${v.recentlyFailed ? " · Recently failed" : ""}`,
            detail: v.rawName,
            checked: v.channelId === media.id,
          }))}
          onSelect={(key) => {
            const v = variants.find((x) => `${x.variantKey}:${x.channelId}` === key);
            if (v && query.data && v.channelId !== media.id) onChoose(query.data, v.variantKey);
          }}
        />
      )}
      {query.isSuccess && !query.data && (
        <p className="px-3 py-2">This channel is no longer available.</p>
      )}
      {error && (
        <p role="alert" className="px-3 py-2 text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
