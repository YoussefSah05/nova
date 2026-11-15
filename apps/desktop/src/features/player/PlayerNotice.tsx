//! A short notice at the top of the video when the viewer changes the volume,
//! speed, captions or audio track, so the change is visible even when the
//! controls are hidden.

import { cn } from "@/lib/utils";

import type { Notice } from "./usePlayerNotice";

export function PlayerNotice({ notice }: { notice: Notice | null }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none absolute inset-x-0 top-20 z-30 flex justify-center px-6"
    >
      {notice && (
        <span
          key={notice.id}
          className={cn(
            "nova-glass rounded-full px-4 py-1.5 text-sm font-medium tabular-nums text-white",
            notice.leaving
              ? "animate-[nova-notice-out_150ms_var(--ease-exit)_forwards]"
              : "animate-[nova-notice-in_200ms_var(--ease-enter)]"
          )}
        >
          {notice.text}
        </span>
      )}
    </div>
  );
}
