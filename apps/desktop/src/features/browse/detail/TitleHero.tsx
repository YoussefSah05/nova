//! The shared detail-page frame for movies and series: a full-bleed backdrop
//! with the artwork's ambient tint, the poster, the title logo, a meta line
//! (years · rating badge · runtime or seasons · score · genre), tagline,
//! overview, the actions, and whatever the page adds below (cast, episodes).

import { useState, type ReactNode } from "react";
import { ArrowLeft } from "@/components/icons";

import { Artwork } from "@/components/Artwork";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { AmbientGlow, useAmbientColor } from "@/lib/ambient";
import { useArtworkSrc } from "@/lib/artwork";
import { motion, useReducedMotion, EASE_ENTER } from "@/lib/motion";
import { TitleLogo } from "../TitleLogo";
import type { MetaLine } from "./meta";

export function TitleHero({
  title,
  posterUrl,
  backdropUrl,
  logoUrl,
  meta,
  audioBanner,
  tagline,
  overview,
  note,
  onBack,
  actions,
  children,
}: {
  title: string;
  posterUrl: string | null | undefined;
  backdropUrl: string | null | undefined;
  logoUrl?: string | null;
  meta: MetaLine;
  audioBanner?: ReactNode;
  tagline?: string | null;
  overview?: string | null;
  /** A short highlighted line, e.g. the next episode's air date. */
  note?: string | null;
  onBack: () => void;
  actions: ReactNode;
  children?: ReactNode;
}) {
  const reduce = useReducedMotion();
  const [backdrop, onBackdropError] = useArtworkSrc(backdropUrl ?? posterUrl);
  const ambient = useAmbientColor(backdrop);
  const [expanded, setExpanded] = useState(false);
  const longOverview = (overview?.length ?? 0) > 180;

  return (
    <div className="relative min-h-screen bg-background text-foreground">
      <div className="absolute inset-x-0 top-0 h-[min(64vh,600px)] overflow-hidden">
        {backdrop ? (
          <motion.img
            src={backdrop}
            alt=""
            onError={onBackdropError}
            decoding="async"
            className="h-full w-full object-cover object-top"
            initial={reduce ? false : { scale: 1.06, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ duration: 0.6, ease: EASE_ENTER }}
          />
        ) : (
          <div className="h-full w-full bg-gradient-to-br from-primary/15 via-card to-background" />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-background via-background/65 to-transparent" />
        <div className="absolute inset-0 bg-gradient-to-r from-background/85 to-transparent" />
      </div>
      <AmbientGlow color={ambient} className="h-[70vh] mix-blend-screen" />

      <motion.div
        className="relative z-10 flex flex-col gap-6 px-[var(--page-gutter)] pb-12 pt-[var(--page-top)]"
        initial={reduce ? false : { y: 16, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        transition={{ duration: 0.4, ease: EASE_ENTER, delay: 0.08 }}
      >
        <Button
          variant="ghost"
          size="sm"
          onClick={onBack}
          className="w-fit gap-2 text-white/70 hover:text-white"
        >
          <ArrowLeft className="h-4 w-4" /> Back
        </Button>

        <div className="mt-[clamp(24px,6vh,72px)] flex items-end gap-6 lg:gap-10">
          <Artwork
            src={posterUrl}
            alt=""
            loading="lazy"
            decoding="async"
            className="hidden aspect-[2/3] w-44 shrink-0 rounded-lg border border-white/15 object-cover shadow-2xl sm:block lg:w-52"
          />
          <div className="min-w-0 max-w-2xl">
            <p className="nova-eyebrow mb-4">In your collection</p>
            <TitleLogo
              title={title}
              logoUrl={logoUrl}
              className="font-display text-3xl font-medium tracking-tight drop-shadow-lg"
            />
            <MetaRow meta={meta} />
            {audioBanner && <div className="mt-3">{audioBanner}</div>}
            {tagline && <p className="mt-2 text-sm italic text-white/60">{tagline}</p>}
            {note && <p className="mt-2 text-xs font-medium text-primary">{note}</p>}
            {overview && (
              <div className="mt-4 max-w-xl">
                <p
                  className={cn(
                    "text-sm leading-6 text-text-secondary select-text",
                    longOverview && !expanded && "line-clamp-4"
                  )}
                >
                  {overview}
                </p>
                {longOverview && (
                  <button
                    type="button"
                    aria-expanded={expanded}
                    onClick={() => setExpanded((value) => !value)}
                    className="mt-2 rounded text-xs font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {expanded ? "Read less" : "Read full synopsis"}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 border-b border-border pb-8 pt-2">
          {actions}
        </div>
        {children}
      </motion.div>
    </div>
  );
}

function MetaRow({ meta }: { meta: MetaLine }) {
  if (!meta.certification && meta.parts.length === 0) return null;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-white/70">
      {meta.certification && (
        <span className="rounded border border-white/35 px-1.5 text-xs font-medium leading-5 text-white/85">
          {meta.certification}
        </span>
      )}
      {meta.parts.map((part, i) => (
        <span key={part} className="flex items-center gap-2">
          {(i > 0 || meta.certification) && <span className="text-muted-foreground">·</span>}
          {part}
        </span>
      ))}
    </div>
  );
}
