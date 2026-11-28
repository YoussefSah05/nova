//! A slow animated light field behind launch, profiles, import and empty
//! states — Shader Gradient (ruucm/shadergradient, MIT) tinted with Nova's
//! colours or a profile's or title's ambient colour. The scene loads on demand
//! and only while effects are allowed; otherwise a static gradient made from
//! the same colours stands in, so the composition never changes.

import { lazy, Suspense } from "react";

import { useEffectsAllowed } from "@/lib/effects";
import { cn } from "@/lib/utils";

const Scene = lazy(() => import("./ShaderBackdropScene"));

/// Ink, brand amber and a deep warm shadow.
const BRAND_FIELD: [string, string, string] = ["#e89f35", "#3a1d08", "#050507"];

export function ShaderBackdrop({
  colors = BRAND_FIELD,
  speed = 0.12,
  className,
}: {
  colors?: [string, string, string];
  speed?: number;
  className?: string;
}) {
  const allowed = useEffectsAllowed();
  const [a, b, c] = colors;
  return (
    <div
      aria-hidden
      className={cn("pointer-events-none absolute inset-0 overflow-hidden", className)}
    >
      <div
        className="absolute inset-0"
        style={{
          background: `radial-gradient(80% 60% at 70% 30%, ${a}55 0%, transparent 60%), radial-gradient(70% 70% at 20% 80%, ${b}aa 0%, transparent 65%), ${c}`,
        }}
      />
      {allowed && (
        <Suspense fallback={null}>
          <div className="absolute inset-0 animate-[nova-fade-in_1.2s_var(--ease-enter)_both]">
            <Scene colors={colors} speed={speed} />
          </div>
        </Suspense>
      )}
      {/* Keeps text over the field legible whatever the shader draws. */}
      <div className="absolute inset-0 bg-[radial-gradient(120%_90%_at_50%_120%,rgba(5,5,7,0.85),transparent_60%)]" />
    </div>
  );
}
