import { useLayoutEffect, useRef } from "react";
import { AlertCircle, Check, ChevronDown, Pause, Subtitles } from "@/components/icons";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { errorMessage } from "@/features/player/playerFormat";
import type { AiTitleJob } from "@/types";
import { describeJob, LANGUAGES } from "./titleJobText";
import { useTitleJob, type PrepareLanguage, type TitleJobTarget } from "./useTitleJob";

const active = (job: AiTitleJob | undefined) =>
  !!job && (job.state === "queued" || job.state === "running" || job.state === "waiting");

/**
 * Prepare a whole title's captions (and a translation) in the background,
 * so the player shows them at once. The job survives quitting the app and
 * pauses while anything plays.
 */
/** What a screen reader hears: state changes only, not every progress tick. */
function announcement(job: AiTitleJob | undefined) {
  switch (job?.state) {
    case "queued":
      return "Captions queued";
    case "running":
      return job.stage === "translate" ? "Translating captions" : "Preparing captions";
    case "waiting":
      return "Captions paused";
    case "done":
      return "Captions ready";
    case "failed":
      return "Couldn't prepare captions";
    default:
      return "";
  }
}

export function TitlePrepare({
  target,
  noun = "film",
}: {
  target: TitleJobTarget | null;
  /** "film" or "episode", for the menu's wording. */
  noun?: string;
}) {
  const { job, prepare, cancel } = useTitleJob(target);
  const row = useRef<HTMLDivElement>(null);
  const running = active(job);
  // The row swaps its control (menu ↔ Cancel) when a job starts or ends;
  // keep keyboard focus in the row rather than dropping it to the page.
  const focusInRow = useRef(false);
  useLayoutEffect(() => {
    const lost = !document.activeElement || document.activeElement === document.body;
    if (focusInRow.current && lost) {
      row.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    }
  }, [running]);
  if (!target) return null;
  const status = job ? describeJob(job) : null;
  const error = prepare.error ?? cancel.error;
  const errorText = error ? errorMessage(error) : null;

  return (
    <div
      ref={row}
      onFocusCapture={() => {
        focusInRow.current = true;
      }}
      onBlurCapture={(e) => {
        // Focus moving elsewhere on the page; a control removed by the swap
        // moves it nowhere, and the effect above brings it back.
        if (e.relatedTarget && !row.current?.contains(e.relatedTarget as Node)) {
          focusInRow.current = false;
        }
      }}
      className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-2"
    >
      <span role="status" className="sr-only">
        {announcement(job)}
      </span>
      {!running && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="secondary" size="sm" className="gap-2" disabled={prepare.isPending}>
              <Subtitles className="h-4 w-4" strokeWidth={1.5} aria-hidden />
              Prepare captions
              <ChevronDown className="h-4 w-4 opacity-70" strokeWidth={1.5} aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-72">
            <DropdownMenuLabel>Prepare the whole {noun}</DropdownMenuLabel>
            <DropdownMenuItem onSelect={() => prepare.mutate(null)}>Captions only</DropdownMenuItem>
            <DropdownMenuLabel>With a translation</DropdownMenuLabel>
            {(Object.keys(LANGUAGES) as PrepareLanguage[]).map((code) => (
              <DropdownMenuItem key={code} onSelect={() => prepare.mutate(code)}>
                Captions + {LANGUAGES[code]}
              </DropdownMenuItem>
            ))}
            <p className="px-2 py-2 text-xs text-muted-foreground">
              Runs on this Mac in the background and pauses while something plays. The player then
              shows captions at once.
            </p>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {status && (
        <div
          data-testid="title-job-status"
          className={cn(
            "flex min-w-0 items-center gap-2 text-sm transition-colors duration-200",
            status.tone === "done" && "text-white/85",
            status.tone === "failed" && "text-destructive",
            status.tone === "active" && "text-white/75",
            status.tone === "paused" && "text-white/60"
          )}
        >
          {status.tone === "paused" && (
            <Pause className="h-4 w-4 shrink-0" strokeWidth={1.5} aria-hidden />
          )}
          {status.tone === "active" && (
            <Subtitles className="h-4 w-4 shrink-0 text-primary" strokeWidth={1.5} aria-hidden />
          )}
          {status.tone === "done" && (
            <Check className="h-4 w-4 shrink-0 text-primary" strokeWidth={1.5} aria-hidden />
          )}
          {status.tone === "failed" && (
            <AlertCircle className="h-4 w-4 shrink-0" strokeWidth={1.5} aria-hidden />
          )}
          <span className="truncate">{status.text}</span>
          {status.progress !== null && (
            <span
              aria-hidden
              className="h-1 w-40 shrink-0 overflow-hidden rounded-full bg-white/[0.18]"
            >
              <span
                className={cn(
                  "block h-full rounded-full transition-[width,background-color] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]",
                  status.tone === "paused" ? "bg-white/40" : "bg-primary"
                )}
                style={{ width: `${Math.round(status.progress * 100)}%` }}
              />
            </span>
          )}
        </div>
      )}
      {running && job && (
        <Button
          variant="ghost"
          size="sm"
          className="px-3 text-white/75"
          disabled={cancel.isPending}
          onClick={() => cancel.mutate(job.jobId)}
        >
          Cancel
        </Button>
      )}
      {errorText && (
        <p role="alert" className="text-sm text-destructive">
          {errorText}
        </p>
      )}
    </div>
  );
}
