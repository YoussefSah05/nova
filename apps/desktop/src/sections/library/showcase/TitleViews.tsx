//! Film and show showcases: a curved banner gallery, and a hero banner over
//! a tilted shelf. Banners use the text-free backdrop with the title logo on
//! top; choosing one selects it, View details opens its page.

import { useEffect, useRef, type CSSProperties } from "react";
import { Info } from "@/components/icons";

import type { BrowseItem } from "@/features/browse/queries";
import { useReducedMotion } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { titleMeta, titleOverview, wrap } from "./model";
import { useSelectedBackdrop, useStepKeys } from "./hooks";
import { SelectedTitle, StepButtons, TitleBanner } from "./parts";
import { Artwork } from "@/components/Artwork";

export interface TitleViewProps {
  items: BrowseItem[];
  active: number;
  onActive: (index: number) => void;
  onOpen: (item: BrowseItem) => void;
  profileId: string;
}

/// Banners within this many steps of the selection are drawn.
const GALLERY_WINDOW = 3;

export function TitleDetail({
  item,
  profileId,
  onOpen,
  steps,
  align = "start",
  overview,
}: {
  item: BrowseItem;
  profileId: string;
  onOpen: (item: BrowseItem) => void;
  steps?: React.ReactNode;
  align?: "start" | "center";
  overview?: boolean;
}) {
  const meta = titleMeta(item);
  const text = overview ? titleOverview(item) : null;
  return (
    <div className={cn("universe-detail", align === "center" && "is-center")} aria-live="polite">
      <SelectedTitle item={item} profileId={profileId} />
      {meta ? <span className="universe-detail-meta">{meta}</span> : null}
      {text ? <p className="universe-detail-text">{text}</p> : null}
      <div className="universe-detail-actions">
        <button type="button" className="orbit-button is-primary" onClick={() => onOpen(item)}>
          <Info size={16} strokeWidth={1.8} aria-hidden />
          View details
        </button>
        {steps}
      </div>
    </div>
  );
}

export function TitleGallery({ items, active, onActive, onOpen, profileId }: TitleViewProps) {
  const onKeyDown = useStepKeys(items.length, active, onActive, () => onOpen(items[active]));
  const current = items[active];
  return (
    <div className="universe-showcase">
      <div
        className="universe-gallery"
        role="listbox"
        aria-label="Saved titles"
        aria-orientation="horizontal"
        aria-activedescendant={`universe-gallery-${active}`}
        tabIndex={0}
        onKeyDown={onKeyDown}
      >
        {items.map((item, index) => {
          const d = index - active;
          const ad = Math.abs(d);
          if (ad > GALLERY_WINDOW) return null;
          const style = {
            "--x": d === 0 ? "0px" : `${Math.sign(d) * (68 + (ad - 1) * 26)}%`,
            "--z": `${-ad * 190}px`,
            "--r": `${Math.max(-58, Math.min(58, -d * 34))}deg`,
            "--o": Math.max(0.25, 1 - ad * 0.22).toFixed(2),
            zIndex: 20 - ad,
          } as CSSProperties;
          return (
            <div
              key={item.key}
              id={`universe-gallery-${index}`}
              role="option"
              aria-selected={d === 0}
              aria-label={item.title}
              className={cn("universe-gallery-card", d === 0 && "is-active")}
              style={style}
              onClick={() => onActive(index)}
              onDoubleClick={() => onOpen(item)}
            >
              <TitleBanner item={item} profileId={profileId} rich={ad <= 1} size="w1280" />
            </div>
          );
        })}
      </div>
      {current ? (
        <TitleDetail
          item={current}
          profileId={profileId}
          onOpen={onOpen}
          align="center"
          steps={
            <StepButtons
              label="title"
              onPrev={() => onActive(wrap(active - 1, items.length))}
              onNext={() => onActive(wrap(active + 1, items.length))}
              disabled={items.length < 2}
            />
          }
        />
      ) : null}
    </div>
  );
}

export function TitleHeroShelf({ items, active, onActive, onOpen, profileId }: TitleViewProps) {
  const shelfRef = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();
  const onKeyDown = useStepKeys(items.length, active, onActive, () => onOpen(items[active]));
  const current = items[active];
  const backdrop = useSelectedBackdrop(current, profileId);
  useEffect(() => {
    const card = shelfRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    card?.scrollIntoView({
      block: "nearest",
      inline: "center",
      behavior: reduce ? "auto" : "smooth",
    });
  }, [active, reduce]);
  if (!current) return null;
  return (
    <div className="universe-showcase is-flush">
      <div className="universe-hero">
        <Artwork
          key={backdrop ?? current.key}
          src={backdrop}
          alt=""
          decoding="async"
          className={cn(
            "universe-hero-art",
            !current.movie?.backdropUrl && !current.series?.backdropUrl && "is-poster"
          )}
          fallback={<span className="universe-banner-empty" aria-hidden />}
        />
        <span className="universe-hero-shade" aria-hidden />
        <TitleDetail item={current} profileId={profileId} onOpen={onOpen} overview />
      </div>
      <div
        ref={shelfRef}
        className="universe-hero-shelf"
        role="listbox"
        aria-label="Saved titles"
        aria-orientation="horizontal"
        aria-activedescendant={`universe-hero-${active}`}
        tabIndex={0}
        onKeyDown={onKeyDown}
      >
        {items.map((item, index) => (
          <div
            key={item.key}
            id={`universe-hero-${index}`}
            role="option"
            aria-selected={index === active}
            aria-label={item.title}
            data-index={index}
            className={cn("universe-hero-card", index === active && "is-active")}
            onClick={() => onActive(index)}
            onDoubleClick={() => onOpen(item)}
          >
            <TitleBanner item={item} profileId={profileId} rich={Math.abs(index - active) <= 4} />
          </div>
        ))}
      </div>
    </div>
  );
}
