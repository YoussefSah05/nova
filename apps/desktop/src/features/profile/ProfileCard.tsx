//! A profile on the launch screen: a lit world in the profile's own colour,
//! its name, when it was last opened and one line of what it was watching.
//! Hover or keyboard focus gives it Gravity (lift, starlight rim, its light on
//! the floor) while the other worlds recede. In manage mode, edit and delete
//! are separate buttons beside the world, never nested in it.

import type { CSSProperties } from "react";
import { Pencil, Trash2 } from "@/components/icons";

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
  /// Pointer or keyboard focus arrived: the launch Aura takes this colour.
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

  return (
    <div
      inert={dimmed || undefined}
      style={{ "--world": profile.avatarColor } as CSSProperties}
      className={cn("launch-world", dimmed && "is-dimmed", opening && "is-opening")}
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
        className="launch-world-button"
      >
        <span
          aria-hidden
          className="launch-globe"
          style={{ color: avatarInk(profile.avatarColor) }}
        >
          {initialsOf(profile.name)}
          {opening && (
            <svg className="launch-opening" viewBox="0 0 100 100">
              <circle
                cx="50"
                cy="50"
                r="48"
                fill="none"
                stroke="#ffc18a"
                strokeWidth="1.4"
                strokeLinecap="round"
                pathLength={100}
                strokeDasharray="26 74"
              />
            </svg>
          )}
        </span>
        <span className="flex w-full min-w-0 flex-col items-center gap-1">
          <span className="launch-name">{profile.name}</span>
          <span className="launch-hint">{hint}</span>
        </span>
      </button>

      <div className="launch-meta">
        {overview ? (
          <>
            {overview.lastTitle ? (
              <span className="w-full truncate">
                Continue <strong>{overview.lastTitle}</strong>
              </span>
            ) : (
              <span>Nothing in progress</span>
            )}
            <small>{libraryLine(overview)}</small>
          </>
        ) : overview === null ? (
          <small>Library overview unavailable</small>
        ) : (
          <span className="nova-shimmer mt-1 h-3.5 w-28 rounded bg-white/[0.06]" aria-hidden />
        )}
      </div>

      {managing && (
        <div className="launch-world-tools">
          <button
            type="button"
            aria-label={`Edit ${profile.name}`}
            onClick={() => onEdit?.(profile)}
            className="launch-tool"
          >
            <Pencil className="h-4 w-4" strokeWidth={1.5} aria-hidden />
          </button>
          {onDelete && (
            <button
              type="button"
              aria-label={`Delete ${profile.name}`}
              disabled={isDeleting}
              onClick={() => onDelete(profile)}
              className="launch-tool is-danger"
            >
              <Trash2 className="h-4 w-4" strokeWidth={1.5} aria-hidden />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
