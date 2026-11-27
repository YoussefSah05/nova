//! What every section shows before the first playlist: one sentence on what
//! Nova does with it, and one action.

import { Button } from "@/components/ui/button";
import { NovaMark } from "@/components/NovaLogo";
import { useSessionStatus } from "@/app/session";
import { useShell } from "@/app/shell";
import { ArrowUpRight, Film, Radio, Clapperboard } from "lucide-react";

export function NoPlaylist() {
  const { error } = useSessionStatus();
  const { openAddSource } = useShell();
  return (
    <div className="relative flex min-h-screen flex-col justify-center gap-10 overflow-hidden px-[var(--page-gutter)] pb-16 pt-28">
      <div aria-hidden className="nova-launch-art pointer-events-none opacity-50" />
      <div className="relative flex max-w-xl flex-col items-start gap-5">
        <NovaMark size={64} />
        <p className="nova-eyebrow">Your private screening room</p>
        <h1 className="font-display text-3xl font-medium leading-tight">
          Your library starts with a playlist
        </h1>
        <p className="max-w-md text-base leading-relaxed text-text-secondary">
          Add an M3U or Xtream playlist. Nova matches its films and shows, finds their artwork and
          builds your guide — all on this Mac.
        </p>
        {error && (
          <p role="alert" className="max-w-md text-sm text-destructive">
            {error}
          </p>
        )}
        <Button size="lg" onClick={openAddSource}>
          Add a playlist
          <ArrowUpRight size={16} strokeWidth={1.5} aria-hidden />
        </Button>
      </div>
      <ul
        aria-label="Your playlist in Nova"
        className="relative grid max-w-3xl gap-6 border-t border-border pt-8 sm:grid-cols-3"
      >
        {[
          { icon: Radio, title: "Live television", detail: "Your channels. A guide to what's on." },
          {
            icon: Film,
            title: "A personal cinema",
            detail: "Films with artwork and room to explore.",
          },
          {
            icon: Clapperboard,
            title: "Room for every series",
            detail: "Episodes and progress, together.",
          },
        ].map(({ icon: Icon, title, detail }) => (
          <li key={title} className="flex flex-col gap-3">
            <Icon size={20} strokeWidth={1.5} aria-hidden className="text-primary" />
            <p className="text-sm font-medium">{title}</p>
            <p className="text-xs leading-relaxed text-text-secondary">{detail}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}
