import { useId, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import "@/features/browse/palette.css";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { AVATAR_PALETTE, avatarChoices } from "./avatarPalette";

interface CreateProfileModalProps {
  onConfirm: (name: string, avatarColor: string) => Promise<void>;
  onCancel: () => void;
  /// When editing, prefill the form and relabel it.
  initialName?: string;
  initialColor?: string;
  title?: string;
  submitLabel?: string;
}

export function CreateProfileModal({
  onConfirm,
  onCancel,
  initialName,
  initialColor,
  title = "New Profile",
  submitLabel = "Create",
}: CreateProfileModalProps) {
  const [name, setName] = useState(initialName ?? "");
  const [color, setColor] = useState(initialColor ?? AVATAR_PALETTE[0].value);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nameId = useId();
  const errorId = useId();
  const [previousFocus] = useState(() => document.activeElement);
  const colors = avatarChoices(initialColor);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (loading) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setError("Name is required.");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      await onConfirm(trimmed, color);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
      setLoading(false);
    }
  }

  return (
    <Dialog.Root open onOpenChange={(open) => !open && !loading && onCancel()}>
      <Dialog.Portal>
        <Dialog.Overlay className="nova-fade-in nova-palette-scrim fixed inset-0 z-50" />
        <Dialog.Content
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (previousFocus instanceof HTMLElement && previousFocus.isConnected)
              previousFocus.focus();
          }}
          className="nova-palette nova-fade-in fixed left-1/2 top-1/2 z-50 max-h-[calc(100dvh-32px)] w-[calc(100vw-32px)] max-w-[480px] -translate-x-1/2 -translate-y-1/2 overflow-y-auto p-9 outline-none"
          onInteractOutside={(event) => loading && event.preventDefault()}
        >
          <form onSubmit={handleSubmit} className="flex flex-col gap-6" aria-busy={loading}>
            <div>
              <p className="mb-3 text-[12px] font-semibold uppercase tracking-[0.32em] text-[var(--nova-starlight)]">
                A space of your own
              </p>
              <Dialog.Title className="m-0 text-[30px] font-light tracking-[0.02em] text-[var(--nova-text)]">
                {title}
              </Dialog.Title>
              <Dialog.Description className="mt-2 text-[15px] leading-relaxed text-[var(--nova-muted)]">
                Your playlists, saved titles and watch progress stay together in this profile.
              </Dialog.Description>
            </div>

            <div className="flex flex-col gap-1.5">
              <label
                htmlFor={nameId}
                className="text-[11px] font-semibold uppercase tracking-[0.28em] text-[var(--nova-muted)]"
              >
                Name
              </label>
              <input
                id={nameId}
                autoFocus
                type="text"
                maxLength={32}
                value={name}
                disabled={loading}
                aria-invalid={!!error}
                aria-describedby={error ? errorId : undefined}
                onChange={(e) => {
                  setName(e.target.value);
                  setError(null);
                }}
                placeholder="e.g. Alex"
                className={cn(
                  "h-12 rounded-full border border-[rgba(245,243,240,0.18)] bg-[rgba(9,10,15,0.55)] px-5 text-[15px] text-[var(--nova-text)] placeholder:text-[rgba(182,184,194,0.6)]",
                  "outline-none transition-colors focus-visible:border-[rgba(255,193,138,0.6)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--nova-focus)]",
                  error && "border-[#ff8a80]"
                )}
              />
              {error && (
                <p id={errorId} role="alert" className="text-sm text-[#ff8a80]">
                  {error}
                </p>
              )}
            </div>

            <div className="flex flex-col gap-2">
              <p
                id={`${nameId}-colour`}
                className="text-[11px] font-semibold uppercase tracking-[0.28em] text-[var(--nova-muted)]"
              >
                Colour
              </p>
              <div
                className="flex flex-wrap gap-2"
                role="group"
                aria-labelledby={`${nameId}-colour`}
              >
                {colors.map((c) => (
                  <button
                    key={c.value}
                    type="button"
                    onClick={() => setColor(c.value)}
                    disabled={loading}
                    aria-pressed={color === c.value}
                    className={cn(
                      "h-11 w-11 rounded-full shadow-[inset_0_1px_0_rgba(255,255,255,0.3),inset_0_-8px_14px_rgba(0,0,0,0.25)] transition-transform duration-150 disabled:opacity-50 motion-reduce:transform-none",
                      "focus-visible:outline-2 focus-visible:outline-offset-3 focus-visible:outline-[var(--nova-focus)]",
                      color === c.value
                        ? "scale-105 ring-2 ring-[var(--nova-starlight)] ring-offset-[3px] ring-offset-[#12141b]"
                        : "hover:scale-105"
                    )}
                    style={{ backgroundColor: c.value }}
                    aria-label={c.name}
                  />
                ))}
              </div>
            </div>

            <div className="flex gap-3 pt-1">
              <Button
                type="button"
                variant="secondary"
                onClick={onCancel}
                disabled={loading}
                className="flex-1"
              >
                Cancel
              </Button>
              <Button type="submit" disabled={loading} className="flex-1">
                {loading ? "Saving…" : submitLabel}
              </Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
