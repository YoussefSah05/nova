import { AlertCircle, Check, ChevronDown, Subtitles } from "lucide-react";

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
export function TitlePrepare({
  target,
  noun = "film",
}: {
  target: TitleJobTarget | null;
  /** "film" or "episode", for the menu's wording. */
  noun?: string;
}) {
  const { job, prepare, cancel } = useTitleJob(target);
  if (!target) return null;
  const running = active(job);
  const status = job && job.state !== "cancelled" ? describeJob(job) : null;
  const submitError = prepare.error ? errorMessage(prepare.error) : null;

  const statusLine = status && (
    <div
      role="status"
      className={cn(
        "flex min-w-0 items-center gap-2 text-sm transition-colors duration-200",
        status.tone === "done" && "text-white/85",
        status.tone === "failed" && "text-destructive",
        status.tone === "active" && "text-white/75"
      )}
    >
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
            className="block h-full rounded-full bg-primary transition-[width] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]"
            style={{ width: `${Math.round(status.progress * 100)}%` }}
          />
        </span>
      )}
    </div>
  );

  if (running && job) {
    // While it runs: what it is doing, then the way to stop it.
    return (
      <div className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-2" aria-live="polite">
        {statusLine}
        <Button
          variant="ghost"
          size="sm"
          className="px-3 text-white/75"
          disabled={cancel.isPending}
          onClick={() => cancel.mutate(job.jobId)}
        >
          Cancel
        </Button>
      </div>
    );
  }

  return (
    <div className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-2" aria-live="polite">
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
      {statusLine}
      {submitError && (
        <p role="alert" className="text-sm text-destructive">
          {submitError}
        </p>
      )}
    </div>
  );
}
