# NOVA cohesion pass — 2026-11

Branch `feat/nova-cohesion`. A running record of the cohesion pass: bugs fixed,
architectural decisions, measured performance and what remains.

## 1. Channel logos from iptv-org

**Problem.** The iptv-org directory (artwork v1, opt-in) only filled channels
with no provider logo. Provider logos win otherwise, and IPTV resellers host
them on short-lived or blocked image hosts. In the owner's library 6,800 of
8,658 channels carry such logos (logo.123sat.net 3,499, puretv.top 1,538, …);
one served a Cloudflare "content restricted" image. Only 309 channels had
ever been matched.

**Change.**
- Every channel is matched, not only the logo-less ones.
- Read precedence, in every logo read path (channel lists, live bundles,
  Continue Watching): a confident directory match (`confidence_bp >= 9000`:
  same tvg-id, or a unique name within the channel's country) → provider logo
  → EPG icon → weaker directory match (worldwide name, 0.75).
- A quiet match runs once per launch and source (on-device index reused,
  downloaded at most weekly; no-op when the feature is off), so an existing
  library picks up the rule without a playlist refresh.

**Verified.** `crates/storage/tests/epg_channel_logos.rs` and
`commands::channel_logos` tests cover the precedence and the all-channel
candidates. Not yet observed in the running app against the owner's library.

**Follow-up (found on the real library).** The Live TV list and guide read
channel identities through `live_channels_by_key`, which still returned the
first variant's raw provider logo with no directory lookup. Searching "nick"
showed a Fix & Foxi picon on Nick Jr. That query now uses the same precedence.
On the real library: 1,813 directory matches (1,706 at 90% or more), 2,016
channels where a confident match replaces a provider logo, and 483 logo-less
channels filled. Covered by `confident_directory_logos_lead_and_weak_ones_only_fill_gaps`
(now also asserting the live list).

## 2. Title art from fanart.tv

**Problem.** Banners rely on TMDB's text-free backdrop and title logo. Where
TMDB has neither, the views fall back to a backdrop with text burned in or a
blurred poster.

**Change.**
- `nova_enrich::fanart`: fanart.tv API v3.2 client and pure selection. Movies
  by TMDB id, shows by TheTVDB id (from TMDB's cached detail facts). Logos:
  metadata language → English → language-neutral, HD sets first, most liked;
  backgrounds (text-free by fanart.tv's rules): neutral first, most liked.
  Field names were confirmed against Jellyfin's open-source fanart plugin,
  since fanart.tv's documentation site refuses automated reads.
- `get_title_art` asks fanart.tv only for what TMDB lacks, once per title.
  Migration 0048 adds `tmdb_title_art.fanart_checked`; art stored before a key
  was saved is completed the next time the title is shown. A network failure
  is not recorded, so it is retried.
- The key is the user's own (fanart.tv asks each app or user to register one),
  write-only like the TMDB token: `set_fanart_credential` /
  `clear_fanart_credential`; the webview sees only "configured" and the last 4
  characters. Settings → Catalog has a fanart.tv card.
- Settings: the TMDB token row and the new key row share `CredentialField`.

**Verified.** Unit tests for selection (`fanart::tests`) and resolution
(`commands::title_art::tests`: fills only what TMDB lacks, asked once,
completed after a key is added, TV by TheTVDB id, failures retried), the
write-only view and merge, and the settings UI. Not exercised against the live
fanart.tv API: no key is configured on this machine.

## 3. Left sidebar navigation

**Change.** The 72px top bar is replaced by `app/SideRail.tsx` (styles in
`app/sideRail.css`), following the brief's order: Discover, Live TV, Movies,
TV Series, Search, My Universe, then Settings, the account menu (profile,
playlists, refresh, add playlist, switch profile) and a pin toggle.
- Collapsed: an 88px obsidian rail (mark + icons). Hover (140ms intent delay)
  or keyboard focus reveals labels and shortcut hints over the screen edge;
  the screens behind never re-lay out. Pinned (remembered in
  `nova.sidebar.pinned`): a 248px column, the stage moves over once.
- Active section: a starlight pill with a lit marker, moved with a spring
  (instant under Reduce motion).
- Screens live in `.nova-stage` beside the rail; `--nova-header` is now the
  56px drag strip that holds the Back pill. The rail's top clears the
  traffic lights in a window and tightens in fullscreen.
- Keyboard: arrow keys walk the rail, Right returns to the screen's first
  card, Left from the first card of a row enters the rail. ⌘1–5 unchanged.
- Search is a section with its own stack (`SearchPage` is its root). The
  palette's "See all results" hands its query to it (`shell.requestSearch`)
  instead of pushing a search page onto whatever section was open.
- Removed: `TopBar.tsx`, its CSS, and each screen's scroll sentinel and
  IntersectionObserver that only tinted the old bar.
- Native View menu labels follow (Live TV, TV Series).

**Verified.** Shell tests (order, current section, Search section, rail arrow
keys, pin persisted across a relaunch); snapshots of the real app (validation
window, synthetic data): collapsed, peek, pinned, a title page with Back,
windowed (traffic-light clearance) and the 700px bottom bar.

**Open.** At 700px the Orbit toolbars overflow. The desktop window's minimum
width is 1024px, so this only matters for a future narrow/mobile layout.

**Follow-up (user request).** The section icons now sit on the window's
vertical middle: the rail is a three-row grid (brand / sections / foot) with
equal flexible rows, plus tighter rows below 760px of height. The old star-lit
N is replaced by the orbital logo: a compact orbital mark (`nova-orbit-mark.svg`:
thin N, gold arc, star) in the collapsed rail and the favicon, and the wordmark
on the boot screen. The unused `LiquidMark` and its vendored shader
(`vendor/liquid-logo`), which only drew the old N, are removed. The macOS app
icon is still the old N.

## 4. Feature interconnection

**Audit.** Favourite and watchlist actions on every surface go through
`useLibraryActions` (optimistic patch of every cached copy, rollback on
failure, membership rails refreshed). Playback close refreshes Continue
Watching, detail progress and show counts. Search results open through the
shared `useActivate`, and Moments play at the quoted second.

**Bug fixed.** Live channels have two keys: Broadcast/Orbit items
(`live-channel-<source>-<key>`) and guide rows (`live-<id>`). The optimistic
patch matched only the toggled key, so a favourite set in Broadcast left the
guide row's heart off (and the reverse), and the guide's Favourites list kept
its old rows until it went stale. `patchItemEverywhere` now takes the toggled
item and matches a live channel by its representative row in every view, and
a live toggle refreshes the guide's Favourites list. Covered by two tests in
`features/browse/queries.test.tsx`.

**Journey probe (real app, validation window, synthetic library).** A script
inside the webview recorded console errors, warnings, uncaught exceptions and
unhandled rejections while it walked Discover → Live TV → Movies → a title
page → Back → TV Series → Search ("dune") → My Universe → Settings → Escape →
Discover. Result: no errors, no exceptions, no rejections. The only output
was three `THREE.Clock` deprecation warnings from `@react-three/fiber`'s own
internals on three.js 0.187: harmless, and outside Nova's code (they go away
with a fiber release that uses `THREE.Timer`).

## 5. Performance (measured)

**Method.** The production frontend build (`vite build`, served by `vite
preview`) in the validation window, on a read-only copy of a real library:
8,658 channels, 28,597 film vectors, 8,658 channel vectors and 7,150 show
vectors. An in-page probe counts the app's own animation-frame requests and
WebGL draw calls (separately from its sampler), times each action from click
to painted frame, and samples frame gaps. The Rust side is the **debug** build
(the validation binary). Absolute times are higher than in a release build,
but before and after use the same build. A release build was not measured:
the machine had about 2.5 GB free, too little for a full-LTO build.

**Baseline: already efficient (no change needed).**

| Measure | Result |
|---|---|
| Idle, every screen | 0 animation frames/s, 0 WebGL draws/s (scenes draw on demand, paused when hidden) |
| Section switch, click → painted | 16–41 ms, no frame over 50 ms in the next second |
| Live guide: filter 8,658 channels ("nick") | 326 ms |
| Open a title page / back | 355 ms / 67 ms |
| DOM size | 1,049 (Discover) · 1,665 (Live) · 2,635 (title page open) |

**Search was slow.** `catalog_vectors` cached nothing: every search, after
every typing pause, re-read and decoded all film vectors (about 44 MB) and
channel vectors, and ran a `COUNT` join first. Show vectors were also reloaded
each time. Mapping the 60 nearest films to entities took 60 separate pool
connections. (An older count-keyed cache had been removed because a count is
not a revision and source ids are per profile.)

**Fix.**
- Migration 0049: `vector_revisions`, bumped by triggers on every insert,
  update and delete of film/channel vectors (`catalog`) and show vectors
  (`series`). Dialogue vectors don't touch it. Rows deleted with their channel
  or film bump it too, so a reused row id never meets a cached vector.
- `AppState::catalog_vectors` / `series_vectors`: cached per profile, source,
  kind and model, valid only for the revision read before loading. One profile
  is kept at a time.
- `CanonicalRepository::entities_for_vods`: one connection for the lookups.
- Removed the dead `count_catalog` / `count_embeddings`.

**After (same debug build, same library).**

| Command | Before (warm) | After (warm) |
|---|---|---|
| `search_movies` "dexter" | 1,614 ms (3,678 cold) | 444 ms |
| `search_movies` "nickelodeon" | 1,591 ms (3,005 cold) | 619 ms |
| `semantic_search_series` "dexter" | 443 ms (833 cold) | 209 ms |
| `semantic_search_channels` "dexter" | 218 ms (916 cold) | 254 ms |
| All four in parallel, as the page runs them | 1,828 ms | 873 ms |

The page's first search after launch still takes about 2.5 s: it loads the
vectors once and starts the embedding model. Later searches take 1.5–1.9 s
on the page, including the 250 ms typing debounce and the debug-build cosine
scan. Tests: `search_vectors_are_reused_only_for_the_same_profile_source_and_revision`
(state) and `revisions_track_every_change_to_cached_vectors` (storage).

**Open.**
- Warm the vectors and the model when Search opens, so the first query is
  as fast as later ones.
- Each result group embeds the query separately; embed it once per search.
- **Relevance:** semantic hits have no minimum similarity, so a name query
  ("dexter") fills Films with unrelated neighbours (Candy 2, The Jester). A
  floor needs measured score distributions for multilingual-e5-small, whose
  cosine scores are compressed. Measure that before choosing a value.
