//! What every section shows before the first playlist: the universe is empty
//! until a playlist fills it. One sentence on what Nova does with it, one
//! action, and the three worlds the playlist opens (Live, Movies, Series).

import { ArrowUpRight, Clapperboard, Film, Radio } from "@/components/icons";

import { useSessionStatus } from "@/app/session";
import { useShell } from "@/app/shell";
import { LaunchBackdrop } from "@/features/profile/LaunchBackdrop";
import "@/features/orbit/orbit.css";
import "@/features/profile/launch.css";

const WORLDS = [
  { icon: Radio, title: "Live", detail: "Your channels, with what's on now and next." },
  { icon: Film, title: "Movies", detail: "A cinema corridor, artwork and all." },
  { icon: Clapperboard, title: "Series", detail: "Seasons, episodes and where you stopped." },
];

export function NoPlaylist() {
  const { error } = useSessionStatus();
  const { openAddSource } = useShell();
  return (
    <div className="relative flex min-h-screen flex-col items-center justify-center gap-14 overflow-hidden px-[var(--page-gutter)] pb-16 pt-[calc(var(--nova-header)+48px)]">
      <LaunchBackdrop />
      <div className="launch-intro">
        <p className="launch-eyebrow">Your universe</p>
        <h1 className="launch-title">Starts with a playlist</h1>
        <p className="launch-lede">
          Add an M3U or Xtream playlist. Nova matches its films and shows, finds their artwork and
          builds your guide, all on this Mac.
        </p>
        {error && (
          <p role="alert" className="max-w-md text-sm text-[#ff8a94]">
            {error}
          </p>
        )}
        <button type="button" className="orbit-button is-primary mt-4" onClick={openAddSource}>
          Add a playlist
          <ArrowUpRight size={18} strokeWidth={1.6} aria-hidden />
        </button>
      </div>
      <ul aria-label="What a playlist opens" className="grid w-full max-w-4xl gap-5 sm:grid-cols-3">
        {WORLDS.map(({ icon: Icon, title, detail }) => (
          <li
            key={title}
            className="flex flex-col items-center gap-3 rounded-[18px] border border-[rgba(255,193,138,0.16)] bg-[rgba(22,25,34,0.55)] px-6 py-7 text-center shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]"
          >
            <span className="grid h-12 w-12 place-items-center rounded-full border border-[rgba(255,193,138,0.4)] text-[var(--nova-starlight)] shadow-[0_0_24px_rgba(255,193,138,0.14)]">
              <Icon size={20} strokeWidth={1.5} aria-hidden />
            </span>
            <p className="m-0 text-[13px] font-semibold uppercase tracking-[0.28em] text-[var(--nova-text)]">
              {title}
            </p>
            <p className="m-0 text-[14px] leading-relaxed text-[var(--nova-muted)]">{detail}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}
