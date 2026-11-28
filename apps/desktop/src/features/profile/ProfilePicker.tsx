//! The NOVA launch: who's watching, in the Spatial language. Profiles are lit
//! worlds on one orbital arc; the tagline lives here (onboarding), not on
//! every screen. Loading, empty, unreadable, opening and manage states are
//! all designed; the model status sits quietly at the foot.

import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { PlusIcon, SlidersHorizontal, Check } from "@/components/icons";
import type { Profile, ProfileOverview } from "@/types";
import { NovaLogo } from "@/components/NovaLogo";
import { Reveal, Stagger, StaggerItem } from "@/lib/motion";
import { ProfileCard } from "./ProfileCard";
import { CreateProfileModal } from "./CreateProfileModal";
import { IntelligenceStatus } from "./IntelligenceStatus";
import { LaunchBackdrop } from "./LaunchBackdrop";
import { ProfileRecoveryDialog } from "./ProfileRecoveryDialog";
import { greeting } from "./launch";
import { useConfirm } from "@/lib/confirm";
import "@/features/orbit/orbit.css";
import "./launch.css";

interface ProfilePickerProps {
  onSelect: (profile: Profile) => void;
}

/// Most-recently-used first; never-used profiles trail by creation order.
function byRecency(a: Profile, b: Profile): number {
  return (b.lastUsedAt ?? -1) - (a.lastUsedAt ?? -1) || a.createdAt - b.createdAt;
}

export function ProfilePicker({ onSelect }: ProfilePickerProps) {
  const confirm = useConfirm();
  const [profiles, setProfiles] = useState<Profile[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [overviews, setOverviews] = useState<Record<string, ProfileOverview | null>>({});
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<Profile | null>(null);
  const [managing, setManaging] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [recovery, setRecovery] = useState<Profile | null>(null);
  const selecting = useRef(false);

  const [attempt, setAttempt] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [lit, setLit] = useState<Profile | null>(null);

  useEffect(() => {
    let cancelled = false;
    invoke<Profile[]>("list_profiles")
      .then((list) => {
        if (cancelled) return;
        setLoadFailed(false);
        setProfiles([...list].sort(byRecency));
        // Warm each profile's at-a-glance overview (also pre-opens its DB, so the
        // subsequent select is instant). Failures are silent — the card still shows.
        for (const p of list) {
          void invoke<ProfileOverview>("get_profile_overview", { profileId: p.id })
            .then((ov) => !cancelled && setOverviews((m) => ({ ...m, [p.id]: ov })))
            .catch(() => !cancelled && setOverviews((m) => ({ ...m, [p.id]: null })));
        }
      })
      .catch(() => {
        if (cancelled) return;
        setProfiles([]);
        setLoadFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  function retryLoad() {
    setProfiles(null);
    setAttempt((n) => n + 1);
  }

  async function handleCreate(name: string, avatarColor: string) {
    const profile = await invoke<Profile>("create_profile", { name, avatarColor });
    setProfiles((prev) => [...(prev ?? []), profile].sort(byRecency));
    setLoadFailed(false);
    setShowCreate(false);
  }

  async function handleEditConfirm(name: string, avatarColor: string) {
    if (!editing) return;
    const updated = await invoke<Profile>("update_profile", {
      id: editing.id,
      name,
      avatarColor,
    });
    setProfiles(
      (prev) => prev?.map((p) => (p.id === updated.id ? updated : p)).sort(byRecency) ?? null
    );
    setEditing(null);
  }

  async function handleDelete(profile: Profile) {
    const yes = await confirm({
      title: `Delete “${profile.name}”?`,
      description:
        "Its playlists, library, watch history and settings are deleted from this Mac. Shared models and artwork stay.",
      confirmLabel: "Delete profile",
      destructive: true,
    });
    if (!yes) return;
    setDeletingId(profile.id);
    try {
      await invoke("delete_profile", { id: profile.id });
      setNotice(null);
      const next = profiles?.filter((p) => p.id !== profile.id) ?? null;
      setProfiles(next);
      if (next?.length === 0) setManaging(false);
    } catch {
      setNotice(`${profile.name} couldn’t be removed. Try again.`);
    } finally {
      setDeletingId(null);
    }
  }

  async function handleSelect(profile: Profile) {
    if (selecting.current) return;
    selecting.current = true;
    setOpeningId(profile.id);
    try {
      const selected = await invoke<Profile>("select_profile", { id: profile.id });
      onSelect(selected);
    } catch {
      setRecovery(profile);
    } finally {
      selecting.current = false;
      setOpeningId(null);
    }
  }

  const empty = profiles !== null && profiles.length === 0;

  return (
    <div className="launch">
      <LaunchBackdrop color={lit?.avatarColor} />

      <header data-tauri-drag-region="deep" className="launch-header">
        <NovaLogo height={34} />
        <span className="launch-tagline">Beyond watching.</span>
        <div className="flex-1" />
        {profiles && profiles.length > 0 && (
          <button
            type="button"
            className={managing ? "orbit-button is-primary is-small" : "orbit-button is-small"}
            disabled={openingId !== null}
            aria-pressed={managing}
            onClick={() => {
              setNotice(null);
              setManaging((m) => !m);
            }}
          >
            {managing ? (
              <Check className="h-4 w-4" strokeWidth={1.6} aria-hidden />
            ) : (
              <SlidersHorizontal className="h-4 w-4" strokeWidth={1.6} aria-hidden />
            )}
            {managing ? "Done" : "Manage profiles"}
          </button>
        )}
      </header>

      <main className="launch-main">
        {empty ? (
          <Reveal className="launch-intro">
            <p className="launch-eyebrow">{loadFailed ? "Profiles unavailable" : "First launch"}</p>
            <h1 className="launch-title">Welcome to Nova</h1>
            <p className="launch-lede">
              {loadFailed
                ? "Your profiles couldn’t be read. You can still create a new one."
                : "Create a profile to bring your playlists, progress and on-device intelligence together."}
            </p>
            {loadFailed ? (
              <div className="mt-4 flex flex-wrap justify-center gap-3">
                <button type="button" className="orbit-button is-primary" onClick={retryLoad}>
                  Try again
                </button>
                <button type="button" className="orbit-button" onClick={() => setShowCreate(true)}>
                  <PlusIcon className="h-4 w-4" strokeWidth={1.6} aria-hidden />
                  Create a new profile
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="orbit-button is-primary mt-4"
                onClick={() => setShowCreate(true)}
              >
                <PlusIcon className="h-4 w-4" strokeWidth={1.6} aria-hidden />
                Create your profile
              </button>
            )}
          </Reveal>
        ) : (
          <>
            <Reveal className="launch-intro">
              <p className="launch-eyebrow">{managing ? "Profiles" : greeting()}</p>
              <h1 className="launch-title">{managing ? "Manage profiles" : "Who’s watching?"}</h1>
              <p className="launch-lede">
                {managing ? "Choose a profile to edit or remove." : "Pick up where you left off."}
              </p>
              {notice && (
                <p role="alert" className="text-sm text-[#ff8a94]">
                  {notice}
                </p>
              )}
            </Reveal>

            {profiles === null ? (
              <div className="flex gap-11" aria-label="Loading profiles" role="status">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="launch-skeleton nova-shimmer" />
                ))}
              </div>
            ) : (
              <Stagger className="launch-worlds">
                {profiles.map((p) => (
                  <StaggerItem key={p.id} className="shrink-0">
                    <ProfileCard
                      profile={p}
                      overview={overviews[p.id]}
                      managing={managing}
                      opening={openingId === p.id}
                      dimmed={openingId !== null && openingId !== p.id}
                      onClick={handleSelect}
                      onEdit={setEditing}
                      onDelete={handleDelete}
                      isDeleting={deletingId === p.id}
                      onLight={setLit}
                    />
                  </StaggerItem>
                ))}
                {!managing && (
                  <StaggerItem className="shrink-0">
                    <div className="launch-world launch-add">
                      <button
                        type="button"
                        onClick={() => setShowCreate(true)}
                        disabled={openingId !== null}
                        className="launch-world-button disabled:opacity-40"
                      >
                        <span className="launch-globe" aria-hidden>
                          <PlusIcon className="h-10 w-10" strokeWidth={1.2} />
                        </span>
                        <span className="launch-name text-[var(--nova-muted)]">Add profile</span>
                      </button>
                    </div>
                  </StaggerItem>
                )}
              </Stagger>
            )}
          </>
        )}
      </main>

      <footer className="launch-footer">
        <IntelligenceStatus />
      </footer>

      {recovery && (
        <ProfileRecoveryDialog
          key={recovery.id}
          profile={recovery}
          onClose={() => setRecovery(null)}
          onRecovered={(copy) =>
            setProfiles((previous) => [...(previous ?? []), copy].sort(byRecency))
          }
          onOpen={(copy) => {
            setRecovery(null);
            void handleSelect(copy);
          }}
        />
      )}
      {showCreate && (
        <CreateProfileModal onConfirm={handleCreate} onCancel={() => setShowCreate(false)} />
      )}
      {editing && (
        <CreateProfileModal
          title="Edit Profile"
          submitLabel="Save"
          initialName={editing.name}
          initialColor={editing.avatarColor}
          onConfirm={handleEditConfirm}
          onCancel={() => setEditing(null)}
        />
      )}
    </div>
  );
}
