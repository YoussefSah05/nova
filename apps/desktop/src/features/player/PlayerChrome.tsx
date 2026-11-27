//! Shared control-bar pieces: icon buttons and volume.

import type { ReactNode } from "react";
import { Volume1, Volume2, VolumeX } from "lucide-react";

import { cn } from "@/lib/utils";
import { Slider } from "@/components/ui/slider";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

export function IconButton({
  children,
  onClick,
  label,
  active = false,
  shortcut,
}: {
  children: ReactNode;
  onClick: () => void;
  label: string;
  active?: boolean;
  /// Key shown in the tooltip, e.g. "K" gives "Play (K)".
  shortcut?: string;
}) {
  return (
    <TooltipProvider delayDuration={300} disableHoverableContent>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            onClick={onClick}
            aria-label={label}
            aria-keyshortcuts={shortcut}
            aria-pressed={active || undefined}
            className={cn(
              "nova-player-control flex h-10 w-10 items-center justify-center rounded-xl text-white/85",
              "transition-[color,background-color,transform] hover:bg-white/15 hover:text-white active:scale-95 motion-reduce:transform-none",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              active && "bg-white/15 text-white"
            )}
          >
            {children}
          </button>
        </TooltipTrigger>
        <TooltipContent>{shortcut ? `${label} (${shortcut})` : label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/// Speaker button with a volume slider that rises above it on hover or focus.
/// The slider floats over the video (opacity and transform only), so showing
/// it never moves the rest of the control bar.
export function VolumeControl({
  volume,
  muted,
  onToggleMute,
  onChange,
  available = true,
}: {
  volume: number;
  muted: boolean;
  onToggleMute: () => void;
  onChange: (v: number) => void;
  /// False while the control bar is hidden: the slider may still hold focus
  /// then, and must not take clicks over the video.
  available?: boolean;
}) {
  const displayed = muted ? 0 : volume;
  const Icon = muted || volume === 0 ? VolumeX : volume < 0.5 ? Volume1 : Volume2;

  return (
    <div className="group relative flex items-center" data-volume>
      <IconButton onClick={onToggleMute} label={muted ? "Unmute" : "Mute"} shortcut="M">
        <Icon className="h-5 w-5" />
      </IconButton>
      {/* The bottom padding bridges the gap so the pointer can travel up. */}
      <div
        className={cn(
          "absolute bottom-full left-1/2 -translate-x-1/2 pb-2",
          "pointer-events-none translate-y-1 opacity-0",
          "transition-[opacity,transform] duration-150 ease-[var(--ease-exit)]",
          available && [
            "group-hover:pointer-events-auto group-hover:translate-y-0 group-hover:opacity-100",
            "group-focus-within:pointer-events-auto group-focus-within:translate-y-0 group-focus-within:opacity-100",
            "group-hover:duration-200 group-hover:ease-[var(--ease-enter)]",
          ]
        )}
      >
        <div className="nova-glass flex items-center gap-2 rounded-full px-3 py-2">
          <Slider
            value={[displayed * 100]}
            max={100}
            step={1}
            onValueChange={(v) => onChange(v[0] / 100)}
            className="w-24"
            aria-label="Volume"
          />
          <span className="w-8 text-right text-[11px] tabular-nums text-white/75">
            {Math.round(displayed * 100)}
          </span>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
