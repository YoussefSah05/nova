import { Component, useRef, useState, type ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Button } from "@/components/ui/button";

interface Props {
  label: string;
  children: ReactNode;
  overlay?: boolean;
  onCancel?: () => void;
}

/** Local code loading can fail after an interrupted app update. Never leave a blank shell. */
export class FeatureBoundary extends Component<Props, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    const { label, overlay, onCancel } = this.props;
    return overlay ? (
      <FeatureOverlay label={label} failed onCancel={onCancel} />
    ) : (
      <div
        role="alert"
        className="flex min-h-[50vh] flex-col items-start justify-center gap-4 px-[var(--page-gutter)] pt-[var(--page-top)] pb-12"
      >
        <p className="nova-eyebrow">Let’s try that again</p>
        <h1 className="font-display text-2xl">Couldn’t open {label}</h1>
        <p className="max-w-md text-sm leading-relaxed text-text-secondary">
          Reload Nova to try again. Your saved library stays on this Mac.
        </p>
        <RecoveryActions onCancel={onCancel} />
      </div>
    );
  }
}

export function FeatureOpening({ label, onCancel }: { label: string; onCancel?: () => void }) {
  return (
    <div
      role="status"
      aria-label={`Opening ${label}`}
      className="flex min-h-[50vh] flex-col justify-center gap-4 px-[var(--page-gutter)] pt-[var(--page-top)] pb-12"
    >
      <p className="nova-eyebrow">One moment</p>
      <p className="font-display text-2xl">Opening {label}</p>
      <span aria-hidden className="nova-shimmer h-1 w-32 rounded bg-primary/20" />
      {onCancel && (
        <Button className="self-start" variant="secondary" onClick={onCancel}>
          Go back
        </Button>
      )}
    </div>
  );
}

/** Loading/cancel and failure/reload share the real overlay's keyboard contract. */
export function FeatureOverlay({
  label,
  onCancel,
  failed = false,
}: {
  label: string;
  onCancel?: () => void;
  failed?: boolean;
}) {
  const [previousFocus] = useState(() => document.activeElement);
  const cancelled = useRef(false);
  const cancel = () => {
    cancelled.current = true;
    onCancel?.();
  };
  return (
    <Dialog.Root open onOpenChange={(open) => !open && cancel()}>
      <Dialog.Portal>
        <Dialog.Overlay className="nova-fade-in fixed inset-0 z-50 bg-background/95" />
        <Dialog.Content
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (!cancelled.current) return;
            if (
              previousFocus instanceof HTMLElement &&
              previousFocus.isConnected &&
              !previousFocus.closest("[inert]")
            )
              previousFocus.focus();
          }}
          onInteractOutside={(event) => event.preventDefault()}
          className="nova-glass nova-fade-in fixed left-1/2 top-1/2 z-50 flex w-[calc(100vw-32px)] max-w-md -translate-x-1/2 -translate-y-1/2 flex-col gap-4 rounded-2xl p-8 outline-none"
        >
          <p className="nova-eyebrow">{failed ? "Let’s try that again" : "One moment"}</p>
          <Dialog.Title className="font-display text-2xl">
            {failed ? `Couldn’t open ${label}` : `Opening ${label}`}
          </Dialog.Title>
          <Dialog.Description className="text-sm leading-relaxed text-text-secondary">
            {failed
              ? "Reload Nova to try again. Your saved library stays on this Mac."
              : "Getting everything ready. You can cancel and return whenever you like."}
          </Dialog.Description>
          {failed ? (
            <RecoveryActions onCancel={onCancel ? cancel : undefined} />
          ) : (
            <>
              <span
                role="status"
                aria-label={`Opening ${label}`}
                className="nova-shimmer h-1 w-full rounded bg-primary/20"
              />
              {onCancel && (
                <Button variant="secondary" onClick={cancel}>
                  Cancel
                </Button>
              )}
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function RecoveryActions({ onCancel }: { onCancel?: () => void }) {
  return (
    <div className="flex flex-wrap gap-3 pt-2">
      {onCancel && (
        <Button variant="secondary" onClick={onCancel}>
          Go back
        </Button>
      )}
      <Button onClick={() => window.location.reload()}>Reload Nova</Button>
    </div>
  );
}
