# Nova design contract

Nova is a personal cinema and television receiver, with a library that lives on the user's Mac.
This document is authoritative for frontend design. Preserve the actual catalog, playback,
profile, provider and model contracts; presentation changes must not replace them with demos.

## Art direction: the private screening room

Warm projection light, ink surfaces, ivory typography and precise broadcast instrumentation.
Artwork is the expressive layer. Chrome is quiet and tactile. Home is an editorial programme;
films are a cinémathèque; shows are a returning schedule; live TV is an efficient receiver;
the library is a personal collection; settings are a readable control room.

Give each page a focal point. Use open composition, fine rules and changes in scale before
adding another card. Never invent recommendations, ratings, artwork, progress or activity.

## Foundations

Tokens live in `apps/desktop/src/styles/globals.css`; saved accent preferences continue to
override brand tokens through `useAccentTheme`. Do not hardcode amber in new components.

| Role | Token / value | Convention |
| --- | --- | --- |
| Canvas | `background`, `surface`: #0a0a0c | Continuous dark canvas, never pure black |
| Raised surface | `card`, `surface-raised`: #151516 | Opaque controls and configuration |
| Overlay | `popover`, `surface-overlay`: #202020 | Menus, distinct from the canvas |
| Ink | `foreground`, `text-primary`: warm ivory | Main text |
| Secondary ink | `text-secondary`: 68% ivory | Descriptions, not disabled text |
| Quiet ink | `muted-foreground`: 58% ivory | Metadata; maintain contrast |
| Brand | `primary`, `brand`, `ring`: #e0a33e | Primary action, focus, selection, live position |
| Destructive | `destructive`: #ef4444 | Error or destructive action only |
| Rules | `border`: 10% ivory; `border-strong`: 18% | Separate hierarchy without boxes |

Inter Variable is the UI/body face at 400/500. Bricolage Grotesque is display only, at 500.
The type scale is 12/14/16/18/22/28/36px. Hero titles may scale responsively up to 36px;
prefer the actual title logo when available. Eyebrows use 12px, medium, uppercase, .16em
tracking. Technical times, counts and progress use tabular numerals. Arabic/CJK fallbacks
remain declared. No external font requests.

Spacing follows 4px increments. `--page-gutter` scales from 24 to 64px; use
`px-[var(--page-gutter)]` for page alignment, including rails and hero content. The 72px
desktop title bar clears traffic lights. Content begins at 112px (`--page-top`), 144px beneath
the compact two-row navigation below 640px. At compact widths use
icon navigation with accessible labels, wrap filters, stack headers and collapse secondary
guide chrome. Native desktop minimum is 1024×600; smaller browser previews remain usable.

Radii: 6px badges, 8px inputs, 12px buttons/panels, 16px dialogs and hero frames. Reserve
circles for avatars and compact icon controls; avoid pill-shaped primary actions. Shadows
belong to floating layers and artwork. Static fine highlights suggest material; never animate
blur or shadow across a scrolling grid.

`.nova-glass` is reserved for floating menus, player panels and dialogs. Settings groups use
opaque `.nova-settings-card` surfaces; normal page content uses rules and open space.
Honor reduced transparency with opaque surfaces. Never blur video itself.

Lucide outline icons use 1.5px strokes. Playback triangles may be filled as a familiar
transport convention. Brand vectors are existing Nova assets, not a new icon system.
Artwork comes from the real catalog via `Artwork`/`useArtworkSrc`; missing artwork uses
the existing title-based fallback. No unrelated stock art. No newly licensed assets.

Depth comes from the artwork frame, quiet edge lighting and the relation of an overlay to
its trigger. Collection stacks use CSS perspective on hover/focus to communicate grouped films;
reduced motion removes these transforms. No independent 3D canvas is justified for watching IPTV. If a future feature
needs an inspectable 3D object, lazy-load one renderer with a static fallback, bounded DPR,
visibility suspension and disposal. Avoid pointer tilt on navigable catalog grids.

## Components and states

| Surface | Required behavior and treatment |
| --- | --- |
| Buttons | 40px default, 36px compact, 44px primary hero; 12px corners, subtle top light; press scales to .98; focus ring; disabled blocks activation |
| Inputs/forms | Persistent associated label, 40px height, border and focus ring; errors linked with `aria-describedby`; credentials masked; preserve values on failure |
| Selectors/tabs | Radix keyboard behavior; selected state includes shape/indicator as well as color; native scrolling in long menus |
| Navigation | Five persistent sections, visible current location, independent back stacks; search and profile remain available at compact sizes |
| Menus/popovers | `.nova-glass`, 8px internal spacing, 12px radius; Radix focus, Escape and focus restoration; max-height and viewport collision handling |
| Cards | Art first, title and metadata below; consistent aspect ratio; quick actions are sibling controls; keyboard and touch can reach them |
| Panels/dialogs | Named dialog, description, focus trap, Escape, visible close/cancel; scroll body independently; no fixed width beyond viewport |
| Tooltips | Helpful labels/shortcuts on icon actions, never the only accessible name |
| Tables/guide | Stable column alignment, tabular numbers, clear current-time marker; virtualize real large data; never animate each row on scroll |
| Notifications | Readable message plus recovery/dismiss; `alert` for failures, polite `status` for progress; do not invent success |
| Status | Text alongside indicator; progress from actual job/download/import events; indeterminate only while actual work runs |
| Loading | Skeleton matches final geometry; stop on failure; no endless skeleton in place of an unavailable value |
| Empty | Explain the actual condition and offer the appropriate action: add playlist, browse, clear filters or retry |
| Error | Keep context, explain what failed, provide retry when possible; preserve working partial results |
| Visualization | Only measured catalog, playback or storage data; text equivalent; no decorative charts |

Feature compositions: Home pairs a real artwork showcase with live/resume/discovery modules.
Films use a letterboxed spotlight and curated shelves. Shows foreground progress and the week.
Library uses saved/history modes. Search has a prominent input, removable interpretation chips,
working example queries and grouped results. Title pages pair a poster with facts, playback
choices, preparation state, cast and episodes. Live uses category navigation, a guide/wall toggle,
real time and a channel preview. Player chrome stays readable over every picture; captions,
quality, audio, cast and transcript retain their real state and session guards.

## Motion and scrolling

Use the existing `@/lib/motion` vocabulary and CSS tokens. One animation owner per property.
CSS handles hover/focus/press. Motion handles deliberate entrance and overlay sequences.
Enter: `cubic-bezier(.16,1,.3,1)`, 200ms. Exit: `cubic-bezier(.7,0,.84,0)`, 150ms.
Large layout transitions: at most 400ms. Springs use the shared stiffness/damping; no custom
bouncy navigation. Menus rise 6px from their control; screens crossfade without rearranging
saved scroll position. Never add per-frame React updates for decoration.

Motion represents navigation, touch, state or real progress. Showcase rotation pauses on
hover/focus, document invisibility, overlays and reduced motion; manual selection pauses it.
No perpetual shader, orb, metal shimmer or parallax background. Skeleton shimmer exists only
while loading. Keep native scroll, focus scrolling, spatial keyboard navigation and independent
screen restoration. No Lenis or ScrollTrigger in settings, guide, rails or nested screens.

`prefers-reduced-motion` removes transforms/loops centrally. `prefers-reduced-transparency`
removes backdrop filters. No animated texture, shader or 3D scene is required for the product.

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

Reviewed 2026-11-18. These entries are references, not installed dependencies. Preserve all
entries when extending the library. No upstream component code was copied for this redesign.

| Resource | Research and decision for Nova |
| --- | --- |
| [Paper Design Liquid Logo](https://github.com/paper-design/liquid-logo) | Material/identity reference only. PolyForm Shield conditions require a fresh license check before reuse; existing SVG identity is lighter and legible. |
| [Liquid Glass JS](https://github.com/dashersw/liquid-glass-js) | Upstream identifies MIT; its capture/refraction approach adds rendering work over video. Use existing CSS glass instead. |
| [React Three Fiber](https://github.com/pmndrs/react-three-fiber), [docs](https://r3f.docs.pmnd.rs/) | React 19 pairs with R3F 9 per upstream. Suitable for meaningful object inspection; no current media workflow needs another renderer. Verify exact package/license before a future install. |
| [Shader Gradient](https://github.com/ruucm/shadergradient) | Upstream MIT, React/Three renderer; atmospheric reference. Artwork supplies atmosphere without a continuous GPU scene. |
| [Libraries.dev / Thinking Orbs](https://libraries.dev/) | Processing/interaction reference. Inspect individual asset terms before reuse. Existing job progress is clearer than an orb; never imply idle inference. |
| [Lenis](https://github.com/darkroomengineering/lenis), [site](https://lenis.dev/) | Upstream MIT. Useful for editorial storytelling; native scrolling suits Nova's nested/virtualized browsing and restoration. |
| [GSAP](https://github.com/greensock/GSAP), [docs](https://gsap.com/docs/v3/) | Timelines, ScrollTrigger, SplitText, MorphSVG, MotionPath, Flip, Observer, Draggable and Inertia are candidates only if sequencing warrants a second motion system. Verify current standard license before adoption; existing Motion covers this redesign. |
| [Vanta.js](https://github.com/tengbao/vanta), [site](https://www.vantajs.com/) | Upstream MIT, Three/p5 background effects. No background renderer over a video app; use static light composition. |
| [React Bits](https://github.com/DavidHDev/react-bits), [site](https://reactbits.dev/) | Upstream MIT + Commons Clause; review exact terms before code reuse. Reference for tactile feedback, not a competing component system. |

## Surface audit and verification record

Track implementation and evidence in `docs/implementation/frontend-redesign-2026-11.md`.
Required coverage: launch/profile/recovery; source import; shell/palette; Home; films/shelves;
shows/schedule; live guide/wall/preview; library/history; search; movie/series/channel details;
player/captions/audio/quality/transcript/cast; all seven settings sections; shared dialogs,
menus, notifications; loading/empty/error; compact layouts and accessibility preferences.

Future frontend work reads this contract first. Update it when a significant convention changes.
