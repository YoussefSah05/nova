//! A profile on the launch screen: a large avatar tile lit in the profile's
//! own colour, its name, and one line of what it was watching. The tile tilts
//! toward the pointer with a moving glare (`TiltSurface`); keyboard focus lifts
//! it and lights it the same way. In manage mode, edit and delete are separate
//! buttons on the tile.

import type { CSSProperties } from "react";
import { Pencil, Trash2 } from "lucide-react";

import { TiltSurface } from "@/components/nova/TiltSurface";
import { formatRelative } from "@/lib/formatRelative";
import { cn } from "@/lib/utils";
import type { Profile, ProfileOverview } from "@/types";
import { avatarInk, initialsOf } from "./launch";

interface ProfileCardProps {
  profile: Profile;
  overview?: ProfileOverview | null;
  managing?: boolean;
  opening?: boolean;
  dimmed?: boolean;
  onClick: (profile: Profile) => void;
  onEdit?: (profile: Profile) => void;
  onDelete?: (profile: Profile) => void;
  /// Pointer or keyboard focus arrived: the launch light takes this colour.
  onLight?: (profile: Profile | null) => void;
  isDeleting?: boolean;
}

const compact = (n: number) =>
  new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(n);

function libraryLine(overview: ProfileOverview): string {
  if (overview.sourceCount === 0) return "No playlists yet";
  const playlists = `${overview.sourceCount} playlist${overview.sourceCount === 1 ? "" : "s"}`;
  return overview.itemCount > 0
    ? `${compact(overview.itemCount)} titles · ${playlists}`
    : playlists;
}

export function ProfileCard({
  profile,
  overview,
  managing = false,
  opening = false,
  dimmed = false,
  onClick,
  onEdit,
  onDelete,
  onLight,
  isDeleting,
}: ProfileCardProps) {
  const hint = opening
    ? "Opening…"
    : profile.lastUsedAt
      ? `Opened ${formatRelative(profile.lastUsedAt)}`
      : "New profile";
  const color = profile.avatarColor;

  return (
    <div
      inert={dimmed || undefined}
      style={{ "--profile": color } as CSSProperties}
      className={cn(
        "group/profile relative flex w-[184px] flex-col items-center transition-opacity duration-300",
        dimmed && "pointer-events-none opacity-30"
      )}
      onPointerEnter={() => onLight?.(profile)}
      onPointerLeave={() => onLight?.(null)}
      onFocus={() => onLight?.(profile)}
      onBlur={() => onLight?.(null)}
    >
      <button
        type="button"
        aria-busy={opening || undefined}
        aria-label={`${profile.name}${managing ? ", edit" : ""}`}
        onClick={() => (managing ? onEdit?.(profile) : onClick(profile))}
        className="flex w-full flex-col items-center gap-4 rounded-[28px] text-center focus-visible:outline-none"
      >
        <TiltSurface
          amplitude={10}
          radius="32px"
          className={cn(
            "h-[168px] w-[168px] transition-transform duration-300 ease-[var(--ease-enter)]",
            "group-hover/profile:-translate-y-1.5 group-has-[:focus-visible]/profile:-translate-y-1.5 motion-reduce:transform-none",
            opening && "-translate-y-1.5"
          )}
        >
          {/* The profile's own light under the tile. */}
          <span
            aria-hidden
            className={cn(
              "absolute -inset-6 -z-10 rounded-[48px] opacity-0 blur-2xl transition-opacity duration-300",
              "group-hover/profile:opacity-70 group-has-[:focus-visible]/profile:opacity-70",
              opening && "opacity-90"
            )}
            style={{ background: "color-mix(in srgb, var(--profile) 70%, transparent)" }}
          />
          <span
            aria-hidden
            className={cn(
              "relative flex h-full w-full items-center justify-center overflow-hidden rounded-[32px] font-display text-[64px] font-semibold tracking-[-0.04em]",
              "shadow-[inset_0_1px_0_rgba(255,255,255,0.35),inset_0_0_0_1px_rgba(255,255,255,0.12),0_18px_40px_rgba(0,0,0,0.45)]",
              "group-has-[:focus-visible]/profile:ring-2 group-has-[:focus-visible]/profile:ring-white/90 group-has-[:focus-visible]/profile:ring-offset-4 group-has-[:focus-visible]/profile:ring-offset-[var(--color-ink-0)]"
            )}
            style={{
              background: `radial-gradient(120% 90% at 30% 0%, color-mix(in srgb, ${color} 55%, white), ${color} 55%, color-mix(in srgb, ${color} 60%, black))`,
              color: avatarInk(color),
            }}
          >
            {initialsOf(profile.name)}
            {opening && (
              <span className="nova-shimmer absolute inset-x-0 bottom-0 h-1 bg-white/40" />
            )}
          </span>
        </TiltSurface>

        <span className="flex w-full min-w-0 flex-col items-center gap-1">
          <span className="w-full truncate text-[17px] font-semibold text-foreground">
            {profile.name}
          </span>
          <span className="text-[12px] text-text-tertiary">{hint}</span>
        </span>
      </button>

      <div className="mt-2 flex min-h-[36px] w-full flex-col items-center gap-0.5 text-center">
        {overview ? (
          <>
            {overview.lastTitle ? (
              <span className="w-full truncate text-[13px] text-text-secondary">
                <span className="text-text-tertiary">Continue </span>
                <span className="text-[var(--color-amber-300)]">{overview.lastTitle}</span>
              </span>
            ) : (
              <span className="text-[13px] text-text-tertiary">Nothing in progress</span>
            )}
            <span className="text-[11px] text-text-tertiary">{libraryLine(overview)}</span>
          </>
        ) : overview === null ? (
          <span className="text-[12px] text-text-tertiary">Library overview unavailable</span>
        ) : (
          <span className="nova-shimmer mt-1 h-3.5 w-28 rounded bg-white/[0.06]" aria-hidden />
        )}
      </div>

      {managing && (
        <div className="absolute right-0 top-0 flex gap-1.5">
          <button
            type="button"
            aria-label={`Edit ${profile.name}`}
            onClick={() => onEdit?.(profile)}
            className="nova-glass-control relative flex h-9 w-9 items-center justify-center rounded-full text-white transition-transform active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Pencil className="h-4 w-4" strokeWidth={1.5} aria-hidden />
          </button>
          {onDelete && (
            <button
              type="button"
              aria-label={`Delete ${profile.name}`}
              disabled={isDeleting}
              onClick={() => onDelete(profile)}
              className="relative flex h-9 w-9 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--color-live)_85%,black)] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.25)] transition-transform active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
            >
              <Trash2 className="h-4 w-4" strokeWidth={1.5} aria-hidden />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
