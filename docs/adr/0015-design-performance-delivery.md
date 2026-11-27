# ADR 0015: Feature-based frontend delivery and bounded backend maintenance

- **Status:** Implemented (2026-11-18); visual/device qualification remains open.
- **Extends:** [ADR 0013](0013-web-ui-on-tauri-with-native-video.md).
- **Evidence:** [Implementation and measurements](../implementation/design-performance-stack-2026-11.md).

## Context

Nova needs cinematic composition, tactile controls, purposeful motion and precise dense tools
without spending playback resources on idle UI or effects. Its native media actor, Rust
catalog/AI/resource governor and SQLite ownership already match that division of work. The
observed frontend problem is an eager 1.52 MB JavaScript entry; cache maintenance also performs
synchronous filesystem work from async command handlers.

## Decision

Retain Tauri 2, Rust/Tokio, SQLx/SQLite, libmpv and the React/TypeScript frontend. Keep Tailwind
tokens, Radix accessibility and one Motion vocabulary. Change delivery and scheduling:

- Defer the library until profile selection, and screens/overlays until user intent.
- Keep loaded navigation stacks mounted; code splitting must not reset view state.
- Use Motion's `m` components and the shared `domAnimation` feature set; no competing engine.
- Load the web HLS decoder only on its fallback path. Native builds can eliminate that path.
- Remove unused Vidstack rather than carrying a second declared player component stack.
- Enforce static-import closure and byte budgets from the production Vite manifest, in CI.
- Run cache size/deletion work on a bounded blocking worker. A cancelled waiter cannot
  release the permit of an operation that is still running.

## Alternatives

A SwiftUI/AppKit rewrite would require replacing every route, interaction, accessibility
contract and playback bridge without a demonstrated gain from this workload. Selective native
integration remains appropriate for system capabilities. Svelte/Solid could change UI runtime
cost but would not fix eager media decoding or backend blocking work. Electron adds a browser
runtime; a remote service/database adds networking and changes local-first ownership.

## Consequences

First use of a deferred feature can show a real loading state. It must allow cancellation,
maintain focus and expose reload/return on failure. No fake content or progress is introduced.
JavaScript byte reductions are measured delivery improvements, not proof of frame rate,
memory, energy use, player startup time or real-device reliability. Those require native
release-build profiling with a real library and device.
