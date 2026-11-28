//! NOVA Orbit stage: spatial browsing driven by one native scroll position.
//!
//! - Scroll (wheel, trackpad, touch, scrollbar keys) moves the camera along
//!   depth, one title per `STEP_PX`. The committed title changes with
//!   hysteresis and the position snaps gently once input settles.
//! - Hovering the settled title for 180ms, or focusing the stage from the
//!   keyboard, reveals its details: the framing moves left and the details
//!   panel takes the stable right-hand zone. Hover never changes the
//!   committed title; Escape dismisses the reveal.
//! - Click or Enter on the focused title opens its page; it never plays.
//! - WebGL renders when the device allows it, the CSS renderer otherwise, and
//!   only the focused title under reduced motion. Paused while the player is
//!   open or the screen hidden.
//! - The committed title is remembered per route and filter.
//!
//! Titles, facts and actions are DOM (supplied by the section through
//! `renderDetail`), never texture text.

import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ChevronLeft, ChevronRight, LayoutGrid } from "@/components/icons";

import { usePlaying } from "@/app/playback";
import { Artwork } from "@/components/Artwork";
import { placeholderUrl } from "./placeholder";
import { useAmbientColor } from "@/lib/ambient";
import {
  hasWebGL2,
  useLowPower,
  usePrefersReducedMotion,
  usePrefersReducedTransparency,
} from "@/lib/effects";
import { useScreenActive } from "@/lib/screenActive";
import { cn } from "@/lib/utils";
import { rememberKey, rememberedKey } from "./browseMemory";
import { CssOrbit } from "./CssOrbit";
import type { OrbitEntry } from "./entries";
import { createMotion } from "./motion";
import { REVEAL_DELAY_MS, SNAP_IDLE_MS, STEP_PX, commitIndex } from "./pose";
import "./orbit.css";

const OrbitScene = lazy(() => import("./OrbitScene"));

/// Grace for the pointer to travel from the artwork to the details panel.
const REVEAL_GRACE_MS = 320;
/// The committed title is announced once the position has rested this long.
const ANNOUNCE_MS = 450;
/// Ask for the next page this many titles before the end.
const NEAR_END = 6;
/// Below this stage width, details sit under the artwork (compact/mobile).
const COMPACT_WIDTH = 900;
/// Framing: the revealed focus sits at 42% of the width (spec), compact
/// layouts lift the artwork above the inline details.
const FRAMING_REVEALED = { x: -0.08, y: 0 };
const FRAMING_REST = { x: 0, y: 0 };
const FRAMING_COMPACT = { x: 0, y: -0.17 };

export interface OrbitDetailContext {
  index: number;
  count: number;
  /// Details are revealed (hover, focus, touch, compact layout).
  revealed: boolean;
  compact: boolean;
  /// Opens the title's page (Selected).
  open: () => void;
}

export interface OrbitStageProps {
  /// Accessible name: "Movies", "Discover"…
  label: string;
  entries: OrbitEntry[];
  /// Size of the whole catalog when known (the indicator's denominator).
  total?: number;
  /// Where the committed title is remembered (`memoryScope(...)`).
  scope: string;
  /// Filters and view controls, above the stage.
  toolbar?: ReactNode;
  renderDetail: (entry: OrbitEntry, context: OrbitDetailContext) => ReactNode;
  /// Opens the title's page. Returns false when the entry has no page (a
  /// single channel): the stage reveals its details instead of playing.
  onOpen: (entry: OrbitEntry) => boolean | void;
  /// Fetch the next page; called near the end of the loaded titles.
  onNearEnd?: () => void;
  loadingMore?: boolean;
  /// Switch to the flat list/grid view.
  onListView: () => void;
  /// The committed title changed (e.g. to load its neighbours' schedules).
  onActiveChange?: (index: number) => void;
  /// Shown over the stage (the episode browser); details and indicator hide
  /// while it is open.
  overlay?: ReactNode;
}

export function OrbitStage({
  label,
  entries,
  total,
  scope,
  toolbar,
  renderDetail,
  onOpen,
  onNearEnd,
  loadingMore = false,
  onListView,
  onActiveChange,
  overlay,
}: OrbitStageProps) {
  const hold = Boolean(overlay);
  const playing = usePlaying();
  const screenActive = useScreenActive();
  const reducedMotion = usePrefersReducedMotion();
  const reducedTransparency = usePrefersReducedTransparency();
  const lowPower = useLowPower();
  const [webglFailed, setWebglFailed] = useState(false);
  const webgl = hasWebGL2() && !reducedMotion && !reducedTransparency && !lowPower && !webglFailed;

  const section = useRef<HTMLElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const motion = useRef(createMotion());
  const wakeRef = useRef<() => void>(() => undefined);
  const wake = useCallback(() => wakeRef.current(), []);
  const register = useCallback((fn: () => void) => {
    wakeRef.current = fn;
  }, []);

  const [active, setActive] = useState(0);
  const [compact, setCompact] = useState(false);
  const [hoverReveal, setHoverReveal] = useState(false);
  const [focusReveal, setFocusReveal] = useState(false);
  const [touchReveal, setTouchReveal] = useState(false);
  const [scrolling, setScrolling] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const open = useCallback(
    (target: OrbitEntry) => {
      if (onOpen(target) === false) setTouchReveal(true);
    },
    [onOpen]
  );
  const revealed = hold || compact || ((hoverReveal || focusReveal || touchReveal) && !scrolling);

  const count = entries.length;
  const entry = entries[Math.min(active, Math.max(0, count - 1))];
  const tint = useAmbientColor(entry?.artUrl ?? entry?.logoUrl);

  const timers = useRef({ snap: 0, reveal: 0, grace: 0, announce: 0, scroll: 0 });
  const pointerOnFocus = useRef(false);
  const pointerOnPanel = useRef(false);
  const restoring = useRef(true);

  // ── Layout ────────────────────────────────────────────────────────────────
  useLayoutEffect(() => {
    const element = section.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([item]) =>
      setCompact(item.contentRect.width > 0 && item.contentRect.width < COMPACT_WIDTH)
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const state = motion.current;
    state.reveal = revealed;
    state.still = reducedMotion;
    state.framing = compact ? FRAMING_COMPACT : revealed ? FRAMING_REVEALED : FRAMING_REST;
    wake();
  }, [revealed, compact, reducedMotion, wake]);

  // Focus returns to the stage when an overlay closes.
  const hadOverlay = useRef(false);
  useEffect(() => {
    if (hadOverlay.current && !overlay) scroller.current?.focus({ preventScroll: true });
    hadOverlay.current = Boolean(overlay);
  }, [overlay]);

  // ── Position ──────────────────────────────────────────────────────────────
  const scrollToIndex = useCallback(
    (index: number, smooth = true) => {
      const element = scroller.current;
      const next = Math.min(Math.max(0, index), Math.max(0, count - 1));
      if (!element) return;
      const top = next * STEP_PX;
      if (typeof element.scrollTo === "function") {
        element.scrollTo({ top, behavior: smooth && !reducedMotion ? "smooth" : "instant" });
      } else {
        element.scrollTop = top;
      }
      // Environments that don't emit scroll events still commit.
      if (!smooth || reducedMotion || typeof element.scrollTo !== "function") {
        motion.current.target = next;
        motion.current.active = next;
        setActive(next);
        wake();
      }
    },
    [count, reducedMotion, wake]
  );

  // Restore the remembered title once the first titles arrive.
  useLayoutEffect(() => {
    if (!restoring.current || count === 0) return;
    restoring.current = false;
    const key = rememberedKey(scope);
    const index = key
      ? Math.max(
          0,
          entries.findIndex((item) => item.key === key)
        )
      : 0;
    const state = motion.current;
    state.target = index;
    state.current = index;
    state.active = index;
    setActive(index);
    const element = scroller.current;
    if (element) element.scrollTop = index * STEP_PX;
    wake();
  }, [count, entries, scope, wake]);

  // A shrinking list (filter results) never leaves the focus past the end.
  useEffect(() => {
    if (count > 0 && active > count - 1) scrollToIndex(count - 1, false);
  }, [count, active, scrollToIndex]);

  useEffect(() => {
    if (!entry || restoring.current) return;
    rememberKey(scope, entry.key);
    window.clearTimeout(timers.current.announce);
    timers.current.announce = window.setTimeout(() => {
      setAnnouncement(`${entry.title}, ${active + 1} of ${total ?? count}`);
    }, ANNOUNCE_MS);
  }, [entry, active, scope, total, count]);

  useEffect(() => {
    onActiveChange?.(active);
  }, [active, onActiveChange]);

  useEffect(() => {
    if (onNearEnd && count > 0 && active >= count - NEAR_END) onNearEnd();
  }, [active, count, onNearEnd]);

  useEffect(() => {
    const t = timers.current;
    return () => {
      window.clearTimeout(t.snap);
      window.clearTimeout(t.reveal);
      window.clearTimeout(t.grace);
      window.clearTimeout(t.announce);
      window.clearTimeout(t.scroll);
    };
  }, []);

  // Wake the renderer when it may draw again (player closed, screen shown).
  useEffect(() => {
    if (!playing && screenActive) wake();
  }, [playing, screenActive, wake]);

  const onScroll = () => {
    const element = scroller.current;
    if (!element || count === 0) return;
    const state = motion.current;
    const p = Math.min(Math.max(0, element.scrollTop / STEP_PX), count - 1);
    state.target = p;
    state.pointer = { x: 0, y: 0 };
    const next = commitIndex(p, state.active, count);
    if (next !== state.active) {
      state.active = next;
      setActive(next);
      setTouchReveal(false);
    }
    wake();
    if (!scrolling) setScrolling(true);
    window.clearTimeout(timers.current.scroll);
    window.clearTimeout(timers.current.snap);
    timers.current.snap = window.setTimeout(() => {
      setScrolling(false);
      const nearest = Math.round(state.target);
      if (Math.abs(state.target - nearest) > 0.002) scrollToIndex(nearest);
    }, SNAP_IDLE_MS);
  };

  // ── Reveal ────────────────────────────────────────────────────────────────
  const scheduleHide = useCallback(() => {
    window.clearTimeout(timers.current.reveal);
    window.clearTimeout(timers.current.grace);
    timers.current.grace = window.setTimeout(() => {
      if (!pointerOnFocus.current && !pointerOnPanel.current) setHoverReveal(false);
    }, REVEAL_GRACE_MS);
  }, []);

  const onHover = useCallback(
    (index: number | null) => {
      const state = motion.current;
      state.hovered = index;
      wake();
      const onFocus = index !== null && index === state.active;
      pointerOnFocus.current = onFocus;
      if (onFocus) {
        window.clearTimeout(timers.current.grace);
        window.clearTimeout(timers.current.reveal);
        timers.current.reveal = window.setTimeout(() => {
          // Only on a settled title.
          if (Math.abs(state.target - state.active) < 0.05) setHoverReveal(true);
        }, REVEAL_DELAY_MS);
      } else {
        scheduleHide();
      }
    },
    [wake, scheduleHide]
  );

  const lastPointerType = useRef<string>("mouse");
  const onSelect = useCallback(
    (index: number) => {
      const target = entries[index];
      if (!target) return;
      if (index !== motion.current.active) {
        scrollToIndex(index);
        return;
      }
      // Touch: a tap reveals; explicit buttons play or open.
      if (lastPointerType.current === "touch" && !touchReveal && !compact) {
        setTouchReveal(true);
        return;
      }
      open(target);
    },
    [entries, scrollToIndex, open, touchReveal, compact]
  );

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || event.metaKey || event.ctrlKey || event.altKey)
      return;
    const state = motion.current;
    const moves: Record<string, number> = {
      ArrowRight: 1,
      ArrowDown: 1,
      ArrowLeft: -1,
      ArrowUp: -1,
      PageDown: 5,
      PageUp: -5,
    };
    if (event.key in moves) {
      event.preventDefault();
      scrollToIndex(state.active + moves[event.key]);
    } else if (event.key === "Home") {
      event.preventDefault();
      scrollToIndex(0);
    } else if (event.key === "End") {
      event.preventDefault();
      scrollToIndex(count - 1);
    } else if (event.key === "Enter" && entry) {
      event.preventDefault();
      open(entry);
    } else if (event.key === "Escape" && revealed && !compact) {
      event.preventDefault();
      event.stopPropagation();
      setHoverReveal(false);
      setFocusReveal(false);
      setTouchReveal(false);
    }
  };

  const onPanelKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" && revealed && !compact && !hold) {
      event.preventDefault();
      event.stopPropagation();
      setHoverReveal(false);
      setFocusReveal(false);
      setTouchReveal(false);
      scroller.current?.focus({ preventScroll: true });
    }
  };

  const onPointerMove = (event: React.PointerEvent) => {
    lastPointerType.current = event.pointerType;
    if (event.pointerType !== "mouse" || reducedMotion || scrolling) return;
    const rect = event.currentTarget.getBoundingClientRect();
    motion.current.pointer = {
      x: ((event.clientX - rect.left) / rect.width) * 2 - 1,
      y: ((event.clientY - rect.top) / rect.height) * 2 - 1,
    };
    wake();
  };

  const detailContext = useMemo<OrbitDetailContext>(
    () => ({
      index: active,
      count,
      revealed,
      compact,
      open: () => entry && open(entry),
    }),
    [active, count, revealed, compact, entry, open]
  );

  if (!entry) return null;
  const denominator = total ?? count;
  const segments = Math.min(8, denominator);
  const filled = denominator > 1 ? Math.round((active / (denominator - 1)) * (segments - 1)) : 0;

  return (
    <section
      ref={section}
      className={cn(
        "orbit",
        compact && "is-compact",
        revealed && "is-revealed",
        overlay && "has-overlay"
      )}
      aria-label={label}
    >
      <AmbientBackdrop color={tint} />
      {toolbar && <div className="orbit-toolbar">{toolbar}</div>}
      <div
        ref={scroller}
        className="orbit-scroll"
        role="region"
        aria-roledescription="spatial browser"
        aria-label={`${label}: ${entry.title}, ${active + 1} of ${denominator}. Scroll or use the arrow keys to move, Enter to open.`}
        tabIndex={0}
        onScroll={onScroll}
        onKeyDown={onKeyDown}
        onFocus={(event) => {
          if (
            event.target === event.currentTarget &&
            event.currentTarget.matches(":focus-visible")
          ) {
            setFocusReveal(true);
          }
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null))
            setFocusReveal(false);
        }}
        onPointerDown={(event) => {
          lastPointerType.current = event.pointerType;
        }}
      >
        <div
          className="orbit-sticky"
          onPointerMove={onPointerMove}
          onPointerLeave={() => {
            motion.current.pointer = { x: 0, y: 0 };
            wake();
          }}
        >
          <div className="orbit-canvas">
            {webgl ? (
              <Suspense fallback={<StaticFocus entry={entry} />}>
                <OrbitScene
                  entries={entries}
                  motion={motion}
                  active={active}
                  tint={tint}
                  paused={playing || !screenActive}
                  onSelect={onSelect}
                  onHover={onHover}
                  onReady={register}
                  onFailure={() => setWebglFailed(true)}
                />
              </Suspense>
            ) : (
              <CssOrbit
                entries={entries}
                motion={motion}
                active={active}
                still={reducedMotion}
                onSelect={onSelect}
                onHover={onHover}
                register={register}
              />
            )}
          </div>
          <div className="orbit-scrim" aria-hidden />
          <div
            className="orbit-detail"
            onPointerEnter={() => {
              pointerOnPanel.current = true;
              window.clearTimeout(timers.current.grace);
            }}
            onPointerLeave={() => {
              pointerOnPanel.current = false;
              scheduleHide();
            }}
            onFocus={() => setFocusReveal(true)}
            onKeyDown={onPanelKeyDown}
          >
            {renderDetail(entry, detailContext)}
          </div>
          <nav className="orbit-indicator" aria-label={`${label} position`}>
            <button
              type="button"
              className="orbit-round"
              onClick={() => scrollToIndex(active - 1)}
              disabled={active === 0}
              aria-label="Previous title"
            >
              <ChevronLeft size={18} aria-hidden />
            </button>
            <span className="orbit-count">
              <strong>{String(active + 1).padStart(2, "0")}</strong>
              <span> / {denominator.toLocaleString()}</span>
            </span>
            <span className="orbit-segments" aria-hidden>
              {Array.from({ length: segments }, (_, index) => (
                <span key={index} className={cn(index === filled && "is-on")} />
              ))}
            </span>
            <button
              type="button"
              className="orbit-round"
              onClick={() => scrollToIndex(active + 1)}
              disabled={active >= count - 1}
              aria-label={loadingMore && active >= count - 1 ? "Loading more titles" : "Next title"}
            >
              <ChevronRight size={18} aria-hidden />
            </button>
            <button type="button" className="orbit-list-toggle" onClick={onListView}>
              <LayoutGrid size={15} aria-hidden /> List view
            </button>
          </nav>
          <p className="sr-only" aria-live="polite" aria-atomic>
            {announcement}
          </p>
        </div>
        <div style={{ height: Math.max(0, count - 1) * STEP_PX }} aria-hidden />
      </div>
      {overlay}
    </section>
  );
}

/// Artwork-derived ambient colour (Aura), crossfading between titles, under a
/// legibility scrim. Never a competing illustration.
function AmbientBackdrop({ color }: { color: string | null }) {
  const [layers, setLayers] = useState<{ id: number; color: string }[]>([]);
  const seq = useRef(0);
  useEffect(() => {
    if (!color) return;
    setLayers((current) => {
      if (current[current.length - 1]?.color === color) return current;
      seq.current += 1;
      return [...current.slice(-1), { id: seq.current, color }];
    });
  }, [color]);
  return (
    <div className="orbit-aura" aria-hidden>
      {layers.map((layer, index) => (
        <div
          key={layer.id}
          className={cn("orbit-aura-layer", index === layers.length - 1 && "is-current")}
          style={{ "--aura": layer.color } as React.CSSProperties}
        />
      ))}
    </div>
  );
}

function StaticFocus({ entry }: { entry: OrbitEntry }) {
  return (
    <div className={cn("orbit-static", entry.shape === "landscape" && "is-landscape")} aria-hidden>
      <Artwork
        src={entry.artUrl ?? entry.logoUrl}
        alt=""
        fallback={<img src={placeholderUrl(entry)} alt="" />}
      />
    </div>
  );
}
