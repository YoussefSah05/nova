import { useState } from "react";
import { Glyph } from "@/components/icons";
import { cn } from "@/lib/utils";

interface WatchlistButtonProps {
  inWatchlist: boolean;
  onToggle: (next: boolean) => Promise<void> | void;
  label: string;
  size?: "sm" | "md";
}

/// Save to / remove from My List: the save glyph, and once saved (confirmed
/// by the toggle resolving) the saved glyph in amber with its underline.
export function WatchlistButton({
  inWatchlist,
  onToggle,
  label,
  size = "md",
}: WatchlistButtonProps) {
  const [pending, setPending] = useState(false);

  async function handleClick(event: React.MouseEvent) {
    event.stopPropagation();
    if (pending) return;
    setPending(true);
    try {
      await onToggle(!inWatchlist);
    } finally {
      setPending(false);
    }
  }

  return (
    <button
      type="button"
      onClick={handleClick}
      aria-pressed={inWatchlist}
      aria-busy={pending || undefined}
      aria-label={inWatchlist ? `Remove ${label} from watchlist` : `Add ${label} to watchlist`}
      title={inWatchlist ? "Remove from watchlist" : "Save to watchlist"}
      disabled={pending}
      className={cn("og-action is-icon", size === "sm" && "is-small")}
    >
      <Glyph name={inWatchlist ? "saved" : "save"} />
    </button>
  );
}
