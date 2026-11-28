# NOVA Open Geometry controls — 2026-11-28

Branch `feat/open-geometry` (based on `feat/nova-cohesion`). Design rules and
code map: [`../design/open-geometry/README.md`](../design/open-geometry/README.md).

## What changed

- **Glyphs.** The package's 24-grid single-stroke SVGs live in
  `apps/desktop/src/assets/open-geometry/icons/`, generated into
  `components/icons/glyphs.ts` and rendered by `Glyph`. Named exports keep the
  old icon names, so call sites changed only their import path. `lucide-react`
  is removed. One stroke weight for the set (never under 1.25 px on screen).
- **Shared primitives.** `Button` (all variants), `PrimaryAction`, `Selector`,
  tabs (tracked text with an underline), Select trigger and text fields (open
  baseline), Switch (hairline and travelling ring), Slider (hairline track,
  open ring thumb), dropdown items (amber and underlined when highlighted), the
  global focus ring (1.5 px amber).
- **Surfaces.** Sidebar (star marks the current section), Discover, Movies,
  Series and Orbit stages, title pages (Play in the orbit, open save, favourite
  and trailer actions, versions marked by a star), Live categories and guide,
  channel preview, My Universe (tabs, presentation switch, steppers, Continue
  cards), Search (field, applied filters, interpreted terms), Settings
  (section navigation, close, fields, badges), profile creation, add-playlist
  steps, the empty playlist state, the command palette, and the player: control
  bar, centre play inside the orbit, cast and AirPlay buttons, captions menu and
  styles, live badge and Go live, Up next, skip intro, sync, guide scopes,
  episode browser, notices and the remote (TV) playback screen.
- **My Universe opens on Orbit.** The view choice is stored under
  `nova.view.universe`, so a List choice saved under the old default no longer
  hides Orbit. The Orbit / List switch is in the header of both views.
  Continue watching is in the List view (and on Home).
- **Fixes found during the pass.** Channel logos on Continue cards were drawn at
  natural size and spilled out of the card; they are now contained. The film
  page showed the Cast heading twice.

## Checks

- Typecheck, ESLint and all 537 frontend tests pass (new: glyph table/stroke
  tests, My Universe opens on Orbit over an old List choice).
- Rendered in the desktop app against the real library (validation data
  directory): Discover, Live guide, Movies, Series, Search, My Universe (Orbit
  and List), Settings and a film page.

## Not verified

- The player controls, cast/AirPlay screen, Up next and skip-intro were changed
  in code and pass their tests but were not rendered with real playback.
- Profile picker, add-playlist dialog and error states were not re-inspected
  visually after the change.
- Ten-foot (56 px) targets and remote navigation were not tested on a TV.
