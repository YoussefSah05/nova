//! Overlay state (`shell.ts`) plus the Settings and Add-playlist modals.
//! The command palette is rendered by the shell, which knows navigation.

import { lazy, Suspense, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";

import { FeatureBoundary, FeatureOverlay } from "@/components/FeatureBoundary";
import { onMenuCommand } from "@/lib/menuCommands";
import { usePlaying } from "./playback";
import { useSession } from "./session";
import { onSettingsRequest, type SettingsTarget } from "@/lib/settingsRequests";
import { ShellContext, type SearchRequest, type Shell } from "./shell";

const AddSourceModal = lazy(() =>
  import("@/features/source/AddSourceModal").then((module) => ({ default: module.AddSourceModal }))
);
const SettingsModal = lazy(() =>
  import("@/features/settings/SettingsModal").then((module) => ({ default: module.SettingsModal }))
);

export function ShellProvider({ children }: { children: ReactNode }) {
  const session = useSession();
  const playing = usePlaying();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTarget, setSettingsTarget] = useState<SettingsTarget | null>(null);
  const [addSourceOpen, setAddSourceOpen] = useState(false);
  const [searchRequest, setSearchRequest] = useState<SearchRequest | null>(null);
  const requestSearch = useCallback(
    (query: string) => setSearchRequest((last) => ({ query, seq: (last?.seq ?? 0) + 1 })),
    []
  );

  // ⌘K anywhere (except over the player) toggles the palette.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === "k" &&
        !playing &&
        !settingsOpen &&
        !addSourceOpen
      ) {
        e.preventDefault();
        setPaletteOpen((open) => !open);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [playing, settingsOpen, addSourceOpen]);

  // Settings opened at one place from outside the shell (the player's audio
  // menu: "Set up AI dub"). It opens over the player.
  useEffect(
    () =>
      onSettingsRequest((target) => {
        setPaletteOpen(false);
        setSettingsTarget(target);
        setSettingsOpen(true);
      }),
    []
  );

  // The menu bar (File › Add Playlist, View › Search, Nova › Settings).
  useEffect(
    () =>
      onMenuCommand((command) => {
        if (playing) return;
        if (command === "search" && !settingsOpen && !addSourceOpen) setPaletteOpen((o) => !o);
        else if (command === "settings") setSettingsOpen(true);
        else if (command === "add-playlist" && session.profile) setAddSourceOpen(true);
      }),
    [playing, settingsOpen, addSourceOpen, session.profile]
  );

  const value = useMemo<Shell>(
    () => ({
      paletteOpen,
      setPaletteOpen,
      openSettings: () => {
        setSettingsTarget(null);
        setSettingsOpen(true);
      },
      openAddSource: () => setAddSourceOpen(true),
      overlayOpen: paletteOpen || settingsOpen || addSourceOpen || playing,
      searchRequest,
      requestSearch,
    }),
    [paletteOpen, settingsOpen, addSourceOpen, playing, searchRequest, requestSearch]
  );

  return (
    <ShellContext.Provider value={value}>
      {children}
      {addSourceOpen && (
        <FeatureBoundary label="playlist setup" overlay onCancel={() => setAddSourceOpen(false)}>
          <Suspense
            fallback={
              <FeatureOverlay label="playlist setup" onCancel={() => setAddSourceOpen(false)} />
            }
          >
            <AddSourceModal
              profileId={session.profile.id}
              onDone={() => {
                setAddSourceOpen(false);
                void session.sourceAdded();
              }}
              onCancel={() => setAddSourceOpen(false)}
            />
          </Suspense>
        </FeatureBoundary>
      )}
      {settingsOpen && (
        <FeatureBoundary label="settings" overlay onCancel={() => setSettingsOpen(false)}>
          <Suspense
            fallback={<FeatureOverlay label="settings" onCancel={() => setSettingsOpen(false)} />}
          >
            <SettingsModal
              key={`${session.profile.id}:${settingsTarget ?? ""}`}
              profile={session.profile}
              target={settingsTarget}
              onClose={() => setSettingsOpen(false)}
              onSwitchProfile={session.switchProfile}
              onProfileUpdated={session.setProfile}
              onSourcesChanged={session.reloadSources}
              onAddSource={() => {
                setSettingsOpen(false);
                setAddSourceOpen(true);
              }}
            />
          </Suspense>
        </FeatureBoundary>
      )}
    </ShellContext.Provider>
  );
}
