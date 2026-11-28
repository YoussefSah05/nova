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
