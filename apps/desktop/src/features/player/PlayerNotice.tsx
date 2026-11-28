//! A short notice at the top of the video when the viewer changes the volume,
//! speed, captions or audio track, so the change is visible even when the
//! controls are hidden.

import { X } from "@/components/icons";
import { usePlayerOverlayFocus } from "./playerOverlayFocus";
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
            "px-4 py-1.5 text-[13px] font-medium uppercase tracking-[0.18em] tabular-nums text-white [text-shadow:0_1px_10px_rgba(0,0,0,0.85)]",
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

export function ChannelSwitchError({
  message,
  onDismiss,
}: {
  message: string;
  onDismiss: () => void;
}) {
  const focus = usePlayerOverlayFocus<HTMLDivElement>();
  const dismiss = () => {
    focus.restoreFocus();
    onDismiss();
  };
  return (
    <div
      ref={focus.ref}
      data-controls
      role="status"
      className="nova-glass absolute inset-x-6 top-28 z-30 flex items-center gap-3 rounded-xl p-4 text-sm"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        dismiss();
      }}
    >
      <p className="flex-1">{message}</p>
      <button
        type="button"
        aria-label="Dismiss channel switching error"
        onClick={dismiss}
        className="og-action is-icon is-quiet is-small"
      >
        <X className="h-4 w-4" strokeWidth={1.5} />
      </button>
    </div>
  );
}
