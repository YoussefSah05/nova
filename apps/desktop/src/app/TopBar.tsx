//! The floating top bar: sections, the ⌘K pill, the playlist switcher and
//! the profile menu. All of it drags the window (a deep drag region: its
//! buttons and menus stay clickable), it clears the traffic lights, and it
//! turns to glass once the screen under it scrolls.
//!
//! Both states are stacked layers whose opacity changes. The scrolled surface
//! uses a tinted gradient: a fixed backdrop blur would resample moving artwork
//! on every scroll frame, even when its own opacity is unchanged.

import { memo, useRef } from "react";
import { NovaLogo } from "@/components/NovaLogo";
import { motion } from "@/lib/motion";
import { avatarInk } from "@/features/profile/launch";
import {
  ChevronLeftIcon,
  LogOutIcon,
  PlusIcon,
  RotateCwIcon,
  SearchIcon,
  SettingsIcon,
  House,
  Library,
  Film,
  Clapperboard,
  Radio,
} from "lucide-react";

import { cn } from "@/lib/utils";
import { SimpleSelect } from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SECTIONS, SECTION_LABELS, type SectionId } from "./navigation/nav";
import { useNav } from "./navigation/useNav";
import { useSession, useSessionStatus } from "./session";
import { useShell } from "./shell";

export const TOP_BAR_HEIGHT = 72;

const SECTION_ICONS = {
  home: House,
  library: Library,
  movies: Film,
  series: Clapperboard,
  live: Radio,
};

export const TopBar = memo(function TopBar({ glass }: { glass: boolean }) {
  const nav = useNav();
  const session = useSession();
  const shell = useShell();
  const { sourceTotals, refreshing } = useSessionStatus();
  const { sources, activeSourceId } = session;
  const settingsHandoff = useRef(false);

  return (
    <header
      data-tauri-drag-region="deep"
      className="nova-topbar fixed inset-x-0 top-0 z-40 flex h-[72px] items-center"
    >
      <div
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-0 border-b border-[var(--color-border-subtle)] bg-[#0b0b0f]/[0.94] shadow-[0_8px_24px_rgba(0,0,0,0.28)] transition-opacity duration-300",
          glass ? "opacity-100" : "opacity-0"
        )}
      />
      <div
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-0 -bottom-10 bg-gradient-to-b from-black/60 via-black/25 to-transparent transition-opacity duration-300",
          glass ? "opacity-0" : "opacity-100"
        )}
      />

      <div className="relative flex shrink-0 items-center gap-2">
        <button
          type="button"
          onClick={() => nav.switchTo("home")}
          aria-label="Nova home"
          className="flex items-center gap-2.5 rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <NovaLogo height={24} className="nova-brand-name" />
        </button>
        {nav.canGoBack && (
          <button
            type="button"
            onClick={nav.back}
            aria-label="Back"
            className="nova-glass-control relative flex h-9 w-9 items-center justify-center rounded-full text-white/80 transition-[color,transform] hover:text-white active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ChevronLeftIcon className="h-5 w-5" strokeWidth={1.5} aria-hidden />
          </button>
        )}
      </div>

      <nav
        aria-label="Sections"
        className="nova-glass-control relative flex shrink-0 items-center gap-0.5 rounded-full p-1"
      >
        {SECTIONS.map((id) => (
          <SectionButton
            key={id}
            id={id}
            active={nav.state.section === id}
            onSelect={nav.switchTo}
          />
        ))}
      </nav>

      <div className="flex-1" />

      <button
        type="button"
        onClick={() => shell.setPaletteOpen(true)}
        aria-label="Search, or tell Nova what you want"
        className="nova-search-trigger nova-glass-control relative flex h-10 min-w-0 shrink-0 items-center gap-2.5 rounded-full pl-4 pr-2 text-[13px] text-text-secondary transition-colors hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <SearchIcon className="h-4 w-4 shrink-0" strokeWidth={1.5} aria-hidden />
        <span className="min-w-0 flex-1 truncate text-left">Search titles, channels…</span>
        <kbd className="shrink-0 rounded-full bg-white/[0.1] px-2 py-0.5 font-sans text-[11px] font-semibold text-white/70">
          ⌘K
        </kbd>
      </button>

      {sources.length > 0 && activeSourceId !== null && (
        <SimpleSelect
          value={String(activeSourceId)}
          options={sources.map((s) => ({
            value: String(s.id),
            label:
              sourceTotals[s.id] !== undefined
                ? `${s.name} (${new Intl.NumberFormat().format(sourceTotals[s.id])})`
                : s.name,
          }))}
          onChange={(v) => session.setActiveSourceId(Number(v))}
          ariaLabel="Playlist"
          className="nova-source-select nova-glass-control relative h-10 w-40 shrink-0 rounded-full border-0 px-4 text-[13px] [&>span]:truncate"
        />
      )}

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label="Profile and settings"
            className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition-transform active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span
              className="flex h-9 w-9 items-center justify-center rounded-full text-[13px] font-semibold text-white shadow-[inset_0_1px_0_rgba(255,255,255,.3),inset_0_0_0_1px_rgba(255,255,255,.14),0_4px_12px_rgba(0,0,0,0.35)]"
              style={{
                background: `radial-gradient(120% 90% at 30% 0%, color-mix(in srgb, ${session.profile.avatarColor} 55%, white), ${session.profile.avatarColor} 60%)`,
                color: avatarInk(session.profile.avatarColor),
              }}
            >
              {session.profile.name.slice(0, 1).toUpperCase()}
            </span>
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="w-56"
          onCloseAutoFocus={(event) => {
            if (settingsHandoff.current) {
              event.preventDefault();
              settingsHandoff.current = false;
              shell.openSettings();
            }
          }}
        >
          <DropdownMenuLabel>{session.profile.name}</DropdownMenuLabel>
          <DropdownMenuItem
            onSelect={() => {
              settingsHandoff.current = true;
            }}
          >
            <SettingsIcon className="h-4 w-4" strokeWidth={1.5} aria-hidden /> Settings
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => void session.refresh()}
            disabled={activeSourceId === null || refreshing}
          >
            <RotateCwIcon
              className={cn("h-4 w-4", refreshing && "animate-spin")}
              strokeWidth={1.5}
              aria-hidden
            />
            {refreshing ? "Refreshing playlist…" : "Refresh playlist"}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={shell.openAddSource}>
            <PlusIcon className="h-4 w-4" strokeWidth={1.5} aria-hidden /> Add playlist
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={session.switchProfile}>
            <LogOutIcon className="h-4 w-4" strokeWidth={1.5} aria-hidden /> Switch profile
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </header>
  );
});

const SectionButton = memo(function SectionButton({
  id,
  active,
  onSelect,
}: {
  id: SectionId;
  active: boolean;
  onSelect: (id: SectionId) => void;
}) {
  const Icon = SECTION_ICONS[id];
  return (
    <button
      type="button"
      onClick={() => onSelect(id)}
      aria-current={active ? "page" : undefined}
      aria-label={SECTION_LABELS[id]}
      title={SECTION_LABELS[id]}
      className={cn(
        "nova-section-link relative z-0 flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        active ? "text-foreground" : "text-text-secondary hover:text-foreground"
      )}
    >
      {active && (
        <motion.span
          layoutId="nova-section-pill"
          transition={{ type: "spring", stiffness: 480, damping: 38 }}
          className="absolute inset-0 -z-10 rounded-full bg-white/[0.16] shadow-[inset_0_1px_0_rgba(255,255,255,0.16),0_2px_8px_rgba(0,0,0,0.3)]"
        />
      )}
      <Icon size={15} strokeWidth={1.75} aria-hidden className="nova-section-icon" />
      <span className="nova-section-label">{SECTION_LABELS[id]}</span>
    </button>
  );
});
