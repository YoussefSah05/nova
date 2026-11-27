# Frontend redesign — 2026-11-18

Implementation is present across the frontend. Final acceptance remains pending actual
rendered visual inspection and real provider/device probes. This is not a claim that the
entire redesign has completed visual QA.

## Direction and scope

[`DESIGN.md`](../../DESIGN.md) is the frontend authority: a private screening room with warm
ivory type, amber selection, opaque configuration panels, restrained floating glass,
artwork-led browsing, precise guide instrumentation and consistent tactile controls.
The full nine-resource creative catalog is preserved with upstream links and adoption decisions.
No dependencies or copied external effects were added.

Navigation stacks, virtualized queries, profile/source ownership, persistence and native
playback/cast/caption contracts remain in place. There are no demonstration replacements.
Existing saved accent colors and custom profile colors remain supported. Avatar initials
choose contrasting ink, and low-contrast metadata uses the semantic text token.

## Surface checklist

| Surface | Implementation / review | Evidence and remaining work |
| --- | --- | --- |
| Launch, profiles, recovery | Dimensional static brand composition, profile materials, readable initials, form labels, busy/error/focus paths; recovery uses shared material | Profile/recovery/form tests; rendered layout pending |
| Playlist setup/import | Named Radix dialog, focus containment/restoration, linked errors, real connecting/import/ready state | Import tests; real provider not probed |
| Shell and navigation | Icon + label sections, visible selection, adaptive search, persistent playlist switcher; compact two-row navigation | Navigation and AppShell tests; native traffic-light/layout inspection pending |
| Command palette | Accessible dialog, Escape/focus handoff, actual pending/error/partial results/retry | Dedicated keyboard, modal handoff and retry tests |
| Home | Framed real artwork, editorial module rules, responsive live tiles, useful first-watch navigation, query loading and retry | Showcase/feed/AppShell tests; artwork compositions pending visual inspection |
| Films | Cinémathèque heading, quieter filter bar, letterboxed spotlight, responsive collection/decade shelves; CSS perspective on actual collection stacks | Shelves/facets/grid tests; hover and reduced-motion visual review pending |
| Shows | Dedicated heading, horizontal week schedule, shared landscape cards, progress and season treatments | Series addressing/progress/AppShell tests; schedule visual review pending |
| Library and history | Personal collection heading, coherent saved-view tabs, open composition and readable history/filter metadata | Membership, filters, source reset and history tests |
| Search | Dedicated heading, responsive display input, executable query ideas, removable interpretation chips, actionable no-match state | Existing retrieval/interpretation/AppShell coverage; rendered results pending |
| Movie/series details | Poster/facts composition, less empty hero space, expandable full synopsis, action divider, season/episode/cast treatments | Detail, preparation, episode addressing and playback-choice tests |
| Live guide, wall and channel bundles | Receiver heading, ruled categories, selected accent, responsive preview width, consistent channel detail/guide surfaces | Guide keyboard/query/AppShell tests; real guide and compact visual review pending |
| Player, remote, captions, transcript | Consistent tactile controls, stronger selected options/progress, shared glass; no native transparency or session changes | Existing player/caption/audio/seek/cast/remote tests; real playback, TV and performance unverified |
| Seven settings sections | Opaque shared groups, responsive icon sidebar, clear hierarchy, readable metadata; all real actions retained | Settings persistence and section tests |
| Shared controls and states | Consistent buttons/tabs, gutters/type/contrast, focus, touch quick actions, native scroll, reduced motion/transparency; rail failure ends skeleton | Shared/behavior tests; cross-screen visual QA pending |

## Validation

Commands: `just typecheck`, `pnpm lint`, `pnpm test`, `pnpm -C apps/desktop build`.
TypeScript and ESLint passed. Vitest passed **99 files / 485 tests**, including eight added
checks for profile keyboard focus/save recovery, contrasting avatar ink, palette focus handoff
and query retry, and shelf failure recovery. Existing mock-related React warnings remain in
the test output. `git diff --check` passed.
The production frontend build reports a large main chunk (about 1.5 MB minified); this work
adds no renderer or animation dependency. No new native bundle, GPU/frame-rate benchmark,
provider connection, TV handoff or live playback probe is claimed.

The current Vite frontend and an existing native debug binary were launched with
`NOVA_VALIDATION_DIR=/private/tmp/nova-redesign-validation`, isolated from personal profiles.
No screen capture was available in that session, so no screenshots or rendered visual
inspection could be obtained. A rendered inspection is necessary to finish visual acceptance.

Next acceptance pass: inspect launch, empty library/import, populated Home, films, shows,
live guide/wall, library/history, search, both title types, all settings tabs and player/remote
at 1440×900 and the native minimum 1024×600; also inspect compact browser layouts and reduced
motion/transparency. Use a permitted real provider/device for end-to-end playback checks.

The tracked token index and this record point to the design contract.
