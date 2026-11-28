//! The launch space: obsidian, one restrained Aura (warm starlight, or the
//! colour of the profile under the pointer or keyboard focus) and a single
//! thin orbital arc the profiles sit on. No shader field, stars or planets:
//! the space is a metaphor, the profiles are the subject.

import type { CSSProperties } from "react";

const STARLIGHT = "#ffc18a";

export function LaunchBackdrop({ color }: { color?: string | null }) {
  return (
    <div
      aria-hidden
      className="launch-space"
      style={{ "--launch-aura": color ?? STARLIGHT } as CSSProperties}
    >
      <div className="launch-aura" />
      <svg className="launch-orbit" viewBox="0 0 1440 900" preserveAspectRatio="xMidYMid slice">
        <defs>
          <linearGradient id="launch-arc" x1="0" x2="1" y1="0" y2="0">
            <stop offset="0" stopColor={STARLIGHT} stopOpacity="0" />
            <stop offset="0.35" stopColor={STARLIGHT} stopOpacity="0.55" />
            <stop offset="0.62" stopColor="#ffe9d4" stopOpacity="0.95" />
            <stop offset="1" stopColor={STARLIGHT} stopOpacity="0" />
          </linearGradient>
          <radialGradient id="launch-floor" cx="0.5" cy="0.5" r="0.5">
            <stop offset="0" stopColor={STARLIGHT} stopOpacity="0.08" />
            <stop offset="1" stopColor={STARLIGHT} stopOpacity="0" />
          </radialGradient>
        </defs>
        <ellipse cx="720" cy="610" rx="620" ry="128" fill="url(#launch-floor)" />
        <ellipse
          cx="720"
          cy="610"
          rx="600"
          ry="118"
          fill="none"
          stroke="rgba(245,243,240,0.07)"
          strokeWidth="1"
        />
        <ellipse
          className="launch-orbit-light"
          cx="720"
          cy="610"
          rx="600"
          ry="118"
          fill="none"
          stroke="url(#launch-arc)"
          strokeWidth="1.6"
          pathLength={100}
          strokeDasharray="34 66"
        />
      </svg>
      <div className="launch-vignette" />
    </div>
  );
}
