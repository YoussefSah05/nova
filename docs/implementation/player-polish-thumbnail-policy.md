# Player polish and thumbnail connection policy — implementation contract

## Reconciliation and scope

P1–P4 and thumbnail extraction already exist; extend those modules. Core P4 native
flows passed the maintainer's manual checks. Review found focus loss on transient
controls and caption overlap in small video regions. Thumbnail extraction currently
opens additional upstream connections without knowing the provider's allowance.

| Area | Before this pass | Work |
| --- | --- | --- |
| P4 transitions | Implemented, regression-tested and manually checked | Preserve behavior; review focus and dismissal |
| P4 presentation | Partial | Restore focus when controls disappear; contextual Escape; keep actions away from captions |
| Seek previews | Risky | Cached tiles remain automatic; missing-frame extraction requires explicit opt-in |
| Provider connection allowance | Unknown | Do not infer permission from successful HTTP requests |

## Contract

- Reuse the existing clock, player controls, thumbnail session/cache and JSON profile
  settings. No new scheduler, playback engine, provider account probe or migration.
- Up-next and channel-error Escape consume the key only while focus is inside that
  overlay, dismiss it and return focus to the video surface. Natural control removal
  also returns focus; focused skip controls survive the idle timeout.
- Stack P4 actions above the lower caption area, then inspect actual components at
  1024×600 with the companion, cinema height and multiline dual captions.
- Add profile setting `generateSeekPreviews`, default false for fresh and existing
  settings. Settings explains the additional provider connection and saves explicitly.
  The user selected opt-in generation; cached previews remain available when off.
- Enforce permission in Rust before each missing tile is extracted. Off or unreadable
  settings stop extraction; cache reads do not consult the upstream. Disabling the
  option cancels active extraction after the settings write. No authenticated locator
  is added to the frontend or new error messages.
- Generate the touched settings DTO bindings from Rust instead of extending the
  existing handwritten settings mirror. Preserve the sanitized credential boundary.
- Validate focus/Escape/removal, minimum-size layout, old-JSON defaults, settings
  persistence, cached-only behavior, revocation/cancellation and the opted-in path.
  Run relevant frontend/Rust checks and an independent review. Provider-specific
  connection-limit guarantees and native frame-rate qualification remain separate.

## Implementation and review results

- Reused the existing player, session manager, cache and JSON settings. No database
  migration, new playback command, scheduler or provider-account query was introduced.
- Added focus restoration for explicit dismissal and natural overlay removal. Escape
  on focused up-next/error controls dismisses that overlay without closing playback.
  Focused skip controls survive their timeout; keyboard focus reveals player chrome.
- A shared top action stack replaces the lower absolute positions. The actual action,
  caption and companion components were inspected at 1024×600 with cinema height and
  multiline dual captions at the default appearance: the card ends around y=204 and captions start around y=237.
  See [the synthetic layout capture](../assets/screenshots/player-constrained-layout.png).
- `generateSeekPreviews` is false by default. Cached frames are emitted before the
  extraction policy is checked; each missing frame requires saved permission.
  Turning the option off aborts and awaits the active thumbnail task only when its
  registered profile pool matches the settings owner. General saves retain the TMDB
  credential, which is absent from generated frontend bindings and read responses.
- Focus/Escape and settings-persistence regressions pass. Backend tests verify no
  provider connection for default cached-only previews; three refused requests stop
  opted-in work; actual local-frame generation succeeds; cache reuse succeeds after
  deleting the source; matching-profile cancellation drops its task while another
  profile's save does not cancel it; unreadable settings deny extraction.
- Independent read-only review identified the focus and layout defects above. Follow-up
  review found no blocking issues in the fixes, extraction policy, profile ownership,
  cancellation, or generated-type/credential boundary. The reviewer inspected source,
  tests and the layout screenshot; it did not independently run the test commands.

Native focus/layout and provider-specific performance qualification are not inferred
from these component and local-provider tests. Explicit opt-in authorizes an extra
connection; it does not establish that a provider will permit it. Caption extraction
has its existing separate connection behavior and is outside this change.

## Validation snapshot

- `just test`: 841 Rust tests/doctests passed, 12 existing/opt-in ignores; 365
  frontend tests passed across 89 files. Synthetic provider fixtures ran with
  localhost access. Real frame generation and cached reuse were exercised.
- `just lint`: workspace Clippy with warnings denied and frontend ESLint passed.
- `just typecheck` and frontend production build passed. Generated bindings were
  formatted after the Rust export tests. `git diff --check` passed.
- The temporary preview sources/server were removed. The synthetic media server
  and two live HLS generators remain available for native manual checks.

- The debug `Nova Validation.app` bundle built successfully and was restarted against
  the isolated Player P4 Lab. The maintainer confirmed both native rechecks: Escape
  on focused Play now dismisses up-next while playback continues, and Generate seek
  previews is off in Settings. Prior P4 functional checks remain recorded separately.
  No real provider was contacted. Native performance and provider-specific allowance
  qualification remain outside this completed focus/layout/policy pass.
