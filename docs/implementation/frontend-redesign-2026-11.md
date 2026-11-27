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

## Rendered inspection — 2026-11-27

Debug builds now include a snapshot harness (`apps/desktop/src-tauri/src/ui_snapshot.rs`):
with `NOVA_UI_SNAPSHOT_DIR` set, each `*.js` request dropped there runs in the main webview
and the webview's own rendering is saved as a PNG. It uses WebKit's snapshot API, so it needs
no screen-recording permission, and it turns off WebKit's occlusion detection so a covered
window still paints. The native video layer is not part of these images.

Inspected with the synthetic provider (`just fixture-provider`) in an isolated validation data
root, at 1440×900 and the 1024×600 minimum: launch, profile picker, create profile, empty
Home, add playlist, Home, Films, Shows, Live guide and wall, Library, film page, command
palette, profile menu and all seven settings sections. The fixture has no artwork, so these
captures exercise the no-artwork paths; artwork-led compositions still need a real library.

Fixed from that inspection:

| Surface | Defect | Fix |
| --- | --- | --- |
| Live | Guide wrapper lacked `min-w-0`, so it overflowed the gutter and pushed the channel preview off-screen | Contained the wrapper; preview now visible; channel names get 216px |
| Live | "guide data for 0" | "no programme guide yet" / "N with a guide" |
| Shows, Live wall | Single-page grids showed "Page 1 · 1 titles on this page · 1 source entries" and pager | Pager only when paged; range copy without the provider-entry count |
| Shows | Fallback card printed the title twice | Colour-only fallback where the card overlays the title |
| Film page, Home | No-artwork heroes were a near-black void (86vh on films) | Title colour field; film header sizes to its content; showcase prefers titles with artwork |
| Profile picker | "Watched 2m ago" from the last time the profile was opened | "Opened 2m ago" |
| Settings | Avatar palette differed from profile creation, so no colour showed as selected | One shared named palette, check mark on the selection |
| Settings | Four primary download buttons | Captions stays primary; dependent models are secondary |
| Add playlist | Title case "Add Playlist" | "Add a playlist" |

Open from the same inspection: the brand reads "Nova" on launch and "nova." in the shell; the
launch, empty-Home and picker screens reuse one large-N/rings composition with an empty right
half; language preferences are free-text ISO codes; the Home showcase fills the 1024×600 first
view. Player, captions, remote and casting still need real media; reduced motion and transparency
still need a system-preference pass.

## Focal Atlas Home — 2026-11-27

Home now uses a movable title focus and three selectable paths in place of the rotating
showcase and stacked modules. It starts with the latest unfinished title, otherwise a
recent title with artwork, otherwise a recent or favourite channel. Related titles,
recent additions, watched channels and guide programmes come from existing provider
queries. Playback, details and My List use the existing application actions. Mouse tilt,
Flip transitions and the deferred R3F depth layer respect the shared effects gate;
no-artwork and effects-off states keep the same layout.

The focused choice tests, TypeScript, ESLint and frontend bundle budget pass. A native
snapshot with the synthetic provider showed the title, actions and choice paths; a detail
action opened the title page. The synthetic fixture has no artwork and no playable media.
The current window manager did not honor 1024×600 snapshot resize requests, so that layout
remains unverified; provider playback and artwork-led depth also remain unverified.

## Film page follow-up — 2026-11-27

The film hero now keeps portrait poster art in its own frame and reserves the wide backdrop for
actual backdrop art. With neither asset, the title-colour backdrop and framed poster fallback
still give the page a deliberate composition. The poster, hero-size title, playback controls and
source panel form three columns when there is room; the source panel moves below the details on
narrower windows. The existing source choice and playback paths are unchanged.

Rendered in the native validation build with the synthetic M3U fixture and no artwork. The film
page was inspected at 1440×900 and 1100×700; the fallback frame, source panel and controls are
visible without horizontal clipping. An attempted 1024×600 harness resize produced a
1728×1084 snapshot, so the exact minimum-window layout remains unverified. Real artwork and
playback on a provider remain unverified. `just build-frontend`, the focused AppShell and source
panel tests, typecheck, lint and `git diff --check` passed.
