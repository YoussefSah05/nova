//! One Open Geometry symbol: a single open stroke on a 24 × 24 grid, drawn in
//! the current text colour. Every icon in Nova goes through here, so stroke
//! weight and caps stay identical across the app.

import { forwardRef, memo, type SVGProps } from "react";

import { GLYPHS, type GlyphName } from "./glyphs";
import { strokeFor } from "./stroke";

export type { GlyphName };

export interface GlyphProps extends Omit<
  SVGProps<SVGSVGElement>,
  "ref" | "fill" | "stroke" | "name"
> {
  /// Rendered size in CSS px (both sides). Default 24.
  size?: number | string;
  /// Accepted for call-site compatibility and ignored: the stroke is fixed by
  /// the system (see `strokeFor`).
  strokeWidth?: number | string;
  absoluteStrokeWidth?: boolean;
  color?: string;
}

export const Glyph = memo(
  forwardRef<SVGSVGElement, GlyphProps & { name: GlyphName }>(function Glyph(
    {
      name,
      size = 24,
      strokeWidth: _strokeWidth,
      absoluteStrokeWidth: _abs,
      color,
      className,
      ...rest
    },
    ref
  ) {
    const px = typeof size === "number" ? size : Number.parseFloat(size) || 24;
    return (
      <svg
        ref={ref}
        xmlns="http://www.w3.org/2000/svg"
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke={color ?? "currentColor"}
        strokeWidth={strokeFor(px)}
        strokeLinecap="round"
        strokeLinejoin="round"
        className={className ? `nova-glyph ${className}` : "nova-glyph"}
        data-glyph={name}
        aria-hidden={rest["aria-label"] ? undefined : true}
        {...rest}
      >
        <path d={GLYPHS[name]} />
      </svg>
    );
  })
);
