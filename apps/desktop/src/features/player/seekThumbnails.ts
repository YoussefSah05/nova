//! Seek-bar thumbnail tiles and how the seek bar picks one.

export interface ThumbnailTiles {
  /// Tiles in the full set; tile `i` covers the `i`-th share of the runtime.
  count: number;
  /// Data URLs by tile index; tiles arrive coarse to fine, so this is sparse.
  images: (string | undefined)[];
}

export const NO_TILES: ThumbnailTiles = { count: 0, images: [] };

/// The loaded tile closest to `sec`, so a sparse set still gives a preview.
export function nearestTile(
  tiles: ThumbnailTiles,
  sec: number,
  durationSec: number
): string | null {
  if (tiles.count === 0 || !(durationSec > 0)) return null;
  const wanted = Math.min(
    tiles.count - 1,
    Math.max(0, Math.floor((sec / durationSec) * tiles.count))
  );
  for (let d = 0; d < tiles.count; d++) {
    const before = tiles.images[wanted - d];
    if (before) return before;
    const after = tiles.images[wanted + d];
    if (after) return after;
  }
  return null;
}

/// Store one arrived tile. A different count starts a fresh set.
export function addTile(
  tiles: ThumbnailTiles,
  count: number,
  index: number,
  image: string
): ThumbnailTiles {
  if (index < 0 || index >= count) return tiles;
  const images = tiles.count === count ? tiles.images.slice() : [];
  images[index] = image;
  return { count, images };
}
