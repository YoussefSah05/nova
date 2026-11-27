//! A titled row of cards from a ready list of items (discovery rails: trending
//! in your library, more like this, a collection). Collapses when empty.

import { PosterCard, type PosterCardHandlers } from "./PosterCard";
import type { BrowseItem } from "./queries";

export function ItemRail({
  title,
  items,
  ...handlers
}: { title: string; items: BrowseItem[] } & PosterCardHandlers) {
  if (items.length === 0) return null;
  return (
    <section className="rail-contain flex flex-col gap-4">
      <h3 className="border-b border-border pb-3 font-display text-lg font-medium text-foreground">
        {title}
      </h3>
      <div className="-mx-1 flex snap-x gap-3 overflow-x-auto px-1 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {items.map((item) => (
          <PosterCard key={item.key} item={item} {...handlers} />
        ))}
      </div>
    </section>
  );
}
