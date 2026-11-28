//! A write-only API key field: enter and save a key, then see only that one is
//! saved (with its last 4 characters) and replace or remove it. The key itself
//! never comes back from Rust (`ProfileSettingsView`).
import { useState, type ReactNode } from "react";

import { useConfirm } from "@/lib/confirm";
import { SettingsButton, TextInput } from "../SettingsUI";

export interface CredentialFieldProps {
  /// Visible label ("API Read Access Token").
  label: string;
  /// Service name for accessible names and messages ("TMDB").
  service: string;
  placeholder: string;
  /// What the credential is called ("token" for TMDB, "key" for fanart.tv).
  noun?: string;
  configured: boolean;
  hint: string | null;
  onSave: (credential: string) => Promise<void>;
  onRemove: () => Promise<void>;
  /// What stops working once the key is removed.
  removeDescription: string;
  help: ReactNode;
}

export function CredentialField({
  label,
  service,
  placeholder,
  noun = "key",
  configured,
  hint,
  onSave,
  onRemove,
  removeDescription,
  help,
}: CredentialFieldProps) {
  const confirm = useConfirm();
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await onSave(draft);
      setDraft("");
      setEditing(false);
    } catch {
      setError(`The ${service} ${noun} could not be saved. Check it and try again.`);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    const yes = await confirm({
      title: `Remove the ${service} ${noun}?`,
      description: removeDescription,
      confirmLabel: `Remove ${noun}`,
      destructive: true,
    });
    if (!yes) return;
    setBusy(true);
    setError(null);
    try {
      await onRemove();
      setDraft("");
      setEditing(false);
    } catch {
      setError(`The ${service} ${noun} could not be removed. Try again.`);
    } finally {
      setBusy(false);
    }
  };

  const showInput = !configured || editing;
  return (
    <div className="py-3" role="group" aria-label={`${service} credential`}>
      <p className="mb-1.5 text-sm font-medium text-white">{label}</p>
      {showInput ? (
        <div className="flex items-center gap-2">
          <TextInput
            secret
            value={draft}
            onChange={setDraft}
            placeholder={placeholder}
            ariaLabel={`${service} ${label}`}
          />
          <SettingsButton
            variant="primary"
            onClick={() => void save()}
            disabled={draft.trim() === "" || busy}
          >
            {busy ? "Saving…" : "Save"}
          </SettingsButton>
          {configured && (
            <SettingsButton
              onClick={() => {
                setDraft("");
                setError(null);
                setEditing(false);
              }}
            >
              Cancel
            </SettingsButton>
          )}
        </div>
      ) : (
        <div className="flex items-center gap-2">
          <span
            className="flex-1 font-mono text-sm text-white/70"
            aria-label={`Saved ${service} ${noun}`}
          >
            {noun === "token" ? "Token" : "Key"} saved ••••{hint}
          </span>
          <SettingsButton disabled={busy} onClick={() => setEditing(true)}>
            Replace
          </SettingsButton>
          <SettingsButton variant="danger" disabled={busy} onClick={() => void remove()}>
            Remove
          </SettingsButton>
        </div>
      )}
      {error && (
        <p role="alert" className="mt-1.5 text-xs text-rose-300">
          {error}
        </p>
      )}
      <p className="mt-1.5 text-xs text-muted-foreground">{help}</p>
    </div>
  );
}
