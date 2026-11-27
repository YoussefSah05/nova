//! One Home row: a row-tier title (no rule beneath — rows separate by space
//! and scale), an optional note and action, and its content. Modules below the fold skip layout and paint until they come
//! near the viewport (`content-visibility: auto`), so a long Home scrolls as
//! cheaply as a short one.

import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

export function HomeModule({
  id,
  title,
  note,
  action,
  className,
  children,
}: {
  id: string;
  title: ReactNode;
  note?: ReactNode;
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      aria-labelledby={id}
      className={cn("nova-cv flex flex-col gap-[18px] px-[var(--page-gutter)]", className)}
    >
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 id={id} className="nova-row-title">
          {title}
        </h2>
        {note && <span className="text-[13px] text-text-tertiary">{note}</span>}
        <div className="flex-1" />
        {action}
      </div>
      {children}
    </section>
  );
}
