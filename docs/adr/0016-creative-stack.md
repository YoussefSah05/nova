# ADR 0016: Creative rendering stack for the Nova 2 redesign

- **Status:** Accepted (2026-11-27).
- **Amends:** [ADR 0015](0015-design-performance-delivery.md) ("one Motion vocabulary; no
  competing engine") and the reference catalog in `DESIGN.md`, which rejected these libraries.
- **Evidence:** [Redesign record](../implementation/frontend-redesign-2026-11.md).

## Context

The 2026-11 redesign is a flagship relaunch rather than a refinement: one focal point per page,
artwork-driven light, a rebuilt component system, 3D where it adds something and a native macOS
fit. CSS and Motion alone cannot produce a liquid-metal mark, refraction, shader light fields or
3D poster scenes. Nova also plays native video under a transparent web view, so any GPU effect
competes with playback.

## Decision

Adopt a bounded creative stack, each part behind one gate (`useEffectsAllowed`, `src/lib/effects.ts`):

| Library | Licence | Role |
| --- | --- | --- |
| three, @react-three/fiber 9, @react-three/drei | MIT | 3D scenes: profile picker arc, collection stacks, poster wall |
| @shadergradient/react | MIT | Animated light field behind launch, profiles, import, empty states |
| Liquid Logo (paper-design), vendored in `src/vendor/liquid-logo/` | PolyForm Shield 1.0.0 (notice kept) | The liquid-metal N mark (removed 2026-11 with the old N; the orbital logo replaced it) |
| Liquid Glass (dashersw), as a CSS material plus artwork-sampling refraction | MIT | Glass controls over still artwork |
| GSAP (+ SplitText, Flip) | GSAP Standard "no charge" licence | Hero title reveals, poster → page Flip |
| Lenis | MIT | Smooth wheel scrolling on editorial pages only |
| React Bits patterns (TiltedCard, SplitText, CountUp, Dock, …), adapted in `src/components/nova/` | MIT + Commons Clause (used as part of the app, not redistributed on their own) | Interaction patterns |

Motion stays the engine for component state changes, layout and presence. GSAP is limited to
scripted text and shared-element sequences.

### Guardrails

- **Gate:** effects never run while the player is open, on a hidden screen, under reduced motion or
  transparency, or in Low Power Mode. Each component renders a static equivalent instead.
- **Video:** no WebGL canvas, refraction or backdrop filter is drawn over the native video plane.
- **Lenis:** never on the guide, virtualized grids, settings or nested scrollers.
- **One context:** at most one WebGL scene renders at a time; idle scenes use on-demand frames.
- **Delivery:** creative code lives in lazy chunks outside the startup closure. Budgets in
  `scripts/frontend-budget.mjs` cap them separately, and the startup budget is unchanged.
- **Real data only:** visuals that show progress (AI preparation, import) are driven by real
  events.

## Alternatives

- **Stay CSS/Motion only** (ADR 0015's position): cheaper, but cannot deliver the relaunch the
  owner asked for.
- **Vanta.js backgrounds:** older three.js pattern with overlapping capabilities; held in reserve
  for one AI-processing visual only if Shader Gradient cannot express it.
- **Liquid Glass JS's page-capture refraction:** it re-renders a snapshot of the page and can't run
  over video. Nova samples the known artwork texture instead.

## Consequences

- The repository carries third-party notices for vendored and adapted code (`src/vendor/*/LICENSE.md`
  and header comments).
- Visual QA must cover both the effect and its static fallback.
- A larger lazy footprint, measured per wave and recorded in the redesign record.
