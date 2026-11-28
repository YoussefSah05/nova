//! The app once a profile is chosen: the sidebar on the left, the stage of
//! full-bleed screens beside it, one navigation stack per section.
//!
//! Every screen a section has opened stays mounted (hidden when not on top),
//! so switching sections and going back are instant and land exactly where
//! they were. Sections are mounted the first time they are visited.

import { FeatureBoundary, FeatureOpening, FeatureOverlay } from "@/components/FeatureBoundary";
import { FrameRateOverlay } from "@/components/FrameRateOverlay";
import {
  lazy,
  Suspense,
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { AlertCircleIcon, ChevronLeftIcon, XIcon } from "@/components/icons";

import type { Profile } from "@/types";
import { BrowseBoundary } from "@/features/browse/BrowseBoundary";
import { SECTIONS, SECTION_LABELS, type Entry, type SectionId } from "./navigation/nav";
import { NavProvider } from "./navigation/NavProvider";
import { useNav } from "./navigation/useNav";
import { PlaybackProvider } from "./PlaybackProvider";
import { Screen } from "./Screen";
import { SessionProvider } from "./SessionProvider";
import { useSession, useSessionStatus } from "./session";
import { ShellProvider } from "./ShellProvider";
import { useShell } from "./shell";
import { SideRail } from "./SideRail";
import { useSidebarPinned } from "./sidebarPinned";
import "./sideRail.css";
import { useActivate } from "./useActivate";
import { useSpatialNavigation } from "@/lib/spatialNav";

const HomeSection = lazy(() =>
  import("@/sections/home/HomeSection").then((module) => ({ default: module.HomeSection }))
);
const LibrarySection = lazy(() =>
  import("@/sections/library/LibrarySection").then((module) => ({ default: module.LibrarySection }))
);
const MoviesSection = lazy(() =>
  import("@/sections/movies/MoviesSection").then((module) => ({ default: module.MoviesSection }))
);
const SeriesSection = lazy(() =>
  import("@/sections/series/SeriesSection").then((module) => ({ default: module.SeriesSection }))
);
const LiveSection = lazy(() =>
  import("@/sections/live/LiveSection").then((module) => ({ default: module.LiveSection }))
);
const SeriesPage = lazy(() =>
  import("@/pages/SeriesPage").then((module) => ({ default: module.SeriesPage }))
);
const SearchPage = lazy(() =>
  import("@/pages/SearchPage").then((module) => ({ default: module.SearchPage }))
);
const TitlePage = lazy(() =>
  import("@/pages/TitlePage").then((module) => ({ default: module.TitlePage }))
);
const CommandPalette = lazy(() =>
  import("@/features/browse/CommandPalette").then((module) => ({ default: module.CommandPalette }))
);

export function AppShell({
  profile,
  onSwitchProfile,
}: {
  profile: Profile;
  onSwitchProfile: () => void;
}) {
  return (
    <SessionProvider profile={profile} onSwitchProfile={onSwitchProfile}>
      <PlaybackProvider>
        <ShellProvider>
          <Navigation />
        </ShellProvider>
      </PlaybackProvider>
    </SessionProvider>
  );
}

function Navigation() {
  const { overlayOpen } = useShell();
  const overlay = useRef(overlayOpen);
  overlay.current = overlayOpen;
  const blocked = useCallback(() => overlay.current, []);
  return (
    <NavProvider blocked={blocked}>
      <Frame />
    </NavProvider>
  );
}

function Frame() {
  useSpatialNavigation();
  const nav = useNav();
  const { section } = nav.state;
  const [visited, setVisited] = useState<ReadonlySet<SectionId>>(() => new Set([section]));
  const [pinned, setPinned] = useSidebarPinned();

  useEffect(() => {
    setVisited((v) => (v.has(section) ? v : new Set([...v, section])));
  }, [section]);

  // Pages belong to the playlist they were opened from.
  const { activeSourceId } = useSession();
  const shownSource = useRef(activeSourceId);
  const { resetAll } = nav;
  useEffect(() => {
    if (shownSource.current !== null && shownSource.current !== activeSourceId) resetAll();
    shownSource.current = activeSourceId;
  }, [activeSourceId, resetAll]);

  return (
    <div
      className="nova-app relative h-screen overflow-hidden bg-background text-foreground"
      data-sidebar-pinned={pinned || undefined}
    >
      <SideRail pinned={pinned} onPinnedChange={setPinned} />
      <main className="nova-stage" aria-label={SECTION_LABELS[section]}>
        {/* One flat, keyed list: a section visited later never shifts the
            screens of the others (which would remount them). */}
        {SECTIONS.filter((s) => visited.has(s)).flatMap((s) => {
          const stack = nav.state.stacks[s];
          return stack.map((entry, i) => {
            const active = s === section && i === stack.length - 1;
            return (
              <Screen key={entry.key} active={active} warp={i > 0} label={screenLabel(s, entry)}>
                <ScreenBody section={s} entry={entry} />
              </Screen>
            );
          });
        })}
        <div className="nova-stage-bar" data-tauri-drag-region>
          {nav.canGoBack && (
            <button type="button" className="nova-back" onClick={nav.back}>
              <ChevronLeftIcon className="h-5 w-5" strokeWidth={1.6} aria-hidden />
              Back
            </button>
          )}
        </div>
      </main>
      <ErrorBanner />
      <Palette />
      <FrameRateOverlay />
    </div>
  );
}

function screenLabel(section: SectionId, entry: Entry): string {
  switch (entry.route.kind) {
    case "root":
      return SECTION_LABELS[section];
    case "title":
      return entry.route.item.title;
    case "series":
      return entry.route.series.displayTitle;
  }
}

/// A screen's content. Memoized on its route: navigating elsewhere never
/// re-renders the screens that stay mounted underneath.
const ScreenBody = memo(function ScreenBody({
  section,
  entry,
}: {
  section: SectionId;
  entry: Entry;
}) {
  return (
    <BrowseBoundary resetKey={entry.key}>
      <FeatureBoundary label={screenLabel(section, entry)}>
        <Suspense fallback={<FeatureOpening label={screenLabel(section, entry)} />}>
          <ScreenContent section={section} entry={entry} />
        </Suspense>
      </FeatureBoundary>
    </BrowseBoundary>
  );
});

function ScreenContent({ section, entry }: { section: SectionId; entry: Entry }): ReactNode {
  const route = entry.route;
  switch (route.kind) {
    case "title":
      return <TitlePage item={route.item} />;
    case "series":
      return <SeriesPage series={route.series} />;
    case "root":
      switch (section) {
        case "home":
          return <HomeSection />;
        case "library":
          return <LibrarySection />;
        case "movies":
          return <MoviesSection />;
        case "series":
          return <SeriesSection />;
        case "live":
          return <LiveSection />;
        case "search":
          return <SearchPage />;
      }
  }
}

/// The session's last error, dismissable, over every screen.
function ErrorBanner() {
  const { setError } = useSession();
  const { error } = useSessionStatus();
  if (!error) return null;
  return (
    <div
      role="alert"
      className="nova-glass fixed bottom-6 left-1/2 z-40 flex max-w-xl -translate-x-1/2 items-start gap-3 rounded-2xl px-4 py-3 text-sm"
    >
      <AlertCircleIcon
        className="mt-0.5 h-4 w-4 shrink-0 text-destructive"
        strokeWidth={1.5}
        aria-hidden
      />
      <span className="flex-1 text-white/85">{error}</span>
      <button
        type="button"
        onClick={() => setError(null)}
        aria-label="Dismiss"
        className="rounded-md text-white/60 transition-colors hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <XIcon className="h-4 w-4" strokeWidth={1.5} aria-hidden />
      </button>
    </div>
  );
}

function Palette() {
  const session = useSession();
  const shell = useShell();
  const nav = useNav();
  const activate = useActivate();
  return (
    shell.paletteOpen && (
      <FeatureBoundary label="search" overlay onCancel={() => shell.setPaletteOpen(false)}>
        <Suspense
          fallback={<FeatureOverlay label="search" onCancel={() => shell.setPaletteOpen(false)} />}
        >
          <CommandPalette
            open={shell.paletteOpen}
            onOpenChange={shell.setPaletteOpen}
            profileId={session.profile.id}
            sourceId={session.activeSourceId}
            onActivate={activate}
            onGoToTab={nav.switchTo}
            onOpenSettings={shell.openSettings}
            onAddPlaylist={shell.openAddSource}
            onSwitchProfile={session.switchProfile}
            onRefresh={() => void session.refresh()}
            onSearchAll={(query) => {
              shell.setPaletteOpen(false);
              shell.requestSearch(query);
              nav.switchTo("search");
            }}
          />
        </Suspense>
      </FeatureBoundary>
    )
  );
}
