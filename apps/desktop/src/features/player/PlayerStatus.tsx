//! What shows over the video while it opens: the backdrop behind the native
//! surface and the startup/buffering banner.

import { Artwork } from "@/components/Artwork";
import { cn } from "@/lib/utils";

export function NativePlaybackBackdrop({
  posterUrl,
  title,
  playing,
  buffering,
  embedded,
  cover,
}: {
  posterUrl?: string | null;
  title: string;
  playing: boolean;
  buffering: boolean;
  embedded: boolean;
  cover: boolean;
}) {
  if (embedded) {
    // Until the current load paints its first frame, cover the GL surface with
    // opaque black so the previous file's last frame can't bleed through on a
    // switch. Once painted, stay transparent — even across mid-stream
    // rebuffering — so the last frame remains visible behind the spinner.
    return (
      <div
        className={cn(
          "pointer-events-none absolute inset-0 transition-colors duration-150",
          cover ? "bg-black" : "bg-transparent"
        )}
      />
    );
  }

  return (
    <div className="absolute inset-0 overflow-hidden bg-black">
      <Artwork
        src={posterUrl}
        alt=""
        className="absolute inset-0 h-full w-full object-cover opacity-25 blur-xl scale-110"
      />
      <div className="absolute inset-0 bg-black/70" />
      <div className="absolute inset-0 flex items-center justify-center px-6">
        <div className="max-w-md text-center">
          <p className="truncate text-lg font-medium text-white">{title}</p>
          <p className="mt-2 text-sm text-white/60">
            {buffering ? "Opening stream" : playing ? "Playing" : "Paused"}
          </p>
        </div>
      </div>
    </div>
  );
}

export function LoadingBanner({
  percent,
  title,
  detail,
}: {
  percent: number;
  title: string;
  detail: string;
}) {
  const radius = 28;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, percent));
  const strokeOffset = circumference - (clamped / 100) * circumference;

  return (
    <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center px-4">
      <div
        role="status"
        aria-label={`${title}: ${Math.round(clamped)}%. ${detail}`}
        className={cn(
          "nova-glass flex min-h-24 w-full max-w-sm items-center gap-4 rounded-xl",
          "px-5 py-4 text-foreground"
        )}
      >
        <div className="relative flex h-20 w-20 shrink-0 items-center justify-center">
          <svg className="h-20 w-20 -rotate-90" viewBox="0 0 72 72" aria-hidden="true">
            <circle
              cx="36"
              cy="36"
              r={radius}
              fill="none"
              stroke="rgba(255,255,255,0.16)"
              strokeWidth="5"
            />
            <circle
              cx="36"
              cy="36"
              r={radius}
              fill="none"
              stroke="var(--color-primary)"
              strokeLinecap="round"
              strokeWidth="5"
              strokeDasharray={circumference}
              strokeDashoffset={strokeOffset}
              className="transition-[stroke-dashoffset] duration-300 ease-out"
            />
          </svg>
          <span className="absolute text-sm font-semibold tabular-nums">
            {Math.round(clamped)}%
          </span>
        </div>
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{title}</p>
          <p className="mt-1 text-xs leading-5 text-text-secondary">{detail}</p>
        </div>
      </div>
    </div>
  );
}
