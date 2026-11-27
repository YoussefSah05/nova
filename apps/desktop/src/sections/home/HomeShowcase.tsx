import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Pause, Play } from "lucide-react";
import { Artwork } from "@/components/Artwork";
import { Button } from "@/components/ui/button";
import { PosterFallback } from "@/features/browse/PosterFallback";
import { tmdbSized } from "@/lib/artwork";
import { useShell } from "@/app/shell";
import { useScreenActive } from "@/lib/screenActive";
import { useReducedMotion } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { ResumeHero } from "./ResumeHero";
import type { ShowcaseSlide } from "./showcase";

export const SHOWCASE_INTERVAL = 9000;

export function HomeShowcase({
  slides,
}: {
  slides: ShowcaseSlide[];
}) {
  const active = useScreenActive();
  const { overlayOpen } = useShell();
  const reduce = useReducedMotion();
  const ref = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [visible, setVisible] = useState(false);
  const [documentVisible, setDocumentVisible] = useState(!document.hidden);
  const index = Math.max(
    0,
    slides.findIndex((slide) => slide.key === selected)
  );
  const slide = slides[index];
  const rotating =
    slides.length > 1 &&
    active &&
    !overlayOpen &&
    visible &&
    documentVisible &&
    !reduce &&
    !paused &&
    !hovered &&
    !focused;

  // Each time rotation (re)starts, the timer starts a full interval: the
  // strip's fill restarts with it.
  const [run, setRun] = useState(0);
  useEffect(() => {
    if (rotating) setRun((n) => n + 1);
  }, [rotating, index]);

  useEffect(() => {
    const changed = () => setDocumentVisible(!document.hidden);
    document.addEventListener("visibilitychange", changed);
    return () => document.removeEventListener("visibilitychange", changed);
  }, []);
  useEffect(() => {
    if (!ref.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), {
      threshold: 0.25,
    });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  const keys = slides.map((item) => item.key).join("|");
  useEffect(() => {
    if (!rotating) return;
    const timer = window.setTimeout(
      () => setSelected(slides[(index + 1) % slides.length].key),
      SHOWCASE_INTERVAL
    );
    return () => window.clearTimeout(timer);
  }, [rotating, index, keys, slides]);

  function select(next: number) {
    setPaused(true);
    setSelected(slides[(next + slides.length) % slides.length].key);
  }

  return (
    <div
      ref={ref}
      role="region"
      aria-roledescription="carousel"
      aria-label="Tonight’s showcase"
      className="relative"
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocusCapture={() => setFocused(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      }}
    >
      <div
        key={slide?.key ?? "empty"}
        className="nova-showcase-enter"
        role="group"
        aria-roledescription="slide"
        aria-label={slide ? `${index + 1} of ${slides.length}: ${slide.title}` : "Welcome"}
      >
        <ResumeHero
          item={slide?.kind === "resume" ? slide.item : null}
          spotlight={slide?.kind === "title" ? slide.item : null}
        />
      </div>
      {slides.length > 1 && (
        <div
          className="absolute inset-x-0 bottom-0 z-10 flex items-end justify-between gap-6 px-[var(--page-gutter)] pb-8"
          aria-label="Showcase controls"
        >
          <div className="flex min-w-0 items-end gap-2.5 overflow-x-auto pb-1 [scrollbar-width:none]">
            {slides.map((item, i) => (
              <StripThumb
                key={item.key}
                slide={item}
                selected={index === i}
                running={rotating && index === i}
                run={run}
                onSelect={() => select(i)}
              />
            ))}
          </div>
          <div className="flex shrink-0 gap-2">
            {!reduce && (
              <Button
                variant="glass"
                size="icon"
                aria-label={paused ? "Start showcase rotation" : "Pause showcase rotation"}
                onClick={() => setPaused((value) => !value)}
              >
                {paused ? <Play /> : <Pause />}
              </Button>
            )}
            <Button
              variant="glass"
              size="icon"
              aria-label="Previous showcase title"
              onClick={() => select(index - 1)}
            >
              <ChevronLeft />
            </Button>
            <Button
              variant="glass"
              size="icon"
              aria-label="Next showcase title"
              onClick={() => select(index + 1)}
            >
              <ChevronRight />
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/// One slide in the preview strip: its artwork, its name, and — on the slide
/// showing — an amber line that fills over the rotation interval and stops
/// whenever rotation stops.
function StripThumb({
  slide,
  selected,
  running,
  run,
  onSelect,
}: {
  slide: ShowcaseSlide;
  selected: boolean;
  running: boolean;
  run: number;
  onSelect: () => void;
}) {
  const src =
    slide.kind === "resume"
      ? slide.item.posterUrl
      : (slide.item.movie?.backdropUrl ?? slide.item.series?.backdropUrl ?? slide.item.posterUrl);
  return (
    <button
      type="button"
      aria-label={`Show ${slide.title}`}
      aria-pressed={selected}
      onClick={onSelect}
      className={cn(
        "group/thumb relative flex w-[148px] shrink-0 flex-col gap-2 rounded-[12px] text-left transition-[opacity,transform] duration-300 ease-[var(--ease-enter)] focus-visible:outline-none",
        selected ? "opacity-100" : "opacity-55 hover:opacity-90 focus-visible:opacity-100"
      )}
    >
      <span
        className={cn(
          "relative block aspect-video w-full overflow-hidden rounded-[10px] bg-white/[0.06] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.1),0_8px_20px_rgba(0,0,0,0.45)] transition-transform duration-300 group-hover/thumb:-translate-y-0.5 motion-reduce:transform-none",
          "group-focus-visible/thumb:ring-2 group-focus-visible/thumb:ring-ring group-focus-visible/thumb:ring-offset-2 group-focus-visible/thumb:ring-offset-black",
          selected && "shadow-[inset_0_0_0_1.5px_rgba(255,255,255,0.7),0_10px_24px_rgba(0,0,0,0.5)]"
        )}
      >
        <Artwork
          src={tmdbSized(src, "w300")}
          alt=""
          loading="lazy"
          decoding="async"
          className="h-full w-full object-cover"
          fallback={<PosterFallback title={slide.title} bare />}
        />
      </span>
      <span className="truncate text-[12px] font-semibold text-white/90">{slide.title}</span>
      <span aria-hidden className="h-[3px] w-full overflow-hidden rounded-full bg-white/[0.16]">
        {selected && (
          <span
            key={`${slide.key}-${run}`}
            className="nova-strip-fill block h-full rounded-full bg-primary"
            style={{
              animationDuration: `${SHOWCASE_INTERVAL}ms`,
              animationPlayState: running ? "running" : "paused",
            }}
          />
        )}
      </span>
    </button>
  );
}
