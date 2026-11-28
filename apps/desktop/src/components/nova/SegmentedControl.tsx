//! macOS-style segmented control: a sliding thumb (Motion layoutId) under the
//! chosen segment. A radio group: arrow keys move the choice, Tab leaves.

import { useId, useRef, type ReactNode } from "react";

import { motion } from "@/lib/motion";
import { cn } from "@/lib/utils";

export interface Segment<T extends string> {
  value: T;
  label: ReactNode;
  icon?: ReactNode;
}

export function SegmentedControl<T extends string>({
  value,
  onChange,
  segments,
  label,
  size = "md",
  className,
}: {
  value: T;
  onChange: (value: T) => void;
  segments: Segment<T>[];
  label: string;
  size?: "sm" | "md";
  className?: string;
}) {
  const id = useId();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);

  function keyDown(event: React.KeyboardEvent, index: number) {
    const step =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? 1
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? -1
          : 0;
    if (!step) return;
    event.preventDefault();
    const next = (index + step + segments.length) % segments.length;
    onChange(segments[next].value);
    refs.current[next]?.focus();
  }

  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cn(
        "relative inline-flex shrink-0 rounded-[11px] bg-white/[0.07] p-[3px] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.06)]",
        className
      )}
    >
      {segments.map((segment, index) => {
        const on = segment.value === value;
        return (
          <button
            key={segment.value}
            ref={(node) => {
              refs.current[index] = node;
            }}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(segment.value)}
            onKeyDown={(event) => keyDown(event, index)}
            className={cn(
              "relative z-0 inline-flex items-center justify-center gap-1.5 rounded-[8px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-4",
              size === "sm" ? "h-7 px-3 text-[12px]" : "h-8 px-3.5 text-[13px]",
              on ? "text-foreground" : "text-text-secondary hover:text-foreground"
            )}
          >
            {on && (
              <motion.span
                layoutId={`${id}-thumb`}
                transition={{ type: "spring", stiffness: 520, damping: 40 }}
                className="absolute inset-0 -z-10 rounded-[8px] bg-white/[0.16] shadow-[inset_0_1px_0_rgba(255,255,255,0.14),0_1px_3px_rgba(0,0,0,0.35)]"
              />
            )}
            {segment.icon}
            {segment.label}
          </button>
        );
      })}
    </div>
  );
}
