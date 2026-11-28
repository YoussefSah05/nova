//! Where each Orbit was left: the committed title per route and filter set,
//! so going back, switching sections or clearing a filter returns to the same
//! title (spec: "Save selected ID and browse position per route/filter").
//!
//! Browse state only: never per-frame camera values. Kept in memory and
//! mirrored to sessionStorage so a webview reload restores it too.

const STORAGE_KEY = "nova.orbit.positions";
const MAX_ENTRIES = 64;

const positions = new Map<string, string>();
let loaded = false;

function load() {
  if (loaded) return;
  loaded = true;
  try {
    const raw = window.sessionStorage?.getItem(STORAGE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw) as unknown;
    if (!Array.isArray(saved)) return;
    for (const pair of saved) {
      if (Array.isArray(pair) && typeof pair[0] === "string" && typeof pair[1] === "string") {
        positions.set(pair[0], pair[1]);
      }
    }
  } catch {
    // Storage unavailable or corrupt: start fresh.
  }
}

function persist() {
  try {
    window.sessionStorage?.setItem(STORAGE_KEY, JSON.stringify([...positions]));
  } catch {
    // Quota or privacy mode: memory still holds it.
  }
}

/// The scope a position belongs to: route plus everything that changes the
/// list (profile, playlist, filters, sort).
export function memoryScope(...parts: unknown[]): string {
  return JSON.stringify(parts);
}

export function rememberedKey(scope: string): string | null {
  load();
  return positions.get(scope) ?? null;
}

export function rememberKey(scope: string, key: string): void {
  load();
  if (positions.get(scope) === key) return;
  positions.delete(scope);
  positions.set(scope, key);
  while (positions.size > MAX_ENTRIES) {
    const oldest = positions.keys().next().value;
    if (oldest === undefined) break;
    positions.delete(oldest);
  }
  persist();
}

/// Test hook.
export function clearBrowseMemory(): void {
  positions.clear();
  loaded = true;
}
