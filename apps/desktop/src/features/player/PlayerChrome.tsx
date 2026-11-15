//! Shared control-bar pieces: icon buttons, the track/speed menu and volume.

import type { ReactNode } from "react";
import { Volume1, Volume2, VolumeX } from "lucide-react";

import { cn } from "@/lib/utils";
import { Slider } from "@/components/ui/slider";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuCheckItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export function IconButton({
  children,
  onClick,
  label,
  active = false,
}: {
  children: ReactNode;
  onClick: () => void;
  label: string;
  active?: boolean;
}) {
  return (
    <TooltipProvider delayDuration={300} disableHoverableContent>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            onClick={onClick}
            aria-label={label}
            className={cn(
              "flex h-9 w-9 items-center justify-center rounded-full text-white/85",
              "transition-all hover:bg-white/15 hover:text-white hover:scale-105 active:scale-95",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              active && "bg-white/15 text-white"
            )}
          >
            {children}
          </button>
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

export interface ChromeMenuOption {
  key: string;
  label: string;
  detail?: string;
  active: boolean;
}

/// Toolbar button + popover used by the audio-track, speed, and quality
/// menus. Mirrors the click-outside / radio-list pattern of `CaptionButton`.
export function ChromeMenu({
  icon,
  label,
  heading,
  options,
  onSelect,
  open,
  onToggle,
  onClose,
  active = false,
}: {
  icon: ReactNode;
  label: string;
  heading: string;
  options: ChromeMenuOption[];
  onSelect: (key: string) => void;
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  active?: boolean;
}) {
  return (
    <DropdownMenu open={open} onOpenChange={(o) => (o ? onToggle() : onClose())}>
      <DropdownMenuTrigger asChild>
        <button
          aria-label={label}
          title={label}
          className={cn(
            "flex h-9 w-9 items-center justify-center rounded-full text-white/85",
            "transition-all hover:bg-white/15 hover:text-white hover:scale-105 active:scale-95",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            active && "bg-white/15 text-white"
          )}
        >
          {icon}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="end" className="max-h-72 w-56 overflow-auto">
        <DropdownMenuLabel>{heading}</DropdownMenuLabel>
        {options.map((opt) => (
          <DropdownMenuCheckItem
            key={opt.key}
            checked={opt.active}
            onSelect={() => onSelect(opt.key)}
          >
            {opt.label}
            {opt.detail ? (
              <span className="ml-2 text-[11px] text-muted-foreground">{opt.detail}</span>
            ) : null}
          </DropdownMenuCheckItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function VolumeControl({
  volume,
  muted,
  onToggleMute,
  onChange,
}: {
  volume: number;
  muted: boolean;
  onToggleMute: () => void;
  onChange: (v: number) => void;
}) {
  const displayed = muted ? 0 : volume;
  const Icon = muted || volume === 0 ? VolumeX : volume < 0.5 ? Volume1 : Volume2;

  return (
    <div className="group flex items-center">
      <IconButton onClick={onToggleMute} label={muted ? "Unmute" : "Mute"}>
        <Icon className="h-5 w-5" />
      </IconButton>
      <div className="ml-1 w-0 overflow-hidden transition-[width] duration-200 group-hover:w-24 group-focus-within:w-24">
        <Slider
          value={[displayed * 100]}
          max={100}
          step={1}
          onValueChange={(v) => onChange(v[0] / 100)}
          className="w-24"
          aria-label="Volume"
        />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
