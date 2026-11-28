import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { LiquidMark } from "@/components/nova/LiquidMark";
import { SplitTitle } from "@/components/nova/SplitTitle";
import { PlusIcon, SlidersHorizontal, Check } from "lucide-react";
import type { Profile, ProfileOverview } from "@/types";
import { Button } from "@/components/ui/button";
import { Reveal, Stagger, StaggerItem } from "@/lib/motion";
import { ProfileCard } from "./ProfileCard";
import { CreateProfileModal } from "./CreateProfileModal";
import { IntelligenceStatus } from "./IntelligenceStatus";
import { LaunchBackdrop } from "./LaunchBackdrop";
import { ProfileRecoveryDialog } from "./ProfileRecoveryDialog";
import { greeting } from "./launch";
import { useConfirm } from "@/lib/confirm";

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
    <div className="relative isolate flex h-screen flex-col overflow-hidden">
      <LaunchBackdrop color={lit?.avatarColor} />

      <header
        data-tauri-drag-region="deep"
        className="relative z-10 flex h-[72px] shrink-0 items-center gap-3 pl-[var(--traffic-inset)] pr-6"
      >
        <div className="flex-1" />
        {profiles && profiles.length > 0 && (
          <Button
            size="sm"
            variant={managing ? "primary" : "glass"}
            disabled={openingId !== null}
            onClick={() => {
              setNotice(null);
              setManaging((m) => !m);
            }}
          >
            {managing ? (
              <Check className="h-4 w-4" strokeWidth={1.5} />
            ) : (
              <SlidersHorizontal className="h-4 w-4" strokeWidth={1.5} />
            )}
            {managing ? "Done" : "Manage profiles"}
          </Button>
        )}
      </header>

      <main className="flex min-h-0 flex-1 flex-col items-center justify-center gap-12 overflow-y-auto px-[var(--page-gutter)] pb-8">
        {empty ? (
          <Reveal className="flex max-w-xl flex-col items-center gap-5 text-center">
            <LiquidMark size={112} once={4} label="Nova" className="mb-2" />
            <SplitTitle
              text="Welcome to Nova"
              className="nova-hero-title text-[length:var(--text-display)]"
            />
            <p className="max-w-md text-[15px] leading-relaxed text-text-secondary">
              {loadFailed
                ? "Your profiles couldn’t be read. You can still create a new one."
                : "Create a profile to bring your playlists, progress and on-device intelligence together."}
            </p>
            {loadFailed ? (
              <div className="mt-2 flex gap-3">
                <Button size="lg" onClick={retryLoad}>
                  Try again
                </Button>
                <Button variant="secondary" onClick={() => setShowCreate(true)}>
                  <PlusIcon className="h-4 w-4" strokeWidth={1.5} />
                  Create a new profile
                </Button>
              </div>
            ) : (
              <Button size="lg" className="mt-2" onClick={() => setShowCreate(true)}>
                <PlusIcon className="h-4 w-4" strokeWidth={1.5} />
                Create your profile
              </Button>
            )}
          </Reveal>
        ) : (
          <>
            <Reveal className="flex flex-col items-center gap-4 text-center">
              <LiquidMark size={96} once={4} label="Nova" />
              <SplitTitle
                text={managing ? "Manage profiles" : "Who’s watching?"}
                className="nova-hero-title text-[length:var(--text-display)]"
              />
              <p className="text-[15px] text-text-secondary">
                {managing
                  ? "Choose a profile to edit or remove."
                  : `${greeting()}. Pick up where you left off.`}
              </p>
              {notice && (
                <p role="alert" className="text-sm text-rose-300">
                  {notice}
                </p>
              )}
            </Reveal>

            {profiles === null ? (
              <div className="flex gap-10" aria-label="Loading profiles" role="status">
                {[0, 1].map((i) => (
                  <div
                    key={i}
                    className="nova-shimmer h-[168px] w-[168px] rounded-[32px] bg-white/[0.06]"
                  />
                ))}
              </div>
            ) : (
              <Stagger className="-mx-12 -mb-16 -mt-12 flex max-w-full gap-10 overflow-x-auto px-12 pb-16 pt-12">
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
                    <button
                      type="button"
                      onClick={() => setShowCreate(true)}
                      disabled={openingId !== null}
                      className="group flex w-[184px] flex-col items-center gap-4 rounded-[28px] text-center focus-visible:outline-none disabled:opacity-40"
                    >
                      <span className="nova-glass-control relative flex h-[168px] w-[168px] items-center justify-center rounded-[32px] text-white/70 transition-[transform,color] duration-300 ease-[var(--ease-enter)] group-hover:-translate-y-1.5 group-hover:text-white group-focus-visible:-translate-y-1.5 group-focus-visible:ring-2 group-focus-visible:ring-white/90 group-focus-visible:ring-offset-4 group-focus-visible:ring-offset-[var(--color-ink-0)] motion-reduce:transform-none">
                        <PlusIcon className="h-10 w-10" strokeWidth={1.25} aria-hidden />
                      </span>
                      <span className="text-[17px] font-semibold text-text-secondary transition-colors group-hover:text-foreground">
                        Add profile
                      </span>
                    </button>
                  </StaggerItem>
                )}
              </Stagger>
            )}
          </>
        )}
      </main>

      <footer className="relative flex shrink-0 justify-center px-[var(--page-gutter)] pb-10">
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
