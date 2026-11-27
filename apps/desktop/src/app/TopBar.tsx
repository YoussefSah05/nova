//! The floating top bar: sections, the ⌘K pill, the playlist switcher and
//! the profile menu. All of it drags the window (a deep drag region: its
//! buttons and menus stay clickable), it clears the traffic lights, and it
//! turns to glass once the screen under it scrolls.
//!
//! Both states are stacked layers whose opacity changes. The scrolled surface
//! uses a tinted gradient: a fixed backdrop blur would resample moving artwork
//! on every scroll frame, even when its own opacity is unchanged.

import { memo, useRef } from "react";
import { NovaMark } from "@/components/NovaLogo";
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
          "pointer-events-none absolute inset-0 border-b border-white/[0.08] bg-gradient-to-b from-[#0c0c10]/[0.98] to-[#0c0c10]/[0.94] shadow-[0_4px_16px_rgba(0,0,0,0.18)] transition-opacity duration-200",
          glass ? "opacity-100" : "opacity-80"
        )}
      />
      <div
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-0 bg-gradient-to-b from-black/55 to-transparent transition-opacity duration-200",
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
          <NovaMark size={30} />
          <span className="nova-brand-name font-display text-xl font-medium tracking-[-0.04em]">
            nova<span className="text-primary">.</span>
          </span>
        </button>
        {nav.canGoBack && (
          <button
            type="button"
            onClick={nav.back}
            aria-label="Back"
            className="flex h-9 w-9 items-center justify-center rounded-[10px] text-white/70 transition-colors hover:bg-white/[0.06] hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ChevronLeftIcon className="h-5 w-5" strokeWidth={1.5} aria-hidden />
          </button>
        )}
      </div>

      <nav aria-label="Sections" className="relative flex shrink-0 items-center gap-1">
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
        className="nova-search-trigger relative flex h-10 min-w-0 shrink-0 items-center gap-2.5 rounded-lg border border-white/[0.12] bg-white/[0.03] pl-3.5 pr-2 text-sm text-text-secondary transition-colors hover:border-white/20 hover:bg-white/[0.08] focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <SearchIcon className="h-4 w-4 shrink-0" strokeWidth={1.5} aria-hidden />
        <span className="min-w-0 flex-1 truncate text-left">Search titles, channels…</span>
        <kbd className="shrink-0 rounded-md border border-white/[0.14] px-1.5 py-0.5 font-sans text-xs text-white/70">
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
          className="nova-source-select relative h-10 w-36 shrink-0 rounded-lg border-white/10 bg-white/[0.04] [&>span]:truncate"
        />
      )}

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label="Profile and settings"
            className="relative flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span
              className="flex h-[30px] w-[30px] items-center justify-center rounded-full text-xs font-medium text-white shadow-[inset_0_0_0_1px_rgba(255,255,255,.14)]"
              style={{
                background: session.profile.avatarColor,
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
        "nova-section-link relative flex h-10 items-center gap-2 rounded-lg px-3 text-sm font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        active ? "text-white" : "text-white/60 hover:bg-white/[0.06] hover:text-white"
      )}
    >
      <Icon
        size={16}
        strokeWidth={1.5}
        aria-hidden
        className={active ? "text-primary" : undefined}
      />
      <span className="nova-section-label">{SECTION_LABELS[id]}</span>
    </button>
  );
});
