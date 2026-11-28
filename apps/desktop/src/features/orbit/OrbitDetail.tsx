//! The DOM details of the focused title, in two states:
//! - resting caption (bottom left): kind, title, primary action and My List,
//!   always readable without hover;
//! - full reveal (stable right-hand zone): facts, synopsis, progress and every
//!   action. In compact layouts the full block sits under the artwork.
//! The hidden block is `inert`, so focus order only ever holds what shows.

import { useEffect, useState, type ReactNode } from "react";
import { Check, Plus, Star } from "lucide-react";

import { Artwork } from "@/components/Artwork";
import { cn } from "@/lib/utils";
import type { OrbitDetailContext } from "./OrbitStage";

export interface DetailAction {
  label: string;
  icon?: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  busy?: boolean;
}

export interface OrbitDetailProps {
  context: OrbitDetailContext;
  eyebrow: ReactNode;
  title: string;
  /// TMDB title logo, preferred over typeset text when there is one.
  logoUrl?: string | null;
  facts?: ReactNode[];
  overview?: string | null;
  /// Shown under the synopsis (e.g. why a fact is missing).
  note?: ReactNode;
  progress?: { pct: number; label: string } | null;
  primary: DetailAction | null;
  /// My Universe membership; omitted where it doesn't apply.
  saved?: { saved: boolean; onToggle: () => void; label?: string } | null;
  /// Secondary actions (Trailer, Details, Episodes, Guide…).
  actions?: ReactNode;
  /// Extra block after the actions (the live schedule).
  extra?: ReactNode;
  spoilerSafe?: boolean;
}

/// Typeset long titles in mixed case: wide-tracked capitals only read well
/// for short names.
const LONG_TITLE = 26;

export function OrbitDetail({
  context,
  eyebrow,
  title,
  logoUrl,
  facts = [],
  overview,
  note,
  progress,
  primary,
  saved,
  actions,
  extra,
  spoilerSafe = false,
}: OrbitDetailProps) {
  const [logoBroken, setLogoBroken] = useState(false);
  useEffect(() => setLogoBroken(false), [logoUrl]);
  const titleClass = cn("orbit-title", title.length > LONG_TITLE && "is-long");
  const heading = (level: "h2" | "p") => {
    const Tag = level;
    if (logoUrl && !logoBroken) {
      return (
        <Tag className="m-0">
          <Artwork
            src={logoUrl}
            alt={title}
            className="orbit-logo"
            onLoad={undefined}
            fallback={<span className={titleClass}>{title}</span>}
          />
        </Tag>
      );
    }
    return <Tag className={titleClass}>{title}</Tag>;
  };
  const shownFacts = facts.filter(Boolean);
  const savedButton = (withLabel: boolean) =>
    saved ? (
      <button
        type="button"
        className={cn("orbit-button", !withLabel && "is-icon")}
        onClick={saved.onToggle}
        aria-pressed={saved.saved}
        aria-label={
          withLabel
            ? undefined
            : saved.saved
              ? `Remove ${title} from My List`
              : `Add ${title} to My List`
        }
        title={withLabel ? undefined : saved.saved ? "In My List" : "Add to My List"}
      >
        {saved.saved ? <Check size={18} aria-hidden /> : <Plus size={18} aria-hidden />}
        {withLabel && (saved.label ?? (saved.saved ? "In My List" : "My List"))}
      </button>
    ) : null;
  const primaryButton = primary ? (
    <button
      type="button"
      className="orbit-button is-primary"
      onClick={primary.onClick}
      disabled={primary.disabled || primary.busy}
      aria-busy={primary.busy || undefined}
    >
      {primary.icon}
      {primary.label}
    </button>
  ) : null;

  return (
    <>
      <div className="orbit-rest" inert={context.revealed || context.compact}>
        <p className="orbit-eyebrow">{eyebrow}</p>
        {heading("p")}
        {progress && <Progress {...progress} />}
        <div className="orbit-actions">
          {primaryButton}
          {savedButton(false)}
        </div>
      </div>
      <div
        className="orbit-full"
        inert={!context.revealed && !context.compact}
        role="group"
        aria-label={`${title} details`}
      >
        <p className="orbit-eyebrow">{eyebrow}</p>
        {heading("h2")}
        {shownFacts.length > 0 && (
          <p className="orbit-facts">
            {shownFacts.map((fact, index) => (
              <span key={index}>{fact}</span>
            ))}
          </p>
        )}
        {overview && (
          <p className={cn("orbit-overview", spoilerSafe && "is-spoiler-safe")}>{overview}</p>
        )}
        {note && <p className="orbit-note">{note}</p>}
        {progress && <Progress {...progress} />}
        <div className="orbit-actions">
          {primaryButton}
          {savedButton(true)}
          {actions}
        </div>
        {extra}
      </div>
    </>
  );
}

function Progress({ pct, label }: { pct: number; label: string }) {
  return (
    <div className="orbit-progress">
      <span
        role="progressbar"
        aria-valuenow={Math.round(pct)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label="Watched"
      >
        <span style={{ width: `${pct}%` }} />
      </span>
      <span>{label}</span>
    </div>
  );
}

export function RatingFact({ rating, source }: { rating: number; source?: string | null }) {
  return (
    <span className="orbit-rating" title={source === "tmdb" ? "TMDB rating" : "Provider rating"}>
      <Star size={14} fill="currentColor" aria-hidden /> {rating.toFixed(1)}
      <span className="sr-only"> out of 10</span>
    </span>
  );
}

export function Badge({ children }: { children: ReactNode }) {
  return <span className="orbit-badge">{children}</span>;
}
