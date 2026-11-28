# NOVA — Beyond watching.

## Design contract · NOVA Spatial 2.0

Status: active frontend design contract for the React 19 + Tauri 2 desktop app. The supplied reference images are compositional guidance, never production artwork. Rust remains the source of truth for catalog, profile, EPG, playback and progress. The existing navigation stacks and player contracts are retained.

## 1. Brand and product vision
NOVA is a unified entertainment universe for Live TV, Movies and TV Series. Beyond watching is the promise: the experience begins before playback. The viewer moves through content, not through rows of thumbnails. Preserve existing business logic and keep conventional search, guide and list navigation available.

### NOVA Spatial vocabulary
- **Orbit**: scroll-driven spatial browsing, with camera translation along depth as the default, not a rotating carousel.
- **Gravity**: a single committed focal item, clear silhouette and dominant scale.
- **Aura**: restrained artwork-derived ambient color, never a full-screen competing illustration.
- **Warp**: short continuity-preserving route transition, no camera roll or mandatory animation.
- **My Universe**: watchlist, favorites and continue watching. Use plain labels in navigation when clarity benefits.

Brand mark: a wide NOVA wordmark and a thin orbital arc. The supplied SVG is a proposed identity, not a registered or clearance-checked logo. Use the tagline on onboarding and marketing, not every screen. Obsidian surfaces, warm starlight accent, cool secondary tones, and minimal red reserved for verified live status. No permanent stars, duplicate side navigation, heavy chrome, giant planets or bright rings behind every card. Space is a metaphor, not a genre restriction.

## 2. Refined reference visuals
![NOVA focal reveal](docs/design/nova-spatial-kit/references/01-nova-focus.png)
**01 — Gravity / Aura:** target composition. At rest, artwork is central; reveal shifts framing left and reserves a stable right-hand DOM information zone. Use the artwork scale and negative space, not the literal planet, generated metadata, or glow intensity.

![NOVA orbital discovery](docs/design/nova-spatial-kit/references/02-nova-orbit.png)
**02 — Orbit:** artwork-only exploration state. Near posters are large, distant posters recede along a staggered depth path. Treat the ring as optional decorative line, not the scroll track. Use one header. Peripheral content may not obscure active artwork.

![NOVA live](docs/design/nova-spatial-kit/references/03-nova-live.png)
**03 — Live:** landscape broadcast hero, current and next programming, explicit Watch live. Keep neighboring channels landscape or compact logo tiles rather than mixing unrelated route links into the stage. Schedule, channel labels, ratings and availability in images are fictional examples, not actual data.

### Screen compositions (1440 × 900 reference viewport)
- Header: 72px, mark left, Discover / Live / Movies / Series / My Universe center, search and account right. One navigation system only. Stage below header; safe padding 48px desktop, 20px mobile.
- Discover: editorial mixed-content orbit; category filters are DOM controls. Content kind determines aspect ratio and primary action.
- Movies: portrait 2:3 poster at roughly 380 × 570px, center x=605 when revealed; details x=805–1200. At rest center x=720. Nearby posters occupy peripheral edges; no wall of tiny thumbnails.
- Live: active 16:9 surface roughly 800 × 450px, with a schedule region adjacent or below. Guide toggle stays visible. No background video until explicitly requested or authorized preview preference.
- Series: portrait focal poster, Resume and Episodes actions. Selecting Episodes opens a stable landscape still and a DOM season selector + vertical episode list. Keep the episode list scroll independent of Orbit.
- My Universe: Continue Watching and Saved sections with an optional orbit; default to efficient flat browsing for large lists.
- Mobile: artwork stage above inline details, swipe or native vertical scroll, no hover dependency. TV: focus-centered artwork and visible D-pad affordances, no pointer parallax.

## 3. Information architecture
| Route | Experience | Primary CTA | Secondary |
|---|---|---|---|
| /discover | Mixed editorial spatial gallery | Play / Watch live / Resume | Details |
| /live | Broadcast gallery, current program and optional flat EPG | Watch live | Guide, favorites |
| /movies | Forward camera journey through poster planes | Play | Trailer, list |
| /series | Same journey, series artwork opens season/episode browser | Resume / Start | Episodes, list |
| /my-universe | Saved titles and continue watching, spatial or flat | Resume | Remove |
| /search | Conventional fast searchable results, filters by type | Open | Filter |
| /watch/:id | Dedicated accessible video player | Playback | Audio, captions, quality |

Keep the left sidebar persistent (Discover, Live TV, Movies, TV Series, Search, My Universe; Settings and the account at its foot). Collapsed it is an 88px icon rail; hover or keyboard focus reveals labels over the screen edge, and pinning it open gives it a 248px column (remembered). Below 720px it becomes a bottom tab bar. Back is an open chevron with a tracked label at the top-left of the stage. Provide explicit list-view toggle, back behavior, search and category filters; deep links must work without 3D. Save selected ID and browse position per route/filter. Do not force a journey through a long catalog to find a specific title.

## 4. Spatial layout and camera choreography
Desktop target: 1440×900; the stage fills the viewport to the right of the sidebar, under a 56px drag strip that holds Back. Active poster occupies roughly 28–34% of width and 64–76% of height, centered at 42% viewport width when details visible, otherwise 50%. Detail panel width 320–420px, aligned to poster middle. Peripheral posters remain partially visible, staggered in depth, not evenly spaced flat tiles. Use original 2:3 art, contain without stretching. Live cards may use 16:9 program stills in the same focal system. Background is a dark ambient gradient derived from active artwork, not a busy literal 3D room.

### Camera path (recommended MVP)
- Define a continuous index `p` from scroll distance; one item per ~520 CSS px desktop, tune through testing. Clamp to [0, N-1]. Set `activeIndex = round(p)` with hysteresis around boundaries (e.g. 0.58 moving forward, 0.42 back). Maintain separate committed focus and hover ID.
- World poster centers: `z=-i*3.5`; active camera travels to `z=6-p*3.5`. Active artwork on a plane roughly 2.4×3.6 units; camera FOV 38–45 degrees. For future posters fan horizontally using alternating x offset, with amplitude increasing toward the periphery. Apply max yaw ±22° toward camera. Bring focused poster x to zero; optionally offset framing for detail reveal. Past posters move outside view and fade before crossing near plane; no camera intersection. Render only a window around p (e.g. previous 2, next 4), with extra preload neighbors.
- Interpolate camera and poses using frame-rate independent damping (`1-exp(-dt*8)`). One scroll source of truth, not competing smooth-scroll and scroll-control libraries. Native scrolling plus sticky stage first; use Lenis or Drei ScrollControls only if profiling proves necessary.
- Snap gently after input settles (~150ms), never interrupt active input; do not hijack browser zoom, touch gestures, nested episode lists or keyboard tab. Show position indicator and previous/next buttons. No endless wrap in MVP; paginate at catalog end.
- Pointer movement optionally adds ≤1.5° parallax; disable while scrolling, in reduced motion and on touch/TV. Camera remains level. Render a restrained glow only around active object. Keep details in DOM, not texture text.

### Interaction states
| State | Behavior |
|---|---|
| Idle | Sharp active artwork, quiet peripherals, persistent title and CTA |
| Scrolling | Hide hover-only synopsis, interpolate camera, keep navigation fixed |
| Hover | After 180ms on a settled poster, reveal synopsis and actions, shift poster slightly toward camera; maintain reveal while pointer is on panel |
| Focus | Same access as hover, persistent visible focus indicator; no pointer required |
| Selected | Click or Enter opens route/details, not automatic playback |
| Preview | Optional explicit or opt-in muted preview after 700ms; stop on focus/route change; no simultaneous videos |
| Play | Dedicated player route; suspend WebGL and preview |
| Back | Restore prior ID, scroll and focus |
| Error | Inline retry, artwork placeholder, flat fallback if WebGL fails |

Hover must not steal keyboard focus or switch the committed selection; Escape dismisses reveal. On touch tap selects/reveals, explicit play button starts playback. Remote arrows select adjacent logical item; OK opens; Back restores. Keep details usable during pointer travel from poster to panel. Avoid scroll-induced automatic route changes.

## 5. Content-specific experiences
### Live TV — Broadcast space
Use wide current-program art, channel logo, verified LIVE state, current/next title and schedule progress computed from program start/end timestamps. Show local timezone and last-updated state. If no EPG data, say “Schedule unavailable”; if off air, show appropriate state, not LIVE. Genre filters: news, sports, entertainment, kids, etc. Add a conventional time/channel guide for fast scanning; highlight now and support remote navigation. No hover-triggered channel tuning. On Watch live use the authorized stream and offer Go to live if DVR supported. Handle reconnect, geo/entitlement restrictions and stream errors. Do not fabricate quality badges.

### Movies — Cinema corridor
Portrait poster leads to synopsis, year, runtime, certification, genres and available audio/subtitles. Click opens detail view with backdrop and explicit Play, Trailer, My Universe. Continue watching displays progress only when available; resume from saved position. Optional collections by genre use the same camera vocabulary.

### TV Series — Story worlds
Poster opens series detail. Season selector and accessible episode list with landscape stills, episode titles, runtimes and watched status. Episode selection updates detail without a new 3D context. Resume next unfinished episode, with explicit selection and spoiler-safe descriptions when enabled. Keep season/episode deep link and back history.

## 6. Design tokens
Use included `assets/tokens.css`. Brand mark: `assets/nova-logo.svg`. Colors: background #090A0F, surface #161922, text #F5F3F0, muted #B6B8C2, accent #FFC18A, live #F04452. Use accent with dark text; live badge dark red backing and white text. Validate actual contrast against dynamic backdrops, target WCAG AA. Fonts: system sans initially, optional licensed Inter; 44–64px feature title, 16–18px body, 13–14px metadata. TV layout scales typography and controls for distance. 8px spacing rhythm, 12–16px poster radius. Touch targets ≥44px. Timings: 160ms controls, 240ms reveal, 500–650ms route transition. Reduced motion removes camera travel, parallax and preview autoplay; preserve content.

## 7. Component inventory
| Component | Responsibility |
|---|---|
| AppShell / SideRail | Sections, search, settings, profile and playlist, Back |
| SpatialStage | Canvas or CSS 3D fallback, sticky viewport, lifecycle |
| ScrollDriver / CameraRig | Map native scroll to pose, restore position, snap |
| PosterMesh / PosterCard | Artwork texture or DOM image, focus, loading, click |
| FocusController | Shared active/hover/keyboard IDs, remote mapping |
| AmbientBackdrop | Palette crossfade, legibility scrim |
| DetailReveal | DOM metadata, synopsis, CTA, watchlist |
| LiveProgramCard / EPG | Channel info, schedule/progress, live state |
| SeasonPicker / EpisodeList | Series navigation and progress |
| PlayerAdapter / PlayerHUD | HLS/DASH/native playback, captions, DVR |
| FlatCatalog / SearchResults | Accessible alternate discovery |
| EmptyState / ErrorState | Missing artwork, stream failures, retries |

Included starter: `components/SpatialGallery.tsx` and `assets/tokens.css`, plus original SVG placeholder artwork and `assets/catalog.json`. Starter is a CSS perspective prototype (Orbit fallback), not a WebGL production implementation; use it to validate focal composition before migrating poses to R3F. It has no build environment or backend attached.

### Controls · NOVA Open Geometry

Every button, toggle, tab, selector, field and menu item is drawn as open
geometry: a glyph and/or tracked label with no background, capsule, card,
outline or icon disc. The primary action of a view (Play, Resume, Watch) sits
inside an open orbital arc with a star point. Selected, current, saved and live
states are persistent marks (amber geometry plus an underline, a star on the
left axis for vertical navigation, a filled or changed glyph), never hover or
colour alone. Hit areas stay at least 44 px (56 px on ten-foot screens)
whatever is drawn. Over artwork a local scrim sits behind a group of controls
or labels, not a box per button. Rules, code map and how to add a glyph:
[`docs/design/open-geometry/README.md`](docs/design/open-geometry/README.md).
This supersedes the earlier pill, glass-control and starlight-disc buttons.

## 8. Data and state contracts
Discriminated content kinds: movie, series, live. Shared id/title/artwork/synopsis; movie runtime, year; series seasons and episode IDs; live channel ID, current and next program, UTC start/end, availability. Server resolves playable manifest and entitlements only on play; no secret keys in frontend. Persist watchlist and resume through existing user APIs. Separate browse state (route, filters, activeId, scroll), transient scene state (p, hoveredId), and playback state (status, current time, audio/subtitle, errors). Never store per-frame camera updates in global React state. Handle request cancellation and stale metadata when users scroll quickly.

## 9. GitHub implementation references
Use these as targeted building blocks; check upstream license, peer dependencies and platform support before adopting. Do not replace the existing stack unnecessarily.

| Repository | Use | Priority |
|---|---|---|
| [Three.js](https://github.com/mrdoob/three.js) / [examples](https://threejs.org/examples/) | PerspectiveCamera, plane meshes, texture loaders, rendering | Core for WebGL |
| [React Three Fiber](https://github.com/pmndrs/react-three-fiber) | React scene lifecycle, useFrame, pointer events | Core if React |
| [Drei](https://github.com/pmndrs/drei) | Image, useTexture, Html, RoundedBox, optional ScrollControls | Core helpers |
| [React Postprocessing](https://github.com/pmndrs/react-postprocessing) | Optional restrained bloom/vignette, avoid heavy depth-of-field | Enhancement |
| [Lenis](https://github.com/darkroomengineering/lenis) | Optional smooth scroll, synchronize one RAF with scene | Optional |
| [Motion](https://github.com/motiondivision/motion) | DOM overlay, layout and reduced-motion transitions | Recommended |
| [Norigin Spatial Navigation](https://github.com/NoriginMedia/norigin-spatial-navigation) | Keyboard/D-pad focus management; consult React demo | TV priority |
| [Shaka Player](https://github.com/shaka-project/shaka-player) | Adaptive DASH/HLS and DRM integration as supported | Playback candidate |
| [hls.js](https://github.com/video-dev/hls.js) | Alternative HLS-only playback with native HLS fallback | Playback candidate |
| [Poly Haven API](https://github.com/Poly-Haven/Public-API) | Optional environmental assets; prefer downloaded CC0 assets | Optional |

Choose one playback engine according to existing delivery/DRM requirements, not both by default. Keep DOM overlays accessible; use R3F `useFrame` for transforms and Drei texture helpers. Start with plane geometry and basic materials; expensive reflection, bloom and video textures are not required for the concept. For TV verify library version and target device support.

## 10. Asset pipeline
- Included: three generated NOVA concept PNGs, six fictional SVG poster/program placeholders, CSS tokens, sample JSON. Concept PNGs are reference-only, never use as app background or slice into production UI. SVG art is original placeholder geometry, with no real broadcast logos.
- Production: licensed provider poster/backdrop/logo assets; portrait 2:3 (e.g. 500×750 and 1000×1500), backdrop 16:9 (1280×720 / 1920×1080), episode still 16:9; use responsive WebP/AVIF where supported. Use JPEG fallback and CORS-compatible hosting for WebGL. Do not bake metadata into generated assets.
- [TMDB image documentation](https://developer.themoviedb.org/docs/image-basics) and [API FAQ](https://developer.themoviedb.org/docs/faq): configuration-driven URLs; noncommercial usage with attribution, commercial licensing requires contacting TMDB. Verify artwork rights separately. Metadata access is not playback rights.
- [Poly Haven asset license](https://polyhaven.com/license): CC0 environment assets. Live API terms and attribution separate: [terms](https://github.com/Poly-Haven/Public-API/blob/master/ToS.md). Prefer a small studio HDRI or procedural gradient.
- Maintain asset manifest with source, rights, attribution, crop, dimensions and fallback. Never scrape protected catalog artwork or use unauthorized live feeds. Use own licensed test streams and provider EPG. Preview video optional, only with rights.

## 11. Performance and accessibility
Targets (not measured): 60fps desktop, 30fps low tier, first usable browse within 2.5s on representative mid-range device/network. Profile before adding effects. Cap DPR 1.5 desktop / 1 mobile where needed; virtualize scene; preload next two items; dispose of unused textures; use compressed GPU textures if supported. Limit visible textures to ~7 and video decoders to one; stop renders when hidden/playing. Provide static CSS fallback on context loss, mobile or reduced motion. Use semantic navigation/buttons, actual DOM focus order, keyboard shortcuts only when appropriate, live region for committed selection (not each frame), visible focus, captions and audio tracks as supplied. Never encode information only with color. Test on Safari, Chrome, Firefox, touch and actual target TVs. Avoid hover-only controls and nested interactive elements.

## 12. Implementation roadmap / definition of done
1. Audit existing stack, routes, catalog schema, player, entitlement, accessibility and target devices. Save baseline and implement behind a feature flag.
2. Build CSS focal gallery with sample data; validate scroll direction, poster scale, focus and reveal with users. No new backend needed.
3. Add R3F scene, camera mapping, artwork streaming and fallback. Compare frame times against CSS prototype. Keep DOM interface shared.
4. Integrate Movies and Series details, then Live channels/EPG, reuse existing player. Preserve routes and watch progress.
5. Add adaptive palette, restrained transitions, remote navigation and performance budgets. Conduct device testing and accessibility checks.

Acceptance: forward/back scroll moves spatial focus predictably; no flat carousel disguised as 3D; one main poster at rest; details readable without hover; no accidental play; direct links and back restore work; live schedule correct for supplied timestamps; series season selection persists; all controls keyboard/touch accessible; reduced motion and WebGL failure permit complete browsing; playback remains authorized and independent of scene. Validate with automated navigation tests and real device profiling before release.


## 13. Handoff and component acceptance
Implement the shell and Orbit independently of playback. `components/SpatialGallery.tsx` is a starter, not the final WebGL renderer. `components/orbit-pose.ts` supplies a pure pose function for a future R3F renderer; it uses relative depth and lateral offsets, not a full camera projection. `assets/asset-manifest.json` separates reference-only images from reusable fixtures. `assets/nova-logo.svg` and `assets/tokens.css` are editable brand assets. Do not use the generated full-screen concept as a background or extract controls from it. Recreate all controls as semantic DOM.

Design QA: verify 1440×900, 1920×1080, 390×844, keyboard-only and target TV. In every route test idle, scroll forward/back, pointer reveal, keyboard focus, Escape, reduced motion, no artwork, no catalog, offline and entitlement failures. Use no more than one dominant accent at a time. Live red is status-only. No hidden hover-only action. No synthetic live status or fake rating in production.

Handoff limitations: no existing NOVA codebase was supplied; React/TypeScript is a working assumption. No production build, device profiling, visual regression tests, or trademark review has been completed. Library links are implementation candidates; check current versions, licenses and compatibility before integration. Generated visuals are concept references; the SVG fixtures are for layout, not licensed streaming content.

## Repository integration and current status

- Source kit: `docs/design/nova-spatial-kit/`. Its fictional sample catalog and SVG posters remain reference fixtures, never production content. `nova-orbit-logo.svg` is the proposed in-app lockup.
- The app already had React Three Fiber 9, Three.js, Drei, Motion, GSAP, Lenis, Radix, Lucide and hls.js. Orbit uses R3F/Three for poster geometry and native scroll for one position source. No new dependency or alternate player was added.
- `OrbitStage` owns the accessible DOM controls and bounded scroll window. `OrbitScene` is a lazy WebGL renderer. `OrbitCatalog` pages real movies and series through the existing Tauri query layer. The scene renders at most seven poster meshes and caps device pixel ratio at 1.5. Poster textures use a ref-counted cache with disposal.
- Discover, Movies and Series use Orbit. Search, the EPG, My Universe and the player stay DOM-based for directness and stability. The Live focal preview now sits above the existing EPG.
- Browser/device visual and performance checks are required before final signoff. See `docs/implementation/nova-spatial-rewrite-2026-11.md` for measured results and open work.

## Existing creative engineering reference library

Adopted 2026-11-27 under [ADR 0016](docs/adr/0016-creative-stack.md). Upstream code is either
installed as a package or adapted/vendored with its licence notice kept. Preserve all entries
when extending the library.

| Resource | Status in Nova |
| --- | --- |
| [Liquid Glass JS](https://github.com/dashersw/liquid-glass-js) | MIT. Its material is expressed as `.nova-glass-control`. Refraction samples known artwork, never page captures or video. |
| [React Three Fiber](https://github.com/pmndrs/react-three-fiber), [docs](https://r3f.docs.pmnd.rs/) | Installed (R3F 9 + drei, MIT) for the profile arc and Orbit poster journey; lazy, gated, one scene at a time. |
| [Shader Gradient](https://github.com/ruucm/shadergradient) | Installed (`@shadergradient/react`, MIT) as `ShaderBackdrop` on legacy surfaces; unsuitable as a default Orbit backdrop because content artwork owns the Aura. |
| [Libraries.dev / Thinking Orbs](https://libraries.dev/) | Reference for the AI-preparation visual; per-asset terms checked before any reuse; driven only by real job events. |
| [Lenis](https://github.com/darkroomengineering/lenis), [site](https://lenis.dev/) | Installed (MIT) as `useSmoothScroll`, for editorial pages only. |
| [GSAP](https://github.com/greensock/GSAP), [docs](https://gsap.com/docs/v3/) | Installed (Standard "no charge" licence); SplitText and Flip for title reveals and poster → page continuity. |
| [Vanta.js](https://github.com/tengbao/vanta), [site](https://www.vantajs.com/) | Unsuitable for default Orbit/live surfaces; held only as a possible AI-processing visual. |
| [React Bits](https://github.com/DavidHDev/react-bits), [site](https://reactbits.dev/) | MIT + Commons Clause; patterns adapted in `src/components/nova/` with attribution headers. Card walls and Dock patterns are unsuitable for the main spatial journey. |

