import { createElement, forwardRef, memo } from "react";

import { Glyph, type GlyphName, type GlyphProps } from "./Glyph";

export type GlyphIcon = ReturnType<typeof glyph>;

/// A named icon component (`<Play size={20} />`) for one glyph.
export function glyph(name: GlyphName) {
  const Icon = memo(
    forwardRef<SVGSVGElement, GlyphProps>(function NamedGlyph(props, ref) {
      return createElement(Glyph, { ref, name, ...props });
    })
  );
  Icon.displayName = `Glyph(${name})`;
  return Icon;
}
