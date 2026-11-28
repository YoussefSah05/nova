//! The sync page: audio and subtitle offsets for the item that is playing.

import { Minus, Plus } from "@/components/icons";

import { formatDelay, stepDelay } from "./subtitleSync";

function DelayRow({
  label,
  value,
  onChange,
  hint,
}: {
  label: string;
  value: number;
  onChange: (sec: number) => void;
  hint: string;
}) {
  const step =
    "flex h-8 w-8 items-center justify-center rounded-full text-white/85 transition-colors hover:bg-white/15 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
  return (
    <div className="px-3 py-2">
      <div className="flex items-center justify-between gap-3">
        <span id={`sync-${label}`}>{label}</span>
        <div role="group" aria-labelledby={`sync-${label}`} className="flex items-center gap-1">
          <button
            type="button"
            className={step}
            aria-label={`${label}: earlier`}
            onClick={() => onChange(stepDelay(value, -1))}
          >
            <Minus className="h-4 w-4" />
          </button>
          <output className="w-16 text-center tabular-nums" aria-live="polite">
            {formatDelay(value)}
          </output>
          <button
            type="button"
            className={step}
            aria-label={`${label}: later`}
            onClick={() => onChange(stepDelay(value, 1))}
          >
            <Plus className="h-4 w-4" />
          </button>
        </div>
      </div>
      <div className="mt-1 flex items-center justify-between gap-3 text-[11px] text-white/50">
        <span>{hint}</span>
        {value !== 0 && (
          <button
            type="button"
            className="rounded px-1.5 py-0.5 text-white/75 hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => onChange(0)}
          >
            Reset
          </button>
        )}
      </div>
    </div>
  );
}

/// The Sync page of the Settings panel.
export function SyncControls({
  audioDelay,
  onAudioDelay,
  subDelay,
  onSubDelay,
}: {
  /// Null when the engine can't shift audio (the web fallback).
  audioDelay: number | null;
  onAudioDelay: (sec: number) => void;
  subDelay: number;
  onSubDelay: (sec: number) => void;
}) {
  return (
    <div>
      {audioDelay !== null && (
        <DelayRow
          label="Audio"
          value={audioDelay}
          onChange={onAudioDelay}
          hint="Later if voices come before lips"
        />
      )}
      <DelayRow
        label="Subtitles"
        value={subDelay}
        onChange={onSubDelay}
        hint="Later if text comes before speech"
      />
    </div>
  );
}
