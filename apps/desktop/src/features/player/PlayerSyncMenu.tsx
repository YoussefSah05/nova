//! The sync panel: audio and subtitle offsets for the item that is playing.

import { useEffect, useRef } from "react";
import { Minus, Plus, Timer } from "lucide-react";

import { cn } from "@/lib/utils";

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

export function PlayerSyncMenu({
  open,
  onToggle,
  onClose,
  audioDelay,
  onAudioDelay,
  subDelay,
  onSubDelay,
}: {
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  /// Null when the engine can't shift audio (the web fallback).
  audioDelay: number | null;
  onAudioDelay: (sec: number) => void;
  subDelay: number;
  onSubDelay: (sec: number) => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    window.addEventListener("mousedown", onDoc);
    return () => window.removeEventListener("mousedown", onDoc);
  }, [open, onClose]);

  const shifted = subDelay !== 0 || (audioDelay ?? 0) !== 0;
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={onToggle}
        aria-label="Audio and subtitle sync"
        aria-expanded={open}
        title="Sync"
        className={cn(
          "flex h-9 w-9 items-center justify-center rounded-full text-white/85",
          "transition-all hover:bg-white/15 hover:text-white hover:scale-105 active:scale-95",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          (open || shifted) && "bg-white/15 text-white"
        )}
      >
        <Timer className="h-5 w-5" />
      </button>
      {open && (
        <div
          role="dialog"
          aria-label="Sync"
          className="nova-glass nova-panel-enter absolute bottom-12 right-0 z-30 w-80 rounded-xl py-1 text-sm text-white"
        >
          <p className="px-3 py-2 text-[11px] uppercase tracking-wider text-white/55">Sync</p>
          {audioDelay !== null && (
            <DelayRow
              label="Audio"
              value={audioDelay}
              onChange={onAudioDelay}
              hint="Later if voices come before lips · Shift+Z / Shift+X"
            />
          )}
          <DelayRow
            label="Subtitles"
            value={subDelay}
            onChange={onSubDelay}
            hint="Later if text comes before speech · Z / X"
          />
        </div>
      )}
    </div>
  );
}
