//! The Sphere showcase around the WebGL scene: the selected planet's details,
//! spin and step controls, arrow keys, a loading state while three.js loads,
//! and a designed fallback when this Mac can't draw the scene.

import { Component, lazy, Suspense, useMemo, useState, type ReactNode } from "react";
import { Pause, RotateCw } from "@/components/icons";

import { Artwork } from "@/components/Artwork";
import type { BrowseItem } from "@/features/browse/queries";
import { tmdbSized } from "@/lib/artwork";
import { useReducedMotion } from "@/lib/motion";
import { useScreenActive } from "@/lib/screenActive";
import { ChannelDetail } from "./ChannelViews";
import { titleBackdrop, wrap } from "./model";
import { useSelectedBackdrop, useStepKeys } from "./hooks";
import { StepButtons } from "./parts";
import type { Planet } from "./SphereScene";
import { TitleDetail } from "./TitleViews";

const SphereScene = lazy(() => import("./SphereScene"));

function webglAvailable(): boolean {
  try {
    const c = document.createElement("canvas");
    return Boolean(c.getContext("webgl2") ?? c.getContext("webgl"));
  } catch {
    return false;
  }
}

class SceneBoundary extends Component<
  { fallback: ReactNode; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

export function PlanetSphere({
  kind,
  items,
  active,
  onActive,
  onPrimary,
  onFallback,
  fallbackLabel,
  profileId,
}: {
  kind: "channel" | "title";
  items: BrowseItem[];
  active: number;
  onActive: (index: number) => void;
  onPrimary: (item: BrowseItem) => void;
  onFallback: () => void;
  fallbackLabel: string;
  profileId: string;
}) {
  const reduceMotion = Boolean(useReducedMotion());
  const running = useScreenActive();
  const [paused, setPaused] = useState(false);
  const [failed, setFailed] = useState(() => !webglAvailable());
  const planets = useMemo<Planet[]>(
    () =>
      items.map((item) => ({
        key: item.key,
        label: item.title,
        imageUrl:
          kind === "channel"
            ? item.posterUrl
            : (tmdbSized(titleBackdrop(item), "w780") ?? tmdbSized(item.posterUrl, "w342")),
      })),
    [items, kind]
  );
  const select = (index: number) => {
    setPaused(true);
    onActive(index);
  };
  const onKeyDown = useStepKeys(items.length, active, select, () => onPrimary(items[active]));
  const current = items[active];
  const backdrop = useSelectedBackdrop(kind === "title" ? current : undefined, profileId);

  const fallback = (
    <div className="universe-sphere-fallback" role="status">
      <p className="universe-empty-title">The sphere can't be drawn on this Mac</p>
      <p className="universe-empty-body">
        Its graphics didn't start. Your saved list is all here in another view.
      </p>
      <button type="button" className="orbit-button is-primary" onClick={onFallback}>
        Show {fallbackLabel}
      </button>
    </div>
  );

  const steps = (
    <>
      <button
        type="button"
        className="orbit-button"
        aria-pressed={!paused}
        onClick={() => setPaused((p) => !p)}
        disabled={reduceMotion}
        title={reduceMotion ? "Turning is off while Reduce motion is on" : undefined}
      >
        {paused || reduceMotion ? (
          <RotateCw size={15} strokeWidth={1.7} aria-hidden />
        ) : (
          <Pause size={15} strokeWidth={1.7} aria-hidden />
        )}
        {paused || reduceMotion ? "Spin" : "Pause"}
      </button>
      <StepButtons
        label={kind === "channel" ? "channel" : "title"}
        onPrev={() => select(wrap(active - 1, items.length))}
        onNext={() => select(wrap(active + 1, items.length))}
        disabled={items.length < 2}
      />
    </>
  );

  return (
    <div
      className={kind === "title" ? "universe-sphere is-title" : "universe-sphere"}
      role="group"
      aria-roledescription="sphere"
      aria-label={
        kind === "channel"
          ? "Saved channels as planets. Arrow keys choose a channel, Enter plays it."
          : "Saved titles as planets. Arrow keys choose a title, Enter opens it."
      }
      tabIndex={0}
      onKeyDown={onKeyDown}
    >
      {kind === "title" ? (
        <Artwork
          key={backdrop ?? "none"}
          src={backdrop}
          alt=""
          decoding="async"
          className="universe-sphere-backdrop"
        />
      ) : null}
      <span className="universe-sphere-shade" aria-hidden />
      {failed ? (
        fallback
      ) : (
        <SceneBoundary fallback={fallback}>
          <Suspense
            fallback={
              <div className="universe-sphere-loading" role="status">
                <span className="universe-sphere-spinner" aria-hidden />
                Building your universe…
              </div>
            }
          >
            <SphereScene
              kind={kind}
              planets={planets}
              active={active}
              paused={paused}
              reduceMotion={reduceMotion}
              running={running}
              onSelect={select}
              onFailure={() => setFailed(true)}
            />
          </Suspense>
        </SceneBoundary>
      )}
      {current && !failed ? (
        <div className="universe-sphere-panel">
          {kind === "channel" ? (
            <ChannelDetail item={current} onWatch={onPrimary} steps={steps} />
          ) : (
            <TitleDetail item={current} profileId={profileId} onOpen={onPrimary} steps={steps} />
          )}
        </div>
      ) : null}
    </div>
  );
}
