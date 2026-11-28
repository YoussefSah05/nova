//! The keyboard shortcut sheet, opened with "?" or the keyboard button.

import { useEffect, useRef } from "react";
import { X } from "@/components/icons";

import { cn } from "@/lib/utils";

import { PLAYER_SHORTCUTS } from "./playerShortcuts";

export function PlayerShortcutsSheet({
  open,
  isLive,
  onClose,
}: {
  open: boolean;
  isLive: boolean;
  onClose: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);

  // Focus moves into the sheet on open and back to where it was on close.
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    return () => previous?.focus?.();
  }, [open]);

  if (!open) return null;
  const shortcuts = PLAYER_SHORTCUTS.filter((s) => (isLive ? !s.vodOnly : !s.liveOnly));

  return (
    <div
      data-controls
      className="absolute inset-0 z-40 flex items-center justify-center bg-black/40 px-6 nova-fade-in"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="player-shortcuts-title"
        onKeyDown={(e) => {
          // The close button is the only focusable element: keep Tab on it.
          if (e.key === "Tab") {
            e.preventDefault();
            closeRef.current?.focus();
          }
        }}
        className="nova-glass w-full max-w-lg rounded-xl p-5 text-white shadow-2xl"
      >
        <div className="mb-3 flex items-center justify-between gap-4">
          <h2 id="player-shortcuts-title" className="font-display text-lg font-medium">
            Keyboard shortcuts
          </h2>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="Close keyboard shortcuts"
            className="rounded-full p-1.5 text-white/75 transition-colors hover:bg-white/15 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <dl className="grid grid-cols-[auto_1fr] items-center gap-x-5 gap-y-2 text-sm">
          {shortcuts.map((s) => (
            <div key={s.id} className="contents">
              <dt className="flex flex-wrap gap-1">
                {s.keys.map((k) => (
                  <kbd
                    key={k}
                    className={cn(
                      "min-w-7 rounded-md border border-white/15 bg-white/10 px-1.5 py-0.5",
                      "text-center font-sans text-xs text-white/90"
                    )}
                  >
                    {k}
                  </kbd>
                ))}
              </dt>
              <dd className="text-white/75">{s.label}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}
