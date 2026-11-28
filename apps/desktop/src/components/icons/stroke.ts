/// The package draws at 1.45 on the 24 grid. Below about 20 px that renders
/// under a device pixel, so small glyphs keep a 1.25 px line instead.
export function strokeFor(size: number): number {
  return Math.max(1.45, (1.25 * 24) / size);
}
