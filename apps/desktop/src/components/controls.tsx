//! Open Geometry controls (styles/open-geometry.css): the primary action in
//! its open orbit, and the underline selector used for tabs, filters and view
//! switches. Plain actions are `Button` (components/ui/button.tsx).

import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";

import { Glyph, type GlyphName } from "@/components/icons";
import { cn } from "@/lib/utils";

export interface PrimaryActionProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /// Defaults to Play.
  glyph?: GlyphName;
  small?: boolean;
  /// Live: the signal glyph in live red.
  live?: boolean;
}

/// The one main action of a view (Play, Resume, Watch live): a large amber
/// glyph and a wide-tracked label inside an open orbital arc.
export const PrimaryAction = forwardRef<HTMLButtonElement, PrimaryActionProps>(
  function PrimaryAction({ glyph = "play", small, live, className, children, type, ...rest }, ref) {
    return (
      <button
        ref={ref}
        type={type ?? "button"}
        className={cn("og-primary", small && "is-small", live && "is-live", className)}
        {...rest}
      >
        <Glyph name={glyph} />
        <span>{children}</span>
      </button>
    );
  }
);

export interface SelectorOption<T extends string> {
  value: T;
  label: ReactNode;
  glyph?: GlyphName;
  count?: number;
  disabled?: boolean;
}

/// One choice out of a few, shown as text with an underline under the
/// current one (a single-select group of toggle buttons). Arrow keys move
/// between options.
export function Selector<T extends string>({
  value,
  options,
  onChange,
  label,
  className,
}: {
  value: T;
  options: readonly SelectorOption<T>[];
  onChange: (value: T) => void;
  /// Accessible name of the group.
  label: string;
  className?: string;
}) {
  const move = (from: number, step: number) => {
    for (let i = 1; i <= options.length; i++) {
      const next = options[(from + step * i + options.length) % options.length];
      if (next && !next.disabled) return next;
    }
    return undefined;
  };
  return (
    <div role="group" aria-label={label} className={cn("og-selector", className)}>
      {options.map((option, index) => (
        <button
          key={option.value}
          type="button"
          className="og-option"
          aria-pressed={option.value === value}
          disabled={option.disabled}
          onClick={() => onChange(option.value)}
          onKeyDown={(event) => {
            const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
            if (!step) return;
            const next = move(index, step);
            if (!next) return;
            event.preventDefault();
            const group = event.currentTarget.parentElement;
            const target = group?.children[options.indexOf(next)] as HTMLElement | undefined;
            target?.focus();
          }}
        >
          {option.glyph && <Glyph name={option.glyph} />}
          {option.label}
          {option.count !== undefined && <span className="og-option-count">{option.count}</span>}
        </button>
      ))}
    </div>
  );
}
