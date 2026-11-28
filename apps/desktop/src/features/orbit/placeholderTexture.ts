//! The placeholder card as a cached GPU texture for the WebGL Orbit. Kept
//! apart from `placeholder.ts` so the eager CSS renderers never pull in three.js.

import { CanvasTexture, SRGBColorSpace } from "three";

import { CAPACITY, drawPlaceholder, keyOf, type PlaceholderInput } from "./placeholder";

const textures = new Map<string, CanvasTexture>();

/// A cached GPU texture of the card (oldest evicted past the cap).
export function placeholderTexture(input: PlaceholderInput): CanvasTexture {
  const key = keyOf(input);
  let texture = textures.get(key);
  if (texture) {
    textures.delete(key);
    textures.set(key, texture);
    return texture;
  }
  texture = new CanvasTexture(drawPlaceholder(input));
  texture.colorSpace = SRGBColorSpace;
  textures.set(key, texture);
  if (textures.size > CAPACITY) {
    const [oldest, stale] = textures.entries().next().value as [string, CanvasTexture];
    textures.delete(oldest);
    stale.dispose();
  }
  return texture;
}
