//! Channel showcases: a tilted porcelain shelf and a ring of coins. Choosing
//! a logo selects it (never tunes in by accident); Watch live plays it.

import { useEffect, useRef, type CSSProperties } from "react";
import { Play } from "@/components/icons";

import type { BrowseItem } from "@/features/browse/queries";
import { useReducedMotion } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { channelCategory, ringStep, wrap } from "./model";
import { useStepKeys, watchLabel } from "./hooks";
import { ChannelPlate, StepButtons } from "./parts";

export interface ChannelViewProps {
  items: BrowseItem[];
  active: number;
  onActive: (index: number) => void;
  onWatch: (item: BrowseItem) => void;
}

export function ChannelDetail({
  item,
  onWatch,
  steps,
  align = "start",
}: {
  item: BrowseItem;
  onWatch: (item: BrowseItem) => void;
  steps?: React.ReactNode;
  align?: "start" | "center";
}) {
  return (
    <div className={cn("universe-detail", align === "center" && "is-center")} aria-live="polite">
      <span className="universe-eyebrow">{channelCategory(item)}</span>
      <h3 className="universe-detail-title">{item.title}</h3>
      {item.channel?.country ? (
        <span className="universe-detail-meta">{item.channel.country}</span>
      ) : null}
      <div className="universe-detail-actions">
        <button type="button" className="orbit-button is-primary" onClick={() => onWatch(item)}>
          <Play size={16} strokeWidth={1.8} aria-hidden />
          {watchLabel(item)}
        </button>
        {steps}
      </div>
    </div>
  );
}

export function ChannelShelf({ items, active, onActive, onWatch }: ChannelViewProps) {
  const rowRef = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();
  const onKeyDown = useStepKeys(items.length, active, onActive, () => onWatch(items[active]));
  useEffect(() => {
    const tile = rowRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    tile?.scrollIntoView({
      block: "nearest",
      inline: "center",
      behavior: reduce ? "auto" : "smooth",
    });
  }, [active, reduce]);
  const current = items[active];
  return (
    <div className="universe-showcase">
      <div
        ref={rowRef}
        className="universe-shelf"
        role="listbox"
        aria-label="Saved channels"
        aria-orientation="horizontal"
        aria-activedescendant={`universe-shelf-${active}`}
        tabIndex={0}
        onKeyDown={onKeyDown}
      >
        {items.map((item, index) => (
          <div
            key={item.key}
            id={`universe-shelf-${index}`}
            role="option"
            aria-selected={index === active}
            aria-label={item.title}
            data-index={index}
            className={cn("universe-shelf-item", index === active && "is-active")}
            onClick={() => onActive(index)}
            onDoubleClick={() => onWatch(item)}
          >
            <ChannelPlate item={item} className="universe-shelf-plate" />
            <span className="universe-shelf-name">{item.title}</span>
          </div>
        ))}
      </div>
      {current ? (
        <ChannelDetail
          item={current}
          onWatch={onWatch}
          steps={
            <StepButtons
              label="channel"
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

/// Coins on a tilted ellipse; the selected one turns to the front.
export function ChannelRing({ items, active, onActive, onWatch }: ChannelViewProps) {
  const onKeyDown = useStepKeys(items.length, active, onActive, () => onWatch(items[active]));
  const n = items.length;
  const current = items[active];
  return (
    <div className="universe-showcase">
      <div
        className="universe-ring"
        role="listbox"
        aria-label="Saved channels"
        aria-activedescendant={`universe-ring-${active}`}
        tabIndex={0}
        onKeyDown={onKeyDown}
      >
        <span className="universe-ring-orbit" aria-hidden />
        <span className="universe-ring-orbit is-outer" aria-hidden />
        {items.map((item, index) => {
          const angle = (ringStep(index, active, n) * Math.PI * 2) / Math.max(n, 1);
          const depth = (Math.cos(angle) + 1) / 2;
          const style = {
            "--x": (Math.sin(angle) * 42).toFixed(2),
            "--y": `${(Math.cos(angle) * 64).toFixed(1)}px`,
            "--s": (0.5 + depth * 0.6).toFixed(3),
            "--o": (0.3 + depth * 0.7).toFixed(2),
            "--b": `${((1 - depth) * 1.6).toFixed(2)}px`,
            zIndex: Math.round(depth * 100),
          } as CSSProperties;
          return (
            <div
              key={item.key}
              id={`universe-ring-${index}`}
              role="option"
              aria-selected={index === active}
              aria-label={item.title}
              className={cn("universe-ring-coin", index === active && "is-active")}
              style={style}
              onClick={() => onActive(index)}
              onDoubleClick={() => onWatch(item)}
            >
              <ChannelPlate item={item} round />
            </div>
          );
        })}
      </div>
      {current ? (
        <ChannelDetail
          item={current}
          onWatch={onWatch}
          align="center"
          steps={
            <StepButtons
              label="channel"
              onPrev={() => onActive(wrap(active - 1, n))}
              onNext={() => onActive(wrap(active + 1, n))}
              disabled={n < 2}
            />
          }
        />
      ) : null}
    </div>
  );
}
