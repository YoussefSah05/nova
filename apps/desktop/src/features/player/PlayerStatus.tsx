//! What shows over the video while it opens or after it fails: the backdrop
//! behind the native surface, the startup/buffering ring and the error state.

import { RotateCw } from "@/components/icons";

import { Artwork } from "@/components/Artwork";
import "@/features/orbit/orbit.css";
import { describePlaybackError } from "./playbackError";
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
  const radius = 44;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, percent));
  const strokeOffset = circumference - (clamped / 100) * circumference;

  return (
    <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center px-4">
      <div
        role="status"
        aria-label={`${title}: ${Math.round(clamped)}%. ${detail}`}
        className="player-loading"
      >
        <div className="player-loading-ring">
          <svg viewBox="0 0 96 96" aria-hidden="true">
            <circle
              cx="48"
              cy="48"
              r={radius}
              fill="none"
              stroke="rgba(245,243,240,0.12)"
              strokeWidth="1.5"
            />
            <circle
              cx="48"
              cy="48"
              r={radius}
              fill="none"
              stroke="var(--nova-starlight)"
              strokeLinecap="round"
              strokeWidth="2"
              strokeDasharray={circumference}
              strokeDashoffset={strokeOffset}
              className="transition-[stroke-dashoffset] duration-300 ease-out"
            />
            {/* A small light travelling the orbit: something is happening even
                while the percentage holds. */}
            <g className="is-orbit">
              <circle cx="92" cy="48" r="2.6" fill="#ffe9d4" />
            </g>
          </svg>
          <strong>{Math.round(clamped)}%</strong>
        </div>
        <p className="player-loading-title">{title}</p>
        <p className="player-loading-detail">{detail}</p>
      </div>
    </div>
  );
}

/// A stream that failed to open or stopped: what happened in plain words, the
/// engine's own message as detail, Try again (primary) and Close.
export function PlaybackErrorView({
  message,
  onRetry,
  onClose,
}: {
  message: string;
  onRetry: () => void;
  onClose: () => void;
}) {
  const copy = describePlaybackError(message);
  return (
    <div className="player-error" role="alert">
      <p className="player-eyebrow">Playback stopped</p>
      <h2>{copy.title}</h2>
      <p>{copy.reason}</p>
      {copy.detail && <p className="player-error-detail">{copy.detail}</p>}
      <div className="mt-4 flex flex-wrap justify-center gap-3">
        <button type="button" className="orbit-button is-primary" onClick={onRetry} autoFocus>
          <RotateCw size={18} strokeWidth={1.6} aria-hidden />
          Try again
        </button>
        <button type="button" className="orbit-button" onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  );
}
