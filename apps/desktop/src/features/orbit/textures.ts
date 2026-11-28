//! Small ref-counted GPU texture cache for the bounded Orbit window (about
//! seven visible titles plus preloads). Entries no plane uses are disposed,
//! least recently used first, once the cache exceeds its cap.

import { SRGBColorSpace, TextureLoader, type Texture } from "three";
import { artworkSrc } from "@/lib/artwork";

type Listener = (texture: Texture | null) => void;
interface Entry {
  texture: Texture | null;
  listeners: Set<Listener>;
  refs: number;
  loading: boolean;
  lastUsed: number;
}
const entries = new Map<string, Entry>();
const loader = new TextureLoader();
const CAPACITY = 14;

function trim() {
  if (entries.size <= CAPACITY) return;
  const idle = [...entries]
    .filter(([, entry]) => entry.refs === 0 && !entry.loading)
    .sort((a, b) => a[1].lastUsed - b[1].lastUsed);
  for (const [url, entry] of idle) {
    if (entries.size <= CAPACITY) break;
    entry.texture?.dispose();
    entries.delete(url);
  }
}

export function acquirePosterTexture(url: string, listener: Listener): () => void {
  let entry = entries.get(url);
  if (!entry) {
    entry = {
      texture: null,
      listeners: new Set(),
      refs: 0,
      loading: true,
      lastUsed: performance.now(),
    };
    entries.set(url, entry);
    const current = entry;
    const done = (texture: Texture | null) => {
      current.loading = false;
      current.texture = texture;
      if (texture) texture.colorSpace = SRGBColorSpace;
      current.listeners.forEach((notify) => notify(texture));
      trim();
    };
    const source = artworkSrc(url);
    const direct = () => {
      try {
        loader.load(url, done, undefined, () => done(null));
      } catch {
        done(null);
      }
    };
    try {
      loader.load(source, done, undefined, () => (source === url ? done(null) : direct()));
    } catch {
      if (source === url) done(null);
      else direct();
    }
  }
  entry.refs += 1;
  entry.lastUsed = performance.now();
  entry.listeners.add(listener);
  if (!entry.loading) listener(entry.texture);
  return () => {
    entry.listeners.delete(listener);
    entry.refs = Math.max(0, entry.refs - 1);
    entry.lastUsed = performance.now();
    trim();
  };
}

/// Start loading artwork ahead of time (the next titles along the path)
/// without holding it: the cache keeps it until it is evicted.
export function preloadPosterTexture(url: string): void {
  acquirePosterTexture(url, () => undefined)();
}
