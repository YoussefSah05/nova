# NOVA Spatial 2.0 implementation log

Started 2026-11-27 from `nova-design-kit.zip`. The kit was inspected before editing. Its three reference PNGs are composition references; its fictional SVG posters and catalog are not wired into production. The proposed wordmark, reference visuals, manifest and design contract are kept under `docs/design/nova-spatial-kit/`; the app imports only the wordmark.

## Decisions

- Keep Tauri/Rust as the only source of catalog, EPG, membership, progress and playback truth. React owns transient scene state. No streaming engine change.
- Keep existing section stacks so returning to a section restores its mounted screen and scroll. Orbit uses its own native scroll position and bounded 20-title catalog chapters.
- Use R3F 9 / Three.js for actual poster planes and perspective camera travel. `OrbitScene.tsx` is lazily imported; `OrbitStage` keeps content metadata, buttons and alternate navigation in the DOM.
- Use one animated controller per property: R3F frame-rate-independent camera/mesh damping for depth; CSS for DOM reveal; native scroll for momentum. No Lenis inside Orbit.
- Keep the flat virtualized catalog, search, EPG and player as direct DOM paths. No fake catalog data.

## Completed (2026-11-28 rewrite on the kit components)

The first pass (an `OrbitCatalog` over 20-title chapters, a Live surface above the guide) was replaced by one engine in `apps/desktop/src/features/orbit/`, following `docs/design/nova-spatial-kit/components/orbit-pose.ts` and the spec:

- **Pose and camera path** (`pose.ts`, tested): depth 3.5 per title, alternating side fan growing with distance, yaw ≤ 22°, passed titles fade before d = −0.85; commit hysteresis 0.58 / 0.42, snap after 150 ms idle, one title per 520 px of native scroll; render window 2 behind / 4 ahead plus 2 preloaded.
- **Renderers**: lazy R3F scene (`OrbitScene.tsx`, demand frame loop, paused while playing or off screen, rounded-rect shader with contain fit and rim, focus glow and floor arc only on the committed title, `setViewOffset` reframing to 42% when details reveal, pointer parallax ≤ 1.5°); CSS 3D fallback (`CssOrbit.tsx`) with the same camera perspective, used without WebGL 2, on low power, reduced transparency or a lost context; reduced motion shows the focused title only.
- **Details** (`OrbitDetail.tsx`, `details.tsx`): resting caption always readable; full reveal after a 180 ms pointer rest, keyboard focus or a touch tap; hover never changes the committed title; Escape dismisses. Movies: facts, certification, trailer when one exists, Resume/Play, My List, Details. Series: Resume / Next / Start watching, Episodes, Details. Live: LIVE only while a programme spans now, otherwise "Schedule unavailable" / "Off air"; on now with progress and time left, up next ×3, local time zone and guide freshness.
- **Episodes** (`EpisodesPanel.tsx`): in-stage season chips and episode list with a stable 16:9 still; per-series season/episode memory; spoiler-safe toggle (new `ProfileSettings.spoilerSafe`).
- **Browse memory** (`browseMemory.ts`): the committed title per section, playlist and filter set, in memory and sessionStorage.
- **Sections**: Discover (mixed: in progress → Resume, favourite channels on air → Watch live, new films and series; chips All / Continue / Movies / Series / Live). Movies and Series (Orbit by default, genre chips, decade / collection / status / sort selects, search, paged catalog via `useOrbitCatalog`, list view keeps the virtualized grid; Series list view keeps shows in progress and this week). Live (Broadcast Orbit with schedules loaded around the focus only; Guide and Wall one toggle away). My Universe (Continue watching with Resume and Remove, Saved and History flat by default, optional Orbit over saved films and series).
- **Header**: one 72 px bar, mark left, Discover / Live / Movies / Series / My Universe centred, search and account right; the playlist switcher, refresh and add-playlist moved to the account menu. ⌘1–⌘5 and the native menu follow the new order.
- **Warp**: title and series pages enter with a 560 ms forward depth ease (`--nova-warp`), plain fade under reduced motion.
- **Backend**: `continue_dismissals` (profile migration 0047) and `dismiss_continue_watching`; dismissal hides a title from every Continue Watching read until it is watched again (one-second timestamp resolution). Tested in `crates/storage/tests/continue_watching.rs`.

## Second pass — launch, player and fixes

- **Launch and profile picker**: obsidian space, a profile-coloured aura and one SVG orbit with a travelling light (`LaunchBackdrop`, `launch.css`); profiles are lit worlds (globe, name, what to continue); Manage is a pill toggle. First launch and the unavailable state use the same composition.
- **Empty library** (`NoPlaylist`): the same backdrop, one primary action, and the three worlds a playlist opens.
- **Search palette**: obsidian slab with a starlight rim, light query line, tracked group labels and a starlight selection rail (`palette.css`).
- **Player visual layer** (`player.css`): tracked kind eyebrow and light title; round 44 px controls with a starlight play primary; framed close; Nova companion pill; a starlight centre ring when paused; an orbital loading ring; and a failed-stream state that explains the failure in plain words (`playbackError.ts`, tested), keeps the engine's message as detail and offers Try again (reopens the title on both engines via `reopenNonce`) and Close. Player logic is unchanged.
- **Orbit fixes**: additive glow and arc shaders carry intensity in alpha (they turned opaque over the DOM aura); designed placeholder cards (`placeholder.ts`) for titles without artwork in WebGL, CSS 3D and still renderers; `orbitWindow` no longer drops planes in catalogs under eight titles (tested); the floor ring is shape-aware; the Live eyebrow shows category and schedule state instead of repeating the channel name; singular/plural counts.
- **Verified** with the snapshot harness against the fixture provider: launch, picker, empty library, all five sections, film page, palette, and the player's failed-stream state (the fixture stream fails to open). Playing video, buffering ring and paused ring were not seen with real media.

## Third pass — My Universe, Settings, dialogs, shared controls

- **Shared controls**: the `Button` family is now pill-shaped everywhere (44 px default), `default`/`primary` is the starlight gradient, `outline` is the Spatial hairline pill; `Select` triggers are pills and their menus obsidian slabs with a starlight checked item. Every screen that uses them (title pages, settings, dialogs) follows.
- **My Universe list view**: Watchlist / Favourites / History as a pill rail with a starlight selection; filters and search in the Orbit toolbar style; designed empty states (ring, light title, outline action); History rows as one obsidian list with starlight progress (`universe.css`).
- **Settings**: obsidian slab with a starlight rim, tracked SETTINGS label, pill section rail, light page title, 44 px close, cards with tracked starlight headings, pill inputs.
- **New / edit profile**: the same slab, light title, pill name field, round 44 px colour swatches in one row with a starlight ring on the chosen one.
- **Verified** by snapshot: My Universe (watchlist and history), Settings (playback & captions), New profile. A film page after the Button change was not captured: the validation window reported `visibilityState=hidden`, which pauses animation frames, so motion-driven content stayed at its start state. Tests cover behaviour; the look of title pages with the new pills is unverified.

## Fourth pass — My Universe showcases

- **Presentation switch** beside the saved-list filters, remembered per media type
  (`nova.universe.showcase.<tab>`). Channels: Sphere (default), Shelf, Ring, Grid. Films and
  shows: Hero (default), Gallery, Sphere, Grid. Search and order apply to every view; the
  showcases read the first page of the grid query (Sphere 16, Ring 12, others 40–60) and link
  to Grid when there are more.
- **Sphere** (`showcase/SphereScene.tsx`, lazy): saved items as lit WebGL planets around a
  gold-lined core with a ring, fog and stars. Channel logos sit on a surface picked from the
  logo's tone (porcelain for dark ink, the logo's own colour for boxed or light logos, a monogram
  without one); film planets wrap the backdrop. Drag to turn, click or arrow keys to bring a
  planet forward, Pause/Spin, Enter for the main action. Rendering stops while the screen is
  inactive, hidden or off screen; Reduce motion stops turning. Without WebGL or after a context
  loss it shows a designed message and a button to the Shelf or Hero view.
- **Shelf / Ring** for channels and **Gallery / Hero + tilted shelf** for titles, all with
  starlight selection, arrow keys, previous/next buttons and Reduce-motion stills. Choosing a
  logo or banner selects it; Watch live / View details acts (no accidental play).
- **Artwork**: banners use `get_title_art` (text-free backdrop + title logo) for the selected
  and nearby titles, the summary backdrop otherwise, and a blurred poster when a title has no
  backdrop. No new artwork provider was added.
- **Verified** with a scratch copy of the real library (deleted afterwards) in the validation
  window: Hero, Gallery, film Sphere, channel Sphere and Shelf render with real art. The Ring
  view's coin layout was fixed after a capture showed every coin stacked in the centre; the fix
  (container-relative offsets) was not captured, because the validation window stopped
  delivering new frames. Gallery spacing was widened after the same session, also not
  recaptured.
- **Bundle**: `features/orbit/placeholder.ts` imported three.js for its GPU texture, which put
  the renderer in an eager chunk once a second scene shared it (Home grew to 1.39 MB). The
  texture moved to `placeholderTexture.ts` (used only by the lazy Orbit scene), and three.js is
  emitted as the shared `react-three-fiber` renderer chunk the ADR 0016 budget expects. Build
  budget passes: startup 415.1 KB, Profile + Home 641.7 KB, player 780.4 KB; the renderer chunk
  (752.6 KB) loads only with a WebGL scene.
- **Data notes**: one provider logo in the copy was a Cloudflare "content restricted" image
  rather than a logo; Nova shows it as given. The user's profile has nothing saved yet, so these
  views show their empty states until titles or channels are saved.

## Not done / not verified

- Optional muted preview video on focus: not implemented (spec marks it optional; needs a cheap preview source per title).
- Per-title audio-language badges in Orbit: not probed (one stream probe per title is too costly); the detail page keeps the full audio list.
- Episode deep links in the navigation route: per-series memory restores the season and episode instead.
- No real-provider session, Tauri window screenshot, TV remote or frame-time measurement: the 60 FPS target, artwork scale and readability against the kit references are unverified.

## Validation and findings

- `pnpm --filter @nova/desktop typecheck`: passed.
- `pnpm --filter @nova/desktop lint`: passed before the final Live/Series changes; rerun for signoff.
- `pnpm --filter @nova/desktop build`: passed after lazy scene split. Startup 435.7 KB JS / 140.8 KB gzip; Profile + Home 619.1 KB JS / 205.0 KB gzip, within the repository budgets. The first eager R3F build reached 1,560.5 KB for Home and failed; the lazy boundary fixed it.
- `src/app/AppShell.test.tsx`: 14/14 passed after updating intentional design-label and Orbit interaction expectations. Full frontend test suite to rerun after final edits.
- No real-provider, TV remote, Tauri window, browser screenshot or frame-time measurement has been completed yet. The 60 FPS target is unverified.

## Remaining work

- Visual QA on desktop, compact and touch layouts with a real playlist; compare perspective, artwork scale and readability against kit references. A Tauri/provider session is needed to exercise cached art, EPG availability and native player launch.
- Add a measured frame-time probe under a populated catalog and refine camera path, snap, texture cache and quality tiers based on device results.
- Improve World Entry / Warp continuity into detail routes, and return focus restoration to the selected poster. Existing navigation stack restores the root view but the visual camera-to-detail handoff is not yet implemented.
- Add trailer reveal only where a real trailer URL exists in the backend. The current UI offers Details, Play and My Universe actions; it does not display a nonfunctional trailer button.
- Validate all player controls and live stream transitions on an actual provider/device. The player was preserved, not rewritten.
