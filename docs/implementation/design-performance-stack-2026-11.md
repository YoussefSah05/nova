# Design and performance stack — implementation contract

## Reconciliation and decision

The worktree already contains the frontend redesign; preserve it. The current M00–M31 and
AI01–AI24 reconciliation in `../nova-implementation-status.md` remains the roadmap map.
This work addresses the delivery/runtime boundary in M22 and resource contention in M05;
it does not start an identity, catalog, inference or playback replacement milestone.

| Area | Existing implementation | Gap and decision |
| --- | --- | --- |
| Rust/Tauri/native video | Playback actor, libmpv/Core Animation, local IPC, resource governor | Retain; video does not run through React. No demonstrated reason for Electron or a SwiftUI rewrite. |
| React/TypeScript | Complete product routes, durable navigation stacks, typed IPC | Retain; change eager composition to feature boundaries with real loading/failure/cancel paths. |
| CSS/Radix/Motion | Design tokens, accessible primitives, existing motion vocabulary | Retain; load the smaller Motion feature set needed by existing entrances and gestures. |
| Web HLS fallback | `hls.js` is eagerly imported even though native mpv is selected | Load only on the web fallback path; cancellation must prevent late module loads attaching an obsolete stream. |
| Player dependencies | Vidstack declared but no imports anywhere in `src` | Remove unused dependency and its lockfile closure; keep real native/web playback paths. |
| SQLite/SQLx | Local profile DBs, indexes, WAL, async SQLx queries; measured past query fixes | Retain; no server database/network layer is justified for a local library. No schema changes. |
| Backend maintenance | Some cache directory walks and deletes call synchronous filesystem APIs inside async commands | Use a bounded blocking worker; keep its permit until the operation ends even if the IPC waiter is cancelled. |
| Startup evidence | Production app was one 1,516,457-byte JS entry (about 472.7 KB gzip) | Measure static import closures before/after, enforce startup/library budgets, keep optional code out of initial execution. |

Tauri uses the system webview and a Rust core ([upstream architecture](https://v2.tauri.app/concept/architecture/)).
React's [lazy](https://react.dev/reference/react/lazy) caches module promises and forwards failure
to an error boundary. Motion documents [smaller feature sets](https://motion.dev/docs/react-reduce-bundle-size).
Tokio documents [blocking workers and their cancellation limits](https://docs.rs/tokio/latest/tokio/task/fn.spawn_blocking.html).
SQLite's [WAL documentation](https://www.sqlite.org/wal.html) supports concurrent readers/writers,
with one writer and checkpoint trade-offs; changing databases does not remove application work.

Alternatives considered: SwiftUI/AppKit for selective native integration (valuable where native
APIs require it, but rewriting every screen has no measured benefit here); Svelte/Solid for a
smaller UI runtime (would still ship the same media decoder and require replacement of working
Radix/Motion/query integrations); Electron (adds a bundled browser); a server backend/database
(adds network/process ownership without helping local-first media). These are product-specific
engineering decisions, not claims that one framework always wins benchmarks.

## Implementation

Reuse existing screens, providers, queries, overlays, native playback and generated DTOs.
Split application entry, screens, settings, source setup and player with local module loading.
Keep visited screens mounted and scroll/focus ownership intact. Loading overlays must trap
focus and provide cancel; chunk failures must offer a real reload/cancel path. No fake content,
timed progress or decorative processing animations. Optional features load on intent rather
than being warmed indiscriminately in the background.

Use existing Tokio for bounded filesystem maintenance, with no additional scheduler, storage
format, migration, command or DTO. Keep cache size semantics and best-effort cleanup intact.
Directory walks must not follow symlinks or recurse on the call stack.

Verification: production build and import-closure byte measurements; budget regression tests;
frontend navigation, focus, cancellation and lazy-load failure tests; targeted Rust tests for
directory accounting and blocking-worker cancellation/concurrency; typecheck, ESLint, rustfmt
and relevant Cargo checks. Existing provider/TV/device validation gaps remain explicit.

## Results

Validated through 2026-11-19 using the pinned Node 22.22.3 toolchain. The machine-readable
record is [`frontend-delivery-2026-11-19.json`](../evaluations/frontend-delivery-2026-11-19.json).
The comparison uses the redesigned worktree before and after delivery changes, not an unrelated
application or a synthetic replacement UI.

| Production JavaScript | Before | After |
| --- | ---: | ---: |
| Profile-picker startup, including static imports | 1,516,457 bytes | 415,816 bytes |
| Startup gzip | 472,698 bytes | 133,545 bytes |
| Profile + Home static import closure | 1,516,457 bytes | 650,802 bytes |
| Profile + player static import closure | 1,516,457 bytes | 803,595 bytes |
| All emitted JavaScript | 1,516,457 bytes | 1,076,130 bytes |

Startup delivery is **72.58% smaller** (71.75% gzip). The largest chunk is now 415,816 bytes;
the production build has no large-chunk warning. The enabled native player path allows the
bundler to eliminate the unreachable web HLS decoder; its guarded asynchronous import remains
in source for a future supported web-fallback build. All existing native playback APIs remain.

The root owns Motion's lightweight feature set. Deferred screens preserve navigation stacks,
scroll state and query ownership. Loading/failure overlays allow cancel or reload, trap focus,
and hand focus to the real dialog without stealing it back. Search waits for its first active
screen before focusing, so a deferred hidden screen cannot take focus from another section.
Unused Vidstack and its unique dependency closure were removed without upgrading packages.
Frozen lockfile consistency was checked in a disposable workspace to preserve installed tools.

Cache size scans and transcript-file cleanup now run through one bounded blocking worker.
The worker retains its permit after waiter cancellation. Directory accounting is iterative,
skips child symlinks (including cycles), counts real files and preserves missing-directory
and best-effort cleanup behavior. No persistence, migration or IPC payload changed.

Checks passed:

- `just build-frontend`: production build, typecheck and static-import/byte budgets.
- `just test-ts`: 101 files / 489 frontend tests.
- `pnpm lint`: ESLint.
- `just test-frontend-budget`: two checker regressions, covering shared imports, cycles,
  dynamic imports and accidentally eager optional features.
- `cargo test -p nova-desktop --lib --locked`: 293 passed, one existing real-provider probe
  ignored because it requires a private probe URL; three new cache maintenance tests pass.
- `cargo clippy -p nova-desktop --lib --tests --locked -- -D warnings` and Rust formatting.
- `pnpm verify-environment --manifest-only` and seven environment-tooling tests. This found
  pre-existing inventory drift: libc was declared as 0.2.186 but both the original committed
  and working lockfiles already used 0.2.191. The inventory/documentation now match the lock;
  no dependency version was changed.
- `git diff --check`.

The broad Rust test suite initially hit the tool sandbox's loopback/network and kernel-read
restrictions. It passed when rerun with the access its existing local fixtures require.
Binding-export tests rewrote generated formatting; those incidental changes were restored.
Existing frontend mock-related React warnings remain in test output.

On 2026-11-19, the workspace's disposable `target/debug/incremental` cache (2.2 GB reported by
`du`) was removed at the user's request. A dry run then identified 1.2 GiB of generated desktop
package artifacts; `cargo clean -p nova-desktop` removed those after validation. Available disk
space rose from 331 MB to about 2.6 GB. Source, installed dependencies, profiles, media, model
weights and the validated frontend build were preserved. The desktop package rebuilds on its
next native launch.

Limits: these are delivery measurements, not measured launch latency, frame rate, memory or
energy improvements. No screen capture was available for the earlier visual pass; no screenshots or visual
acceptance are claimed.
Real provider/TV playback, native release profiling, clean-machine packaging and independent
review remain qualification work. The product was not replaced with placeholder surfaces.
