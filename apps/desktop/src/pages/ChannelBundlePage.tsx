//! A channel brand's bundle (beIN Sports 1…10, a network's regional feeds):
//! its channels on the same guide as the Live section, with the chosen one
//! beside it, instead of a list of tiles.

import type { BrowseItem } from "@/features/browse/queries";
import { LiveGuide } from "@/features/live/LiveGuide";

export function ChannelBundlePage({ item }: { item: BrowseItem & { groupKey: string } }) {
  return (
    <div className="flex h-screen flex-col gap-5 px-[var(--page-gutter)] pb-6 pt-[var(--page-top)]">
      <header className="flex shrink-0 flex-wrap items-baseline gap-4 border-b border-border pb-5">
        <h1 className="font-display text-[28px] font-medium">{item.title}</h1>
        {item.memberCount && (
          <span className="text-sm text-white/60">{item.memberCount} channels</span>
        )}
      </header>
      <LiveGuide
        scope={{ kind: "bundle", group: item.groupKey }}
        emptyLabel="These channels are no longer in the playlist."
      />
    </div>
  );
}
