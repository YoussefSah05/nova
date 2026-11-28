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
