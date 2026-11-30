//! The NOVA sidebar: a slim obsidian rail on the left of every screen.
//!
//! Collapsed it shows the mark and one icon per section; hovering it (after a
//! short intent delay) or moving keyboard focus into it reveals the labels
//! over the edge of the screen, without moving the screen. Pinning it open
//! (the toggle at the bottom, remembered) gives it its own column instead.
//! Below 720 px it becomes a bottom tab bar.
//!
//! Sections in order: Discover, Live TV, Movies, TV Series, Search,
//! My Universe; then Settings and the account menu (profile, playlists).
//! Arrow keys move along the rail; Right returns to the screen.

import { RailDownloads } from "@/features/model-downloads/DownloadsIndicator";
import { memo, useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  Check,
  Clapperboard,
  Compass,
  Film,
  LogOutIcon,
  PanelLeftClose,
  PanelLeftOpen,
  PlusIcon,
  Radio,
  RotateCwIcon,
  SearchIcon,
  SettingsIcon,
  type NovaIcon,
  Universe,
} from "@/components/icons";

import { NovaLogo, NovaMark } from "@/components/NovaLogo";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { avatarInk } from "@/features/profile/launch";
import { motion, useReducedMotion } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { SECTIONS, SECTION_LABELS, type SectionId } from "./navigation/nav";
import { useNav } from "./navigation/useNav";
import { useSession, useSessionStatus } from "./session";
import { useShell } from "./shell";

const SECTION_ICONS: Record<SectionId, NovaIcon> = {
  home: Compass,
  live: Radio,
  movies: Film,
  series: Clapperboard,
  search: SearchIcon,
  library: Universe,
};

/// Shortcut hints shown beside the labels.
const SECTION_KEYS: Partial<Record<SectionId, string>> = {
  home: "⌘1",
  live: "⌘2",
  movies: "⌘3",
  series: "⌘4",
  search: "⌘K",
  library: "⌘5",
};

/// Hover this long before the labels open: crossing the rail on the way to
/// the window's edge should not flash it.
const PEEK_DELAY_MS = 140;
const UNPEEK_DELAY_MS = 220;

export const SideRail = memo(function SideRail({
  pinned,
  onPinnedChange,
}: {
  pinned: boolean;
  onPinnedChange: (pinned: boolean) => void;
}) {
  const nav = useNav();
  const shell = useShell();
  const reduce = !!useReducedMotion();
  const [peek, setPeek] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const timer = useRef(0);
  const railRef = useRef<HTMLElement>(null);
  const expanded = pinned || peek || menuOpen;

  const schedule = useCallback((open: boolean) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setPeek(open), open ? PEEK_DELAY_MS : UNPEEK_DELAY_MS);
  }, []);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  // Arrow keys walk the rail's items; Right hands focus back to the screen.
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const items = [...(railRef.current?.querySelectorAll<HTMLElement>("[data-rail-item]") ?? [])];
    const index = items.indexOf(document.activeElement as HTMLElement);
    if (index < 0) return;
    const vertical = !window.matchMedia?.("(max-width: 719px)").matches;
    const [prev, next] = vertical ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight"];
    if (e.key === prev || e.key === next) {
      e.preventDefault();
      const step = e.key === next ? 1 : -1;
      items[(index + step + items.length) % items.length]?.focus();
    } else if (vertical && e.key === "ArrowRight") {
      const screen = document.querySelector<HTMLElement>(".nova-screen:not([inert])");
      const target = screen?.querySelector<HTMLElement>("[data-nav-item]:not(:disabled)") ?? screen;
      if (target) {
        e.preventDefault();
        target.focus();
      }
    }
  };

  return (
    <nav
      ref={railRef}
      aria-label="Sections"
      data-tauri-drag-region="deep"
      data-expanded={expanded || undefined}
      data-pinned={pinned || undefined}
      className="nova-rail"
      onPointerEnter={() => !pinned && schedule(true)}
      onPointerLeave={() => !pinned && schedule(false)}
      onFocus={() => {
        // Keyboard only: a click already shows what it targets.
        if (!pinned && railRef.current?.querySelector(":focus-visible")) {
          window.clearTimeout(timer.current);
          setPeek(true);
        }
      }}
      onBlur={(e) => {
        if (!railRef.current?.contains(e.relatedTarget as Node | null)) schedule(false);
      }}
      onKeyDown={onKeyDown}
    >
      <span aria-hidden className="nova-rail-surface" />
      <button
        type="button"
        className="nova-rail-brand"
        onClick={() => nav.switchTo("home")}
        aria-label="NOVA, Discover"
      >
        <NovaMark size={34} className="nova-rail-mark" />
        <NovaLogo height={26} className="nova-rail-wordmark" />
      </button>

      <ul className="nova-rail-sections" role="list">
        {SECTIONS.map((id) => (
          <li key={id}>
            <RailButton
              id={id}
              active={nav.state.section === id}
              reduce={reduce}
              onSelect={nav.switchTo}
            />
          </li>
        ))}
      </ul>

      <div className="nova-rail-foot">
        <RailDownloads />
        <button
          type="button"
          data-rail-item
          className="nova-rail-item nova-rail-settings"
          onClick={shell.openSettings}
        >
          <SettingsIcon size={20} strokeWidth={1.6} aria-hidden className="nova-rail-icon" />
          <span className="nova-rail-label">Settings</span>
        </button>
        <AccountMenu open={menuOpen} onOpenChange={setMenuOpen} />
        <button
          type="button"
          data-rail-item
          className="nova-rail-item nova-rail-pin"
          aria-pressed={pinned}
          onClick={() => {
            setPeek(false);
            onPinnedChange(!pinned);
          }}
        >
          {pinned ? (
            <PanelLeftClose size={20} strokeWidth={1.6} aria-hidden className="nova-rail-icon" />
          ) : (
            <PanelLeftOpen size={20} strokeWidth={1.6} aria-hidden className="nova-rail-icon" />
          )}
          <span className="nova-rail-label">
            {pinned ? "Collapse sidebar" : "Keep sidebar open"}
          </span>
        </button>
      </div>
    </nav>
  );
});

const RailButton = memo(function RailButton({
  id,
  active,
  reduce,
  onSelect,
}: {
  id: SectionId;
  active: boolean;
  reduce: boolean;
  onSelect: (id: SectionId) => void;
}) {
  const Icon = SECTION_ICONS[id];
  const label = SECTION_LABELS[id];
  return (
    <button
      type="button"
      data-rail-item
      data-rail-current={active || undefined}
      onClick={() => onSelect(id)}
      aria-current={active ? "page" : undefined}
      aria-label={label}
      className={cn("nova-rail-item", active && "is-active")}
    >
      {active && (
        <motion.span
          layoutId="nova-rail-active"
          aria-hidden
          className="nova-rail-active"
          transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 520, damping: 42 }}
        />
      )}
      <Icon size={20} strokeWidth={1.6} aria-hidden className="nova-rail-icon" />
      <span className="nova-rail-label" aria-hidden>
        {label}
      </span>
      {SECTION_KEYS[id] && (
        <kbd className="nova-rail-key" aria-hidden>
          {SECTION_KEYS[id]}
        </kbd>
      )}
    </button>
  );
});

/// The profile and its playlists: switch playlist, refresh, add one, switch
/// profile. Settings has its own rail item.
function AccountMenu({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const session = useSession();
  const shell = useShell();
  const { sourceTotals, refreshing } = useSessionStatus();
  const { sources, activeSourceId, profile } = session;
  const activeSource = sources.find((source) => source.id === activeSourceId);
  const settingsHandoff = useRef(false);
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-rail-item
          data-account-menu
          aria-label={`Account: ${profile.name}${activeSource ? `, playlist ${activeSource.name}` : ""}`}
          className="nova-rail-item nova-rail-account"
        >
          <span
            aria-hidden
            className="nova-rail-avatar"
            style={{
              background: `radial-gradient(120% 90% at 30% 0%, color-mix(in srgb, ${profile.avatarColor} 55%, white), ${profile.avatarColor} 60%)`,
              color: avatarInk(profile.avatarColor),
            }}
          >
            {profile.name.slice(0, 1).toUpperCase()}
          </span>
          <span className="nova-rail-label nova-rail-account-text" aria-hidden>
            <span className="truncate">{profile.name}</span>
            {activeSource && (
              <span className="nova-rail-account-source truncate">{activeSource.name}</span>
            )}
          </span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="right"
        align="end"
        sideOffset={12}
        className="w-64"
        onCloseAutoFocus={(event) => {
          if (settingsHandoff.current) {
            event.preventDefault();
            settingsHandoff.current = false;
            shell.openSettings();
          }
        }}
      >
        <DropdownMenuLabel>{profile.name}</DropdownMenuLabel>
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
  );
}
