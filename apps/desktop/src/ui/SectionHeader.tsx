//! A section's title block: display-type name, a one-line summary, and
//! optional controls on the right.

import type { ReactNode } from "react";

export function SectionHeader({
  title,
  summary,
  eyebrow,
  children,
}: {
  title: string;
  summary?: string | null;
  eyebrow?: string;
  children?: ReactNode;
}) {
  return (
    <header className="nova-page-heading flex items-end gap-5">
      <div className="flex min-w-0 flex-col gap-2">
        {eyebrow && <p className="nova-eyebrow">{eyebrow}</p>}
        <h1 className="font-display text-3xl font-medium leading-tight">{title}</h1>
        {summary && <p className="text-sm text-text-secondary">{summary}</p>}
      </div>
      <div className="flex-1" />
      {children}
    </header>
  );
}
