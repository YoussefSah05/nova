import { useId, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";

const PALETTE = [
  { value: "#b7792b", name: "Amber" },
  { value: "#956347", name: "Copper" },
  { value: "#676e51", name: "Olive" },
  { value: "#376f73", name: "Teal" },
  { value: "#4e648b", name: "Slate blue" },
  { value: "#7f5c82", name: "Plum" },
  { value: "#9e5361", name: "Rose" },
  { value: "#746e66", name: "Stone" },
];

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
  const [color, setColor] = useState(initialColor ?? PALETTE[0].value);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nameId = useId();
  const errorId = useId();
  const [previousFocus] = useState(() => document.activeElement);
  const colors =
    initialColor && !PALETTE.some((item) => item.value === initialColor)
      ? [{ value: initialColor, name: "Current colour" }, ...PALETTE]
      : PALETTE;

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
        <Dialog.Overlay className="nova-fade-in fixed inset-0 z-50 bg-background/80 backdrop-blur-sm" />
        <Dialog.Content
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (previousFocus instanceof HTMLElement && previousFocus.isConnected)
              previousFocus.focus();
          }}
          className="nova-glass nova-fade-in fixed left-1/2 top-1/2 z-50 max-h-[calc(100dvh-32px)] w-[calc(100vw-32px)] max-w-md -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl p-8 outline-none"
          onInteractOutside={(event) => loading && event.preventDefault()}
        >
          <form onSubmit={handleSubmit} className="flex flex-col gap-6" aria-busy={loading}>
            <div>
              <p className="nova-eyebrow mb-2">A space of your own</p>
              <Dialog.Title className="font-display text-2xl font-medium">{title}</Dialog.Title>
              <Dialog.Description className="mt-2 text-sm leading-relaxed text-text-secondary">
                Your playlists, saved titles and watch progress stay together in this profile.
              </Dialog.Description>
            </div>

            <div className="flex flex-col gap-1.5">
              <label
                htmlFor={nameId}
                className="text-xs font-medium text-text-secondary uppercase tracking-wider"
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
                  "rounded-lg border border-input bg-white/[0.04] px-3 py-2 text-sm text-white placeholder-white/30",
                  "outline-none transition-colors focus:ring-2 focus:ring-ring",
                  error && "border-red-500"
                )}
              />
              {error && (
                <p id={errorId} role="alert" className="text-sm text-red-400">
                  {error}
                </p>
              )}
            </div>

            <div className="flex flex-col gap-2">
              <p
                id={`${nameId}-colour`}
                className="text-xs font-medium text-text-secondary uppercase tracking-wider"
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
                      "h-10 w-10 rounded-xl transition-transform disabled:opacity-50",
                      color === c.value
                        ? "scale-105 ring-2 ring-white ring-offset-2 ring-offset-background"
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
