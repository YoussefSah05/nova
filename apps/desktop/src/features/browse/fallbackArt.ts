//! Deterministic colour for titles without artwork, shared by cards and pages.

/// Stable 0–359 hue from a string (small FNV-ish rolling hash).
function hashHue(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i += 1) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
  return Math.abs(h) % 360;
}

/// The fallback's colour field for a title, for surfaces larger than a card
/// (a title page without a backdrop) so they match the card the user came from.
export function fallbackGradient(title: string): string {
  const hue = hashHue(title);
  return `linear-gradient(135deg, hsl(${hue} 42% 24%), hsl(${(hue + 38) % 360} 38% 12%))`;
}
