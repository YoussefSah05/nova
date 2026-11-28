//! The player's control panels: a bar button and a panel above it with a root
//! page of rows (each showing its current value) and one sub-page per row.
//!
//! Keys: Up and Down move between the panel's controls, Escape goes back one
//! page and then closes. A press outside closes it. Focus moves into the panel
//! when it opens or changes page, back to the opening row on Back, and back to
//! the bar button on close.

import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "@/components/icons";

import { cn } from "@/lib/utils";

export interface PanelRow {
  id: string;
  label: string;
  /// Current value, shown at the row's end.
  value?: string;
  /// A sub-page. `back` returns to the root page, e.g. after a choice.
  page?: (nav: { back: () => void; close: () => void }) => ReactNode;
  /// An action instead of a sub-page; the panel closes first.
  onActivate?: () => void;
}

const FOCUSABLE =
  'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])';

const IN_BODY = FOCUSABLE.split(", ")
  .map((sel) => `[data-panel-body] ${sel}`)
  .join(", ");

/// Elements that keep Up and Down for themselves.
const OWN_ARROWS = "input, select, textarea, [role=slider]";

export function PlayerPanel({
  label,
  icon,
  rows,
  open,
  page,
  onOpenChange,
  onPage,
  active = false,
  shortcut,
}: {
  label: string;
  icon: ReactNode;
  rows: PanelRow[];
  open: boolean;
  /// The open sub-page's row id, or null for the root page.
  page: string | null;
  onOpenChange: (open: boolean) => void;
  onPage: (page: string | null) => void;
  /// Highlights the bar button (a setting differs from its default).
  active?: boolean;
  shortcut?: string;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  /// The row a sub-page was opened from, to focus again on Back.
  const returnRow = useRef<string | null>(null);
  /// Focus is in the button or the panel (kept when a focused control is
  /// removed, which moves focus to the page body without a target).
  const hadFocus = useRef(false);
  const current = rows.find((r) => r.id === page && r.page);
  const pageId = open ? (current?.id ?? null) : null;

  const close = (restoreFocus: boolean) => {
    if (restoreFocus) triggerRef.current?.focus();
    onOpenChange(false);
  };
  const back = () => {
    returnRow.current = page;
    onPage(null);
  };
  // Kept in refs so the window listeners below always see the current page.
  const keysRef = useRef({ back, close, hasPage: pageId !== null });
  keysRef.current = { back, close, hasPage: pageId !== null };

  // Escape is the panel's while it is open: the player's own keys check
  // `defaultPrevented` first. Focus leaving the panel closes it, so this only
  // sees keys pressed in the panel, or on the page body when a focused
  // control (a Reset that went away) was removed. Up and Down bring that lost
  // focus back into the panel instead of reaching the player's volume.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const lost = !document.activeElement || document.activeElement === document.body;
      if ((e.key === "ArrowDown" || e.key === "ArrowUp") && lost) {
        const first = panelRef.current?.querySelector<HTMLElement>(IN_BODY);
        if (!first) return;
        e.preventDefault();
        e.stopPropagation();
        first.focus({ preventScroll: true });
        return;
      }
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      if (keysRef.current.hasPage) keysRef.current.back();
      else keysRef.current.close(true);
    };
    const onPointer = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) keysRef.current.close(false);
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onPointer, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onPointer, true);
    };
  }, [open]);

  // Closed from outside (a variant switch that finished) with focus inside:
  // the removed panel would leave focus on the page body.
  useLayoutEffect(() => {
    if (open || !hadFocus.current) return;
    if (!document.activeElement || document.activeElement === document.body)
      triggerRef.current?.focus({ preventScroll: true });
  }, [open]);

  // Focus on open and on every page change: the checked option on a sub-page,
  // the opening row on Back, otherwise the first control.
  useLayoutEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    if (!panel) return;
    const fromRow = pageId === null ? returnRow.current : null;
    returnRow.current = null;
    const target =
      (fromRow && panel.querySelector<HTMLElement>(`[data-panel-row="${fromRow}"]`)) ||
      panel.querySelector<HTMLElement>('[role=radio][aria-checked="true"]:not(:disabled)') ||
      panel.querySelector<HTMLElement>(IN_BODY) ||
      panel.querySelector<HTMLElement>(FOCUSABLE);
    target?.focus({ preventScroll: true });
    // The body scrolls on its own: keep a focused option far down in view.
    target?.scrollIntoView?.({ block: "nearest" });
  }, [open, pageId]);

  const onPanelKey = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    if ((e.target as HTMLElement).closest(OWN_ARROWS)) return;
    const items = Array.from(panelRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []);
    if (items.length === 0) return;
    e.preventDefault();
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next =
      e.key === "ArrowDown"
        ? items[at < 0 ? 0 : Math.min(items.length - 1, at + 1)]
        : items[at < 0 ? items.length - 1 : Math.max(0, at - 1)];
    next.focus({ preventScroll: true });
    next.scrollIntoView?.({ block: "nearest" });
  };

  return (
    <div
      ref={wrapRef}
      className="relative"
      onFocus={() => {
        hadFocus.current = true;
      }}
      onBlur={(e) => {
        // A removed control blurs with no next target: that isn't leaving.
        const next = e.relatedTarget as Node | null;
        if (!next || wrapRef.current?.contains(next)) return;
        hadFocus.current = false;
        if (open) close(false);
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-active={open || active}
        aria-keyshortcuts={shortcut}
        title={shortcut ? `${label} (${shortcut})` : label}
        onClick={() => (open ? close(false) : onOpenChange(true))}
        className={cn(
          "nova-player-control flex h-10 w-10 items-center justify-center rounded-xl text-white/85",
          "transition-[color,background-color,transform] hover:bg-white/15 hover:text-white active:scale-95 motion-reduce:transform-none",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          (open || active) && "bg-white/15 text-white"
        )}
      >
        {icon}
      </button>
      {open && (
        <div
          ref={panelRef}
          role="dialog"
          aria-label={current ? `${label}: ${current.label}` : label}
          data-player-panel=""
          onKeyDown={onPanelKey}
          className={cn(
            "nova-glass nova-rise-enter absolute bottom-14 right-0 z-30 flex w-80 max-w-[calc(100vw-32px)] flex-col rounded-xl",
            "max-h-[min(70vh,460px)] text-sm text-white"
          )}
        >
          {current ? (
            <div className="flex items-center gap-1 border-b border-white/10 px-1.5 py-1.5">
              <button
                type="button"
                aria-label="Back"
                onClick={back}
                className="flex h-8 w-8 items-center justify-center rounded-full text-white/80 hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <p className="font-medium">{current.label}</p>
            </div>
          ) : (
            <p className="px-3 pb-1 pt-2.5 text-[11px] uppercase tracking-wider text-white/55">
              {label}
            </p>
          )}
          <div
            key={pageId ?? "root"}
            data-panel-body=""
            className="nova-fade-in min-h-0 flex-1 overflow-y-auto py-1"
          >
            {current
              ? current.page?.({ back, close: () => close(true) })
              : rows.map((row) => (
                  <button
                    key={row.id}
                    type="button"
                    data-panel-row={row.id}
                    onClick={() => {
                      if (row.page) onPage(row.id);
                      else {
                        // The trigger takes focus first, so an overlay the
                        // action opens hands focus back to it.
                        close(true);
                        row.onActivate?.();
                      }
                    }}
                    className={cn(
                      "flex w-full items-center gap-3 px-3 py-2.5 text-left transition-colors",
                      "hover:bg-white/10 focus-visible:bg-white/10 focus-visible:outline-none"
                    )}
                  >
                    <span className="flex-1">{row.label}</span>
                    {row.value && (
                      <span className="max-w-[55%] truncate text-xs text-white/60">
                        {row.value}
                      </span>
                    )}
                    {row.page && (
                      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                    )}
                  </button>
                ))}
          </div>
        </div>
      )}
    </div>
  );
}

export interface PanelOption {
  key: string;
  label: string;
  detail?: string;
  checked: boolean;
  disabled?: boolean;
  /// Accessible name when it should differ from the label.
  ariaLabel?: string;
}

/// A radio list inside a panel page.
export function PanelOptions({
  label,
  heading,
  options,
  onSelect,
}: {
  label: string;
  /// Visible section heading, when the page has several lists.
  heading?: string;
  options: PanelOption[];
  onSelect: (key: string) => void;
}) {
  return (
    <div>
      {heading && (
        <p className="px-3 pb-1 pt-2 text-[11px] uppercase tracking-wider text-white/55">
          {heading}
        </p>
      )}
      <div role="radiogroup" aria-label={label}>
        {options.map((opt) => (
          <button
            key={opt.key}
            type="button"
            role="radio"
            aria-checked={opt.checked}
            aria-label={opt.ariaLabel}
            disabled={opt.disabled}
            onClick={() => onSelect(opt.key)}
            className={cn(
              "flex w-full items-center gap-3 px-3 py-2 text-left transition-colors",
              "hover:bg-white/10 focus-visible:bg-white/10 focus-visible:outline-none disabled:opacity-40",
              opt.checked && "bg-primary/10 text-primary"
            )}
          >
            <span
              aria-hidden
              className={cn(
                "h-1.5 w-1.5 shrink-0 rounded-full",
                opt.checked ? "bg-primary" : "bg-transparent"
              )}
            />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate">{opt.label}</span>
              {opt.detail && <span className="truncate text-xs text-white/50">{opt.detail}</span>}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
