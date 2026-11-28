//! NOVA's logo (the orbital wordmark) and its compact mark (the same thin N,
//! golden orbit arc and four-point star) for spaces too small for the word.
//! Sources: `docs/assets/brand/` (wordmark and mark) mirrored in `src/assets/brand/`.

import lockupUrl from "@/assets/brand/nova-orbit-logo.svg";
import markUrl from "@/assets/brand/nova-orbit-mark.svg";
import { cn } from "@/lib/utils";

export function NovaMark({ size = 32, className }: { size?: number; className?: string }) {
  return (
    <img
      src={markUrl}
      alt=""
      aria-hidden
      draggable={false}
      className={cn("pointer-events-none select-none", className)}
      style={{ height: size, width: "auto" }}
    />
  );
}

export function NovaLogo({ height = 28, className }: { height?: number; className?: string }) {
  return (
    <img
      src={lockupUrl}
      alt="Nova"
      draggable={false}
      className={cn("pointer-events-none select-none", className)}
      style={{ height, width: "auto" }}
    />
  );
}
