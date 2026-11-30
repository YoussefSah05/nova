//! Opening Settings at one place from outside the shell's context (the player
//! is mounted beside the shell, not inside it).

/// A place in Settings that can be opened directly.
/// `models`: Settings → Models; `ai-dub`: the same page at the AI dub group.
export type SettingsTarget = "ai-dub" | "models";

const EVENT = "nova:open-settings";

export function requestSettings(target: SettingsTarget): void {
  window.dispatchEvent(new CustomEvent<SettingsTarget>(EVENT, { detail: target }));
}

export function onSettingsRequest(handler: (target: SettingsTarget) => void): () => void {
  const listener = (event: Event) => handler((event as CustomEvent<SettingsTarget>).detail);
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}
