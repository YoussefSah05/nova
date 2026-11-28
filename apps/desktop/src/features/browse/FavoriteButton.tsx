import { useState } from "react";
import { Glyph } from "@/components/icons";
import { cn } from "@/lib/utils";

interface FavoriteButtonProps {
  isFavorite: boolean;
  onToggle: (next: boolean) => Promise<void> | void;
  label: string;
  size?: "sm" | "md";
}

/// Favourite toggle: an open heart that fills and turns amber when on.
export function FavoriteButton({ isFavorite, onToggle, label, size = "md" }: FavoriteButtonProps) {
  const [pending, setPending] = useState(false);

  async function handleClick(event: React.MouseEvent) {
    event.stopPropagation();
    if (pending) return;
    setPending(true);
    try {
      await onToggle(!isFavorite);
    } finally {
      setPending(false);
    }
  }

  return (
    <button
      type="button"
      onClick={handleClick}
      aria-pressed={isFavorite}
      aria-busy={pending || undefined}
      aria-label={isFavorite ? `Remove ${label} from favourites` : `Add ${label} to favourites`}
      title={isFavorite ? "Remove from favourites" : "Add to favourites"}
      disabled={pending}
      className={cn("og-action is-icon", size === "sm" && "is-small")}
    >
      <Glyph name="favorite" />
    </button>
  );
}
