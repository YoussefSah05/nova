//! Components every Orbit section shares: the stage-sized loading, empty
//! and error states, the catalog toolbar, the view toggle and the flat
//! layout. Their hooks live in `hooks.tsx`.

import type { ReactNode } from "react";
import { Orbit, Rows3, SearchIcon } from "@/components/icons";

import { SimpleSelect } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import "./orbit.css";

import type { BrowseView } from "./hooks";

/// A stage-sized state: loading, empty or error, with the toolbar kept so
/// filters can be cleared.
export function OrbitState({
  label,
  toolbar,
  title,
  body,
  action,
  busy = false,
  alert = false,
}: {
  label: string;
  toolbar?: ReactNode;
  title: string;
  body?: ReactNode;
  action?: ReactNode;
  busy?: boolean;
  alert?: boolean;
}) {
  return (
    <section className="orbit" aria-label={label} aria-busy={busy || undefined}>
      <div className="orbit-aura" aria-hidden>
        <div
          className="orbit-aura-layer is-current"
          style={{ "--aura": "64, 49, 39" } as React.CSSProperties}
        />
      </div>
      {toolbar && <div className="orbit-toolbar">{toolbar}</div>}
      <div className="orbit-canvas">
        <div className="orbit-state" role={alert ? "alert" : busy ? "status" : undefined}>
          {busy ? (
            <div
              className="orbit-static nova-shimmer"
              aria-hidden
              style={{
                position: "relative",
                left: 0,
                top: 0,
                transform: "none",
                height: "min(52vh, 460px)",
              }}
            />
          ) : null}
          <h2>{title}</h2>
          {body && <p>{body}</p>}
          {action}
        </div>
      </div>
    </section>
  );
}

export interface ChipOption {
  value: string;
  label: string;
}

/// Section heading, filters as DOM controls, search, sort and the view toggle.
export function CatalogToolbar({
  heading,
  count,
  chips,
  chip,
  onChip,
  selects,
  search,
  onSearch,
  searchLabel,
  view,
  onView,
}: {
  heading: string;
  count?: string | null;
  chips?: ChipOption[];
  chip?: string;
  onChip?: (value: string) => void;
  selects?: {
    value: string;
    options: ChipOption[];
    onChange: (value: string) => void;
    ariaLabel: string;
  }[];
  search?: string;
  onSearch?: (value: string) => void;
  searchLabel?: string;
  view: BrowseView;
  onView: (view: BrowseView) => void;
}) {
  return (
    <>
      <h1 className="orbit-heading">
        {heading}
        {count && <small>{count}</small>}
      </h1>
      {chips && chips.length > 0 && (
        <div className="orbit-chips" role="group" aria-label={`${heading} filters`}>
          {chips.map((option) => (
            <button
              key={option.value}
              type="button"
              className="orbit-chip"
              aria-pressed={chip === option.value}
              onClick={() => onChip?.(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
      )}
      <span className="orbit-spacer" />
      {selects?.map((select) => (
        <SimpleSelect
          key={select.ariaLabel}
          value={select.value}
          options={select.options}
          onChange={select.onChange}
          ariaLabel={select.ariaLabel}
          className="orbit-field h-9 min-w-[132px] max-w-[190px] border-white/15 text-[13px] [&>span]:truncate"
        />
      ))}
      {onSearch && (
        <label className="orbit-field">
          <SearchIcon size={15} aria-hidden />
          <input
            type="search"
            value={search ?? ""}
            onChange={(event) => onSearch(event.target.value)}
            placeholder={searchLabel}
            aria-label={searchLabel}
          />
        </label>
      )}
      <ViewToggle view={view} onView={onView} />
    </>
  );
}

export function ViewToggle({
  view,
  onView,
}: {
  view: BrowseView;
  onView: (view: BrowseView) => void;
}) {
  return (
    <div className="orbit-chips" role="group" aria-label="View">
      {(["orbit", "list"] as const).map((value) => (
        <button
          key={value}
          type="button"
          className={cn("orbit-chip inline-flex items-center gap-1.5")}
          aria-pressed={view === value}
          onClick={() => onView(value)}
        >
          {value === "orbit" ? <Orbit size={14} aria-hidden /> : <Rows3 size={14} aria-hidden />}
          {value === "orbit" ? "Orbit" : "List"}
        </button>
      ))}
    </div>
  );
}

/// The flat view: the same toolbar in page flow above an accessible list.
export function FlatLayout({ toolbar, children }: { toolbar: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-6 px-[var(--page-gutter)] pb-20 pt-[calc(var(--nova-header)+var(--safe-top,0px)+20px)]">
      <div className="orbit-toolbar-flat flex flex-wrap items-center gap-2.5">{toolbar}</div>
      {children}
    </div>
  );
}
