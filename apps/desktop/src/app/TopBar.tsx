//! The NOVA header: one 72px navigation bar over full-bleed screens. The
//! orbital mark on the left (with Back when a page is open), the five
//! sections centred (Discover, Live, Movies, Series, My Universe), search and
//! the account menu (profile, playlist, settings) on the right. It drags the
//! window (a deep drag region: its controls stay clickable), clears the
//! traffic lights and turns to a tinted surface once the screen under it
//! scrolls.
//!
//! Both states are stacked layers whose opacity changes: a fixed backdrop
//! blur would resample moving artwork on every scroll frame.

import { memo, useRef } from "react";
import {
  Check,
  ChevronDown,
  ChevronLeftIcon,
  Clapperboard,
  Compass,
  Film,
  LogOutIcon,
  Orbit,
  PlusIcon,
  Radio,
  RotateCwIcon,
  SearchIcon,
  SettingsIcon,
} from "lucide-react";

import { NovaLogo } from "@/components/NovaLogo";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { avatarInk } from "@/features/profile/launch";
import { motion } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { SECTIONS, SECTION_LABELS, type SectionId } from "./navigation/nav";
import { useNav } from "./navigation/useNav";
import { useSession, useSessionStatus } from "./session";
import { useShell } from "./shell";

export const TOP_BAR_HEIGHT = 72;

/// Shown instead of labels at compact widths only.
const SECTION_ICONS = {
  home: Compass,
  live: Radio,
  movies: Film,
  series: Clapperboard,
  library: Orbit,
};

export const TopBar = memo(function TopBar({ glass }: { glass: boolean }) {
  const nav = useNav();
  const session = useSession();
  const shell = useShell();
  const { sourceTotals, refreshing } = useSessionStatus();
  const { sources, activeSourceId } = session;
  const settingsHandoff = useRef(false);
  const activeSource = sources.find((source) => source.id === activeSourceId);

  return (
    <header
      data-tauri-drag-region="deep"
      className="nova-topbar fixed inset-x-0 top-0 z-40 flex h-[72px] items-center"
    >
      <div
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-0 border-b border-white/[0.06] bg-[#090a0f]/[0.94] shadow-[0_8px_24px_rgba(0,0,0,0.28)] transition-opacity duration-300",
          glass ? "opacity-100" : "opacity-0"
        )}
      />
      <div
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-0 -bottom-10 bg-gradient-to-b from-[#090a0f]/80 via-[#090a0f]/30 to-transparent transition-opacity duration-300",
          glass ? "opacity-0" : "opacity-100"
        )}
      />

      <div className="relative flex shrink-0 items-center gap-3">
        <button
          type="button"
          onClick={() => nav.switchTo("home")}
          aria-label="NOVA, Discover"
          className="flex items-center rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <NovaLogo height={30} className="nova-brand-name" />
        </button>
        {nav.canGoBack && (
          <button
            type="button"
            onClick={nav.back}
            aria-label="Back"
            className="relative flex h-10 w-10 items-center justify-center rounded-full border border-white/15 bg-[#090a0f]/50 text-white/80 transition-[color,transform,border-color] hover:border-white/40 hover:text-white active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ChevronLeftIcon className="h-5 w-5" strokeWidth={1.5} aria-hidden />
          </button>
        )}
      </div>

      <nav
        aria-label="Sections"
        className="nova-sections relative flex shrink-0 items-center gap-1"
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
        title="Search (⌘K)"
        className="nova-search-trigger relative flex h-10 min-w-0 shrink-0 items-center gap-2.5 rounded-full border border-white/12 bg-[#090a0f]/45 pl-3.5 pr-2 text-[13px] text-[var(--nova-muted)] transition-colors hover:border-white/30 hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <SearchIcon className="h-[18px] w-[18px] shrink-0" strokeWidth={1.6} aria-hidden />
        <span className="min-w-0 flex-1 truncate text-left">Search</span>
        <kbd className="shrink-0 rounded-full bg-white/[0.08] px-2 py-0.5 font-sans text-[11px] font-semibold text-white/70">
          ⌘K
        </kbd>
      </button>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={`Account: ${session.profile.name}${activeSource ? `, playlist ${activeSource.name}` : ""}`}
            data-account-menu
            className="relative flex h-11 shrink-0 items-center gap-1.5 rounded-full pl-0.5 pr-2 text-white/70 transition-[transform,color] hover:text-white active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span
              className="flex h-10 w-10 items-center justify-center rounded-full text-[14px] font-semibold shadow-[inset_0_1px_0_rgba(255,255,255,.3),inset_0_0_0_1px_rgba(255,255,255,.14),0_0_0_1px_rgba(255,193,138,.35),0_4px_12px_rgba(0,0,0,0.35)]"
              style={{
                background: `radial-gradient(120% 90% at 30% 0%, color-mix(in srgb, ${session.profile.avatarColor} 55%, white), ${session.profile.avatarColor} 60%)`,
                color: avatarInk(session.profile.avatarColor),
              }}
            >
              {session.profile.name.slice(0, 1).toUpperCase()}
            </span>
            <ChevronDown className="h-4 w-4" strokeWidth={1.6} aria-hidden />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="w-64"
          onCloseAutoFocus={(event) => {
            if (settingsHandoff.current) {
              event.preventDefault();
              settingsHandoff.current = false;
              shell.openSettings();
            }
          }}
        >
          <DropdownMenuLabel>{session.profile.name}</DropdownMenuLabel>
          {sources.length > 0 && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-xs font-medium uppercase tracking-[0.14em] text-muted-foreground">
                Playlist
              </DropdownMenuLabel>
              {sources.map((source) => (
                <DropdownMenuItem
                  key={source.id}
                  role="menuitemradio"
                  aria-checked={source.id === activeSourceId}
                  onSelect={() => session.setActiveSourceId(source.id)}
                  className="justify-between"
                >
                  <span className="truncate">
                    {source.name}
                    {sourceTotals[source.id] !== undefined && (
                      <span className="ml-1.5 text-muted-foreground">
                        {new Intl.NumberFormat().format(sourceTotals[source.id])}
                      </span>
                    )}
                  </span>
                  {source.id === activeSourceId && (
                    <Check className="h-4 w-4 shrink-0 text-primary" aria-hidden />
                  )}
                </DropdownMenuItem>
              ))}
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
            </>
          )}
          <DropdownMenuItem onSelect={shell.openAddSource}>
            <PlusIcon className="h-4 w-4" strokeWidth={1.5} aria-hidden /> Add playlist
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelect={() => {
              settingsHandoff.current = true;
            }}
          >
            <SettingsIcon className="h-4 w-4" strokeWidth={1.5} aria-hidden /> Settings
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
        "nova-section-link relative z-0 flex h-11 items-center gap-1.5 rounded-full px-5 text-[16px] transition-colors duration-[160ms] focus:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        active
          ? "text-[var(--nova-text)]"
          : "text-[var(--nova-text)]/70 hover:text-[var(--nova-text)]"
      )}
    >
      {active && (
        <motion.span
          layoutId="nova-section-pill"
          transition={{ type: "spring", stiffness: 480, damping: 38 }}
          className="absolute inset-0 -z-10 rounded-full border border-[rgba(255,193,138,0.55)] bg-[linear-gradient(180deg,rgba(255,193,138,0.16),rgba(22,25,34,0.85))] shadow-[0_0_18px_rgba(255,193,138,0.18),inset_0_1px_0_rgba(255,255,255,0.12)]"
        />
      )}
      <Icon size={17} strokeWidth={1.6} aria-hidden className="nova-section-icon" />
      <span className="nova-section-label">{SECTION_LABELS[id]}</span>
    </button>
  );
});
