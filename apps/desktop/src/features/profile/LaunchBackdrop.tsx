//! The launch light: a slow Shader Gradient field (static when effects are off)
//! in Nova's amber, shifting toward the colour of the profile under the
//! pointer or keyboard focus.

import { ShaderBackdrop } from "@/components/nova/ShaderBackdrop";

const AMBER = "#e89f35";

export function LaunchBackdrop({ color }: { color?: string | null }) {
  const lead = color ?? AMBER;
  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 -z-10">
      <ShaderBackdrop colors={[lead, "#2a1606", "#050507"]} speed={0.1} />
      <div className="absolute inset-x-0 top-0 h-40 bg-gradient-to-b from-[#050507]/70 to-transparent" />
    </div>
  );
}
