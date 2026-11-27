# Nova design contract

Nova is a personal cinema and television receiver, with a library that lives on the user's Mac.
This document is authoritative for frontend design. Preserve the actual catalog, playback,
profile, provider and model contracts; presentation changes must not replace them with demos.

## Art direction: Nova 2, the cinematic receiver

Ink surfaces, warm ivory type and amber light — now led by the artwork. Every artwork page takes
its light from the image (`--ambient`, `lib/ambient.tsx`), so the app changes mood per title.
Home is a full-bleed programme; films are a cinémathèque with collections you can hold; shows
are a weekly schedule; live TV is a precise receiver; the library is a personal collection;
settings are a readable macOS control room.

**One focal point per page:** a full-bleed hero or an oversized title, never two. Rows follow
with clear steps in scale. Use open composition and changes in scale, not rules under every
header. Never invent recommendations, ratings, artwork, progress or activity.

## Foundations

Tokens live in `apps/desktop/src/styles/globals.css`. Saved accent preferences override the
brand tokens through `useAccentTheme`. Don't hardcode amber in new components.

| Role | Token / value | Convention |
| --- | --- | --- |
| Canvas | `ink-0`, `background`: #050507 | Continuous canvas |
| Surface ladder | `ink-1` #0b0b0f · `ink-2`/`card` #121217 · `ink-3` #1a1a21 · `ink-4`/`popover` #24242d | Cards, raised controls, menus |
| Ink | `foreground`: #f5f2ec | Main text |
| Secondary / tertiary / disabled | 72% / 52% / 32% ivory | Descriptions, metadata, unavailable |
| Brand | `primary` #e89f35, scale `amber-300…700` | The main action, focus, selection |
| Live | `live`: #ff453a (systemRed) | On-air state only |
| Success / warning / info | #30d158 / #ffd60a / #0a84ff | System states |
| Intelligence | `intelligence`: #bf5af2 (systemPurple) | AI work, so it never reads as the brand |
| Rules | `border` 12% · `border-subtle` 8% · `border-strong` 18% | Hierarchy without boxes |

**Typography.**
- SF Pro (`-apple-system`) is the interface face: native, optically sized, no font download.
- Bricolage Grotesque is display only, at 600 with tight tracking. Inter remains the
  non-Apple fallback.
- Role scale (size / line height):

  | Role | Size |
  | --- | --- |
  | caption | 11/14 |
  | footnote | 12/16 |
  | body | 13/18 |
  | callout | 15/20 |
  | headline | 17/22 semibold |
  | title3 | 20/25 |
  | title2 | 24/30 (row titles, `.nova-row-title`) |
  | title1 | 32/38 |
  | display | 48/52 |
  | hero | clamp(56, 6vw, 88), `.nova-hero-title` |

- Prefer the real title logo in heroes.
- Eyebrows are footnote, semibold, uppercase, +.12em.
- Times, counts and progress use tabular numerals. Arabic/CJK stacks stay declared.

**Spacing and layout.**
- Spacing follows 4px increments. `--page-gutter` runs 24–64px, and page content aligns to it.
- Window geometry comes from macOS: `--traffic-inset` (traffic lights), `--safe-top`,
  `--notch-left` / `--notch-right` (camera housing in fullscreen).
- Nothing interactive sits under the notch.
- Native minimum window is 1024×600.

**Radii.** 6 badges · 10 controls · 12 large buttons · 14 cards · 16 dialogs · 22 sheets.
Circles are for avatars and icon buttons.

**Materials.**
- Opaque ink cards hold tools and settings.
- `.nova-glass` is for floating menus, panels and dialogs.
- `.nova-glass-control` (liquid glass: saturated blur, specular edge, light rim) is for
  controls over still artwork and floating chrome.
- Glass never sits over video or inside scrolling rows.
- Reduced transparency swaps glass for opaque ink.

**Buttons** (`components/ui/button.tsx`).
- `primary` (solid amber, one per view).
- `glass` (over artwork).
- `tinted` (amber tint on plain surfaces).
- `outline`, `ghost`, `link`, `destructive`.
- Sizes 32 / 40 / 48, with round icon buttons at 32 / 40 / 44.
- Press scales to .97, and every variant shares one focus ring.

**Icons and artwork.**
- Lucide icons at 1.5px stroke, sized with the type.
- Playback triangles are filled.
- Artwork comes only from the real catalog via `Artwork` / `useArtworkSrc`. Missing artwork
  uses the title's typographic fallback.

## Components and states

| Surface | Required behavior and treatment |
| --- | --- |
| Buttons | 40px default, 32px compact, 48px hero; 10–12px corners; solid amber / liquid glass / tinted; press scales to .97; focus ring; disabled blocks activation |
| Inputs/forms | Persistent associated label, 36px height, inset edge and amber focus halo; errors linked with `aria-describedby`; credentials masked; preserve values on failure |
| Selectors/tabs | Radix keyboard behavior; two-to-four exclusive choices use `SegmentedControl` (sliding thumb, arrow keys); selected state includes shape as well as color |
| Navigation | Five persistent sections, visible current location, independent back stacks; search and profile remain available at compact sizes |
| Menus/popovers | `.nova-glass`, 8px internal spacing, 12px radius; Radix focus, Escape and focus restoration; max-height and viewport collision handling |
| Cards | Art first; poster, still, logo, feature, person and stack shapes share radius 14 and an inner light edge; focus lifts; quick actions are sibling controls reachable by keyboard and touch |
| Panels/dialogs | Named dialog, description, focus trap, Escape, visible close/cancel; scroll body independently; no fixed width beyond viewport |
| Tooltips | Helpful labels/shortcuts on icon actions, never the only accessible name |
| Tables/guide | Stable column alignment, tabular numbers, clear current-time marker; virtualize real large data; never animate each row on scroll |
| Notifications | Readable message plus recovery/dismiss; `alert` for failures, polite `status` for progress; do not invent success |
| Status | Text alongside indicator; progress from actual job/download/import events; indeterminate only while actual work runs |
| Loading | Skeleton matches final geometry; stop on failure; no endless skeleton in place of an unavailable value |
| Empty | Explain the actual condition and offer the appropriate action: add playlist, browse, clear filters or retry |
| Error | Keep context, explain what failed, provide retry when possible; preserve working partial results |
| Visualization | Only measured catalog, playback or storage data; text equivalent; no decorative charts |

Feature compositions: Home is the Focal Atlas, one movable title focus with Keep watching,
On air and Explore paths. The selected title uses real artwork or the shader fallback;
nearby choices come from progress, favourites, recently added and related-title queries.
The stage keeps playback, detail and My List actions in reach. The optional depth layer
uses one deferred R3F scene behind artwork, with TiltSurface on choices and GSAP Flip
for path changes; all effects obey `useEffectsAllowed()`.
Films use a letterboxed spotlight and curated shelves. Shows foreground progress and the week.
Library uses saved/history modes. Search has a prominent input, removable interpretation chips,
working example queries and grouped results. Title pages pair a poster with facts, playback
choices, preparation state, cast and episodes. Live uses category navigation, a guide/wall toggle,
real time and a channel preview. Player chrome stays readable over every picture; captions,
quality, audio, cast and transcript retain their real state and session guards.

## Motion and scrolling

**Motion.**
- Motion (`@/lib/motion`) owns component state, presence and layout.
- GSAP owns scripted text reveals (`components/nova/SplitTitle`) and shared-element Flip
  sequences.
- CSS owns hover, focus and press.
- Enter: `cubic-bezier(.16,1,.3,1)`, 200ms. Exit: `cubic-bezier(.7,0,.84,0)`, 150ms.
- Layout transitions last at most 400ms.

**Creative effects** (ADR 0016).
- Each one renders only when `useEffectsAllowed()` is true. It is false:
  - while the player is open;
  - on a hidden screen;
  - under reduced motion or transparency;
  - in Low Power Mode.
- When the gate is false, the same composition shows statically.
- The effects:

  | Effect | Component | Where |
  | --- | --- | --- |
  | Shader Gradient light field | `ShaderBackdrop` | Launch, profiles, import, empty states |
  | Liquid Logo N | `LiquidMark` | Launch sweep, About |
  | Tilt and glare | `TiltSurface` | Featured posters, mouse only |
  | Lenis smooth wheel | `useSmoothScroll` | Home and title pages only, never virtualized grids, the guide, settings or nested scrollers |
  | R3F scenes | — | Profile arc, collection stacks, poster wall; one at a time, on-demand frames |

**Progress and pacing.**
- Motion represents navigation, touch, state or real progress.
- Progress visuals (AI preparation, import) follow real events.
- Home focus changes only after a user choice; it never rotates on a timer.

## Engineering and QA

React 19, Tailwind 4, Radix, Lucide and Motion are the approved current stack. Reuse actual
components before extracting abstractions. No new library for an effect CSS/Motion can express.
The application root owns `LazyMotion` with `domAnimation`; import `motion` from the shared
toolkit (its lightweight `m` alias), never the full feature engine from individual components.
Profile selection, section screens, search, settings, setup and player have deferred code
boundaries. Keep loaded screens mounted. Loading is real pending work with cancel where it
blocks navigation; failures offer reload/return and never an endless skeleton. Preserve focus
when a pending overlay hands over to the real one. Do not warm every optional feature on idle.
`just build-frontend` enforces the production budgets: startup ≤450 KB JS /145 KB gzip,
profile + Home ≤800 KB JS, each chunk ≤500 KB. These include static import closures; moving
code into an eagerly imported shared chunk does not evade the budget.
Before new dependencies: verify license from upstream, React/WebKit compatibility, bundle cost,
cleanup and reduced-motion behavior. Pin compatible versions and update the catalog below.

Accessibility: semantic controls, visible focus, associated labels, no nested buttons,
keyboard-complete overlays, meaningful names, non-color selection cues, and readable contrast.
Touch quick actions must not depend on hover. Do not truncate essential errors. Screen-reader
announcements follow actual asynchronous state. All controls need hover/focus/disabled paths.

Performance: retain virtualization, `content-visibility`, artwork sizing/cache, hidden screen
isolation and IPC query ownership. Do not change native player transparency or session behavior
for styling. No always-running new render loop. Build/typecheck/lint and relevant Vitest tests
must pass. Inspect real rendered screens at desktop and compact sizes, including errors and
empty states. Fixture evidence is labeled; provider/TV playback requires a real device probe.
Do not call untested live functionality verified. Commit at the end of a milestone; never push
without asking.

## Creative engineering reference library

Adopted 2026-11-27 under [ADR 0016](docs/adr/0016-creative-stack.md). Upstream code is either
installed as a package or adapted/vendored with its licence notice kept. Preserve all entries
when extending the library.

| Resource | Status in Nova |
| --- | --- |
| [Paper Design Liquid Logo](https://github.com/paper-design/liquid-logo) | Vendored shader + logo parser in `src/vendor/liquid-logo/` (PolyForm Shield 1.0.0, notice kept); drives `LiquidMark` on the Nova N. |
| [Liquid Glass JS](https://github.com/dashersw/liquid-glass-js) | MIT. Its material is expressed as `.nova-glass-control`. Refraction samples known artwork, never page captures or video. |
| [React Three Fiber](https://github.com/pmndrs/react-three-fiber), [docs](https://r3f.docs.pmnd.rs/) | Installed (R3F 9 + drei, MIT) for the profile arc, collection stacks and poster wall; lazy, gated, one scene at a time. |
| [Shader Gradient](https://github.com/ruucm/shadergradient) | Installed (`@shadergradient/react`, MIT) as `ShaderBackdrop`, with a static gradient fallback. |
| [Libraries.dev / Thinking Orbs](https://libraries.dev/) | Reference for the AI-preparation visual; per-asset terms checked before any reuse; driven only by real job events. |
| [Lenis](https://github.com/darkroomengineering/lenis), [site](https://lenis.dev/) | Installed (MIT) as `useSmoothScroll`, for editorial pages only. |
| [GSAP](https://github.com/greensock/GSAP), [docs](https://gsap.com/docs/v3/) | Installed (Standard "no charge" licence); SplitText and Flip for title reveals and poster → page continuity. |
| [Vanta.js](https://github.com/tengbao/vanta), [site](https://www.vantajs.com/) | Held in reserve for the AI-processing visual only. |
| [React Bits](https://github.com/DavidHDev/react-bits), [site](https://reactbits.dev/) | MIT + Commons Clause; patterns adapted in `src/components/nova/` with attribution headers (TiltedCard, SplitText, CountUp; Dock, AnimatedList, CardSwap, Masonry to follow). |

## Surface audit and verification record

Track implementation and evidence in `docs/implementation/frontend-redesign-2026-11.md`.
Required coverage: launch/profile/recovery; source import; shell/palette; Home; films/shelves;
shows/schedule; live guide/wall/preview; library/history; search; movie/series/channel details;
player/captions/audio/quality/transcript/cast; all seven settings sections; shared dialogs,
menus, notifications; loading/empty/error; compact layouts and accessibility preferences.

Future frontend work reads this contract first. Update it when a significant convention changes.
