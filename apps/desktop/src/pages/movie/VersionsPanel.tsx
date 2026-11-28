//! Select a source before choosing its audio track and caption startup mode.

import { memo } from "react";

import type { VariantSummary } from "@/types";
import { cn } from "@/lib/utils";
import { orderVersions, versionReason } from "./versions";

export const VersionsPanel = memo(function VersionsPanel({
  variants,
  preferredLang,
  selectedVariantId,
  onSelect,
}: {
  variants: VariantSummary[];
  preferredLang: string | null;
  selectedVariantId?: string;
  onSelect: (variantId: string) => void;
}) {
  if (variants.length === 0) return null;
  const ordered = orderVersions(variants);
  const playable = variants.filter((v) => v.available).length;
  return (
    <aside
      aria-labelledby="movie-versions"
      className="flex w-full min-w-0 flex-col gap-1.5 rounded-2xl border border-white/[0.08] bg-card p-[18px] shadow-[0_8px_24px_rgba(0,0,0,0.45),inset_0_1px_0_rgba(255,255,255,0.06)]"
    >
      <div className="mx-1.5 mb-1.5 flex items-baseline gap-2">
        <h2 id="movie-versions" className="text-base font-medium">
          Versions
        </h2>
        <span className="text-xs text-white/60">
          {playable} {playable === 1 ? "source" : "sources"} · Nova picks for you
        </span>
      </div>
      {ordered.map((v) => (
        <button
          key={v.variantId}
          type="button"
          disabled={!v.available}
          onClick={() => onSelect(v.variantId)}
          aria-pressed={selectedVariantId === v.variantId}
          aria-label={`Select ${v.sourceName}${v.badges.length ? ` ${v.badges.join(" ")}` : ""}${v.picked ? " (Nova's pick)" : ""}`}
          aria-describedby={`version-why-${v.variantId}`}
          className={cn(
            // Open Geometry: no box. The chosen version is amber text with a
            // star; Nova's pick keeps its amber dot.
            "og-nav-item is-top relative flex min-h-11 flex-col gap-1.5 rounded-md py-2 pl-7 pr-2 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50",
            selectedVariantId === v.variantId
              ? "text-[var(--og-accent)]"
              : "text-white/85 hover:text-[var(--og-ink)]"
          )}
        >
          <span className="flex items-center gap-2">
            <span
              aria-hidden
              className={cn(
                "h-1.5 w-1.5 shrink-0 rounded-full",
                v.picked ? "bg-[var(--og-accent)]" : "bg-white/25"
              )}
            />
            <span className="truncate text-sm font-medium">{v.sourceName}</span>
            {selectedVariantId === v.variantId && (
              <span className="text-xs text-primary">Selected</span>
            )}
            <span className="flex-1" />
            {v.badges.map((b) => (
              <span
                key={b}
                className="text-[11px] font-medium uppercase tracking-[0.16em] text-white/70"
              >
                {b}
              </span>
            ))}
          </span>
          <span
            id={`version-why-${v.variantId}`}
            className="pl-4 text-xs leading-relaxed text-white/60"
          >
            {versionReason(v, preferredLang)}
          </span>
        </button>
      ))}
    </aside>
  );
});
