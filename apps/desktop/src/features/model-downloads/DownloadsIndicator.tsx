//! Model downloads, seen from outside Settings: an item in the side rail and a
//! chip in the player's top bar. Both show while something downloads or waits
//! (or a download failed), and open Settings → Models.

import { Glyph } from "@/components/icons";
import { requestSettings } from "@/lib/settingsRequests";
import { cn } from "@/lib/utils";
import { formatEta, useModelQueue } from "./useModelQueue";

/// An open arc around the download glyph that closes as the queue completes.
function ProgressArc({ progress, size }: { progress: number | null; size: number }) {
  const r = size / 2 - 1.5;
  const length = 2 * Math.PI * r;
  return (
    <svg
      aria-hidden
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      className={cn(
        "pointer-events-none absolute inset-0 m-auto -rotate-90",
        // Size not known yet: the short arc circles instead.
        progress == null && "animate-spin motion-reduce:animate-none"
      )}
    >
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke="currentColor"
        strokeOpacity={0.18}
        strokeWidth={1}
      />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke="var(--og-accent)"
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeDasharray={`${length} ${length}`}
        strokeDashoffset={length * (1 - (progress ?? 0.06))}
        className="transition-[stroke-dashoffset] duration-500 ease-[var(--nova-ease)] motion-reduce:transition-none"
      />
    </svg>
  );
}

function useDownloadsIndicator() {
  const { summary } = useModelQueue();
  const visible = summary.active.length > 0 || summary.failed > 0;
  const percent = summary.progress != null ? Math.round(summary.progress * 100) : null;
  let label: string;
  if (summary.active.length > 0)
    label =
      percent != null
        ? `Downloading models · ${percent}%`
        : summary.current
          ? `Downloading ${summary.current.name}`
          : "Models waiting to download";
  else
    label =
      summary.failed === 1 ? "A model download failed" : `${summary.failed} model downloads failed`;
  const detail =
    summary.active.length > 0
      ? [
          `${summary.active.length} ${summary.active.length === 1 ? "model" : "models"} left`,
          summary.etaSec != null ? formatEta(summary.etaSec) : null,
        ]
          .filter(Boolean)
          .join(" · ")
      : "Open Settings to retry";
  return { visible, summary, percent, label, detail };
}

/// The side rail's downloads item (above Settings).
export function RailDownloads() {
  const { visible, summary, percent, label, detail } = useDownloadsIndicator();
  if (!visible) return null;
  const failed = summary.active.length === 0;
  return (
    <button
      type="button"
      data-rail-item
      className="nova-rail-item nova-rail-downloads"
      aria-label={`${label}. ${detail}. Open Settings, Models`}
      title={`${label} · ${detail}`}
      onClick={() => requestSettings("models")}
    >
      <span className="nova-rail-icon relative inline-flex h-7 w-7 shrink-0 items-center justify-center">
        {failed ? (
          <Glyph name="warning" className="h-[18px] w-[18px] text-[var(--og-accent)]" />
        ) : (
          <>
            <ProgressArc progress={summary.progress} size={28} />
            <Glyph name="download" className="h-[15px] w-[15px] text-[var(--og-accent)]" />
          </>
        )}
      </span>
      <span className="nova-rail-label flex min-w-0 flex-col items-start leading-tight">
        <span className="truncate">
          {failed ? "Download failed" : percent != null ? `Models · ${percent}%` : "Models"}
        </span>
        <span className="truncate text-[11.5px] text-[var(--og-faint)]">{detail}</span>
      </span>
    </button>
  );
}

/// The player's chip: a glyph with its arc and the percentage, nothing else.
export function PlayerDownloads({ onOpen }: { onOpen?: () => void }) {
  const { visible, summary, percent, label, detail } = useDownloadsIndicator();
  if (!visible) return null;
  const failed = summary.active.length === 0;
  return (
    <button
      type="button"
      className="og-action is-quiet is-small nova-player-downloads gap-2"
      aria-label={`${label}. ${detail}. Open Settings, Models`}
      title={`${label} · ${detail}`}
      onClick={() => {
        onOpen?.();
        requestSettings("models");
      }}
    >
      <span className="relative inline-flex h-7 w-7 items-center justify-center">
        {failed ? (
          <Glyph name="warning" className="!h-[18px] !w-[18px] text-[var(--og-accent)]" />
        ) : (
          <>
            <ProgressArc progress={summary.progress} size={28} />
            <Glyph name="download" className="!h-[15px] !w-[15px] text-[var(--og-accent)]" />
          </>
        )}
      </span>
      <span className="tabular-nums">
        {failed ? "Failed" : percent != null ? `${percent}%` : "Models"}
      </span>
    </button>
  );
}
