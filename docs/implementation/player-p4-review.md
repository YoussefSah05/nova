# Player P4 research and hardening — 2026-11-15

## Scope and decisions

P4 covers manual next-episode playback, the up-next offer, manual intro/recap skips
from file chapters, and group-scoped live channel switching. It preserves the
coordinator's existing end-of-episode autoplay. No countdown, detected intro markers,
new IPC contract, schema or AI job was added. GPU processing and AI picture enhancement
belong to a separate backend/rendering investigation.

The frontend review found actionable lifecycle defects, rather than evidence for
changing P4's existing timing policy. The current 10-minute minimum, 20/30/40-second
lead, late credits chapter heuristic, per-item dismissal and eight-second skip offer
remain Nova design choices, not claimed Netflix/Plex/Prime implementation details.

## Production references and evidence

All browser probes used a temporary, signed-out Chrome
profile, with its sandbox enabled. Initial launches inside the execution sandbox
aborted; host-access launches succeeded. Browser version: Chromium 157.0.8103.51.
The raw capture bundles were temporary and are not kept; IDs below identify the
original captures, and this report is a finding ledger rather than a replacement for them.

| Target | Capture ID | Observation and boundary |
| --- | --- | --- |
| Plex, `https://app.plex.tv/` | `ev_c618eb718168754636a0f2b79bb21158816fc27bdd300c5f3aba570884e2c8f1` | After navigation and a 1.5-second settle, the accessibility capture exposed only a notifications region. No player flow established; bounded capture, not proof of feature absence. |
| Netflix, `https://www.netflix.com/` | `ev_89b401de3560f014c84055a8a35d22e9befc3510c46a08b97438e73c63912474` | Signed-out membership landing page. Episode playback, dismissal and focus behavior unknown. |
| Prime Video, `https://www.primevideo.com/` | `ev_48d9a036c73b76a40de8133d68e9c6296dcbc46bcca08a506ad4389417efb1d6` | Signed-out welcome/sign-in page. No episode-player behavior observed. |
| YouTube, `https://www.youtube.com/watch?v=aqz-KE-bpKQ` | `ev_7f38785a2a45ed975b4d6afce2dc681de3c360718076d6cd64312bae363cb7fe` | Public Blender video page exposes named seek sliders and shortcut-labelled controls: Play (k), Mute (m), Theater mode (t), Full screen (f). Confirms discoverable controls, not the internal implementation or playback quality. |
| YouTube settings follow-up | `ev_7b4fce367cda2b639ad7683a6aa55d57f8136bcd6c8d6e798a385209f2eab6a7` | Settled player exposed an autoplay toggle and elapsed/duration button. The declared settings-button click timed out; no settings-menu behavior claimed. |

No authentication, account changes, comments or subscriptions were performed. Personal
page content and raw captures are excluded from the repository.

Official documentation provides additional, separately attributed evidence:

- [Netflix autoplay](https://help.netflix.com/en/node/121518) documents a per-profile
  next-episode preference. Nova keeps its existing coordinator policy in this slice.
- [Plex credits detection](https://support.plex.tv/articles/credits-detection/) describes
  marker-based skipping and post-play behavior. Nova's chapter-name heuristic is less
  authoritative; it offers a manual action and does not automatically skip credits.
- [Plex settings](https://support.plex.tv/articles/htpc-settings/) documents separate
  skip and autoplay controls. Direct fetches were denied (403); only indexed official
  excerpts were available, so this is documentation-level evidence.
- [YouTube keyboard shortcuts](https://support.google.com/youtube/answer/7631406)
  documents Shift+N and contextual keyboard behavior. Keep Nova's existing shortcut
  hints and guards; suppress held transition keys to avoid skipping multiple items.
- [React effect guidance](https://react.dev/reference/react/useEffect#fetching-data-with-effects)
  explains stale-response cleanup, and [state reset guidance](https://react.dev/learn/you-might-not-need-an-effect)
  supports resetting item-local state with component keys. Apply both to P4.

## Confirmed fixes

- Channel resolution is invalidated on profile, source, item, variant, group or kind
  changes and unmount. Old completions cannot play media, show errors or release a
  newer request's busy guard. Repeated requests while resolving are ignored.
- Channel failures retain the current playback and show a dismissible, scoped message
  with retry/guide instructions. Provider error strings are not surfaced.
- Next-episode results are keyed to their request context, so a prior result is not
  exposed on a new item's render. Button and shortcut share one transition gate;
  advancing cancels the pending keyboard/wheel seek. Held transition keys are ignored.
- New loads clear old playback-clock and chapter metadata. Item-keyed skip/up-next
  components reset transient state. Unknown/non-finite durations do not show up-next.
- Up-next uses the type scale, outlined icons and medium weight, fits narrow surfaces,
  and returns focus to the player surface on dismissal. Existing reduced-motion CSS
  continues to apply.

## Validation and limits

- Rust workspace tests: **833 passed, 12 ignored** with localhost access. Initial
  sandbox run failed when synthetic artwork HTTP servers could not bind.
- Frontend suite: **358 passed** after correcting a duplicated test block introduced
  during this pass. Typecheck, ESLint and production build passed; Vite retains its
  existing large-chunk warning. Rust test exports were reformatted back to the
  repository's generated-type format; there are no DTO changes.
- The actual skip component was exercised in a temporary local preview at 1280×720:
  `ev_495c65340977ca8da6b5a0dd6f6c8ddd98ee0fac633c60675b008870b928bd14`.
  Intro selection and skipping completed. That preview's first frame did not show
  up-next because its synthetic position was before the threshold.
- A corrected 1024×600 preview with reduced motion showed the up-next card above
  synthetic captions, and Play now completed:
  `ev_9adbbbcc2d740bb3cdf97c657eeacd9fc64a5b6b78e56df30ef246280b486f3c`.
  Screenshots were inspected. Temporary preview source files were removed.
- `just dev-validation /tmp/nova-p4-native-fixture` compiled and launched against
  synthetic profiles under a separate app identity. The UI automation tool
  could not resolve either its app identifier or running executable. Thus native
  mouse/keyboard, actual video/caption/companion placement, real live switching and
  first-frame/ProMotion performance remain **unverified**. Browser component checks
  and unit tests do not establish those properties.

Remaining acceptance: inspect the new build in the native window with playable
chaptered episode fixtures and two live channels; verify skip after a pending seek,
manual next plus end handling, per-item resets, failure/retry, captions and companion
layout, focus and keyboard navigation. Provider connection limits and thumbnail
reliability remain the earlier P2b gate. This pass is not full native qualification
or an independent review.

## Native bundle follow-up — 2026-11-15

A second attempt built a proper app bundle with
`pnpm -C apps/desktop exec tauri build --debug --bundles app --config src-tauri/tauri.validation.conf.json`.
The build passed and produced `target/debug/bundle/macos/Nova Validation.app`.
Launching its executable with `NOVA_VALIDATION_DIR=/tmp/nova-p4-native-fixture`
kept the process running with no launch diagnostic. The UI automation tool's
attempt to select that exact app bundle timed out and reset its session after
about two minutes. This removes the bare-executable explanation for the earlier
failure, but does not establish that the app rendered or that playback worked.
Native P4 acceptance is still open; further validation needs a working bridge or
manual interaction with this isolated bundle. No real profile was used.

## Playable native fixtures — 2026-11-15

The initial recovery fixture only contained empty/current or intentionally historical
profiles; it was not a playable player fixture. The current synthetic profile is now
named **Player P4 Lab**, with source **P4 Local Test Library**:

- Three 11-minute episodes of **P4 Test Series**: Recap at 0–8 seconds, Intro at
  8–25 seconds, Main programme to 10:30, End Credits to 11:00. Episode 2 has a
  10:25 resume point; episode 3 is final, so it has no next episode.
- One film, **P4 Subtitle and Picture Test**, using a local chaptered H.264/AAC
  file with embedded English subtitles. The generated video uses a distinct solid
  color per episode and a quiet tone; it contains no real programme or speech.
- **Nova Lab 1** and **Nova Lab 2**: ongoing local HLS signals, streamed in real
  time. **Nova Lab 3** intentionally returns 404 for failure/retry checks.

All fixture assets and service scripts are under `/tmp/nova-p4-playable`; they are
outside the repository and temporary. A localhost-only server supports byte ranges
for seeking. Keep it and the two HLS generator processes running during testing.
No real profiles or provider credentials are involved. The isolated app was restarted
with this populated data root.

Checks: ffprobe confirmed 660-second duration, chapter starts at 0/8/25/630 seconds,
H.264 video, AAC audio and embedded subtitles. The MP4 muxer's chapter track produced
incorrect chapter timing, so the episode/movie fixtures use verified Matroska files;
HLS maps only the MP4 audio/video tracks. HTTP range reads returned 206 with the
requested byte count. Both HLS endpoints decoded as H.264/AAC without an ENDLIST;
the unavailable channel returned the expected 404. A temporary storage probe ran
Nova's real `init_profile_db` and browse repositories, verifying two canonical titles,
three episodes, three separate channels in the same `nova lab` family, and episode
2's canonical 625-second resume state. The temporary probe source was removed.
These checks establish usable fixtures, not completion of native UI acceptance.

### Visible-footage correction

Manual feedback found the first synthetic clips looked empty/black: their video was
a uniform dark color, which was inadequate for visual validation. The active fixtures
now use moving footage from the [official Blender Sintel trailer](https://download.blender.org/durian/trailer/sintel_trailer-480p.mp4),
looped to retain the 11-minute test duration and the existing chapter/subtitle scaffold.
The replacement starts ten seconds into the trailer and reduces audio gain. New
`visible-v2` URLs prevent reusing the solid-color thumbnail cache. Live channels also
use the trailer; channel 2 is horizontally mirrored to make switching visible.
Decoded replacement frames were visually inspected, duration/chapter boundaries
were rechecked, and episode 2's 10:25 resume point was restored. This corrects a
fixture defect; it is not evidence that Nova's native render surface is functioning.

### Manual native playback confirmation

After the visible-footage replacement and isolated app restart, the maintainer
confirmed that video is working in the native window. This is manual confirmation
of visible native playback, not an automated UI observation or performance result.
Skip recap/intro, manual next/up-next, final-episode behavior, live channel switching,
resolution failure/retry, focus and caption/companion placement still require their
own native acceptance checks.

## P4 native interaction pass and stale-card fix

The maintainer manually confirmed these behaviors in Player P4 Lab:

- Episode 1's Skip recap and Skip intro actions work.
- Episode 2 resumes near credits; the up-next offer and Play now work.
- Page Up switches Nova Lab 1 to Lab 2. Trying unavailable Lab 3 shows an error
  while Lab 2 keeps playing, and Page Down returns to Lab 1.

The final-episode check **failed**: Episode 3 played but an up-next card remained.
A new full-player integration test reproduced unsupported React reconciliation:
`SkipChapterButton` and `UpNextCard` were siblings with identical `mediaKey` keys.
State updates could duplicate controls and leave stale nodes after an item switch.
The per-item reset keys introduced during hardening now have distinct `skip:` and
`up-next:` prefixes.

`PlayerModal.p4.test.tsx` renders the real player with simulated native IPC; it does
not mock the P4 controls, clock, keyboard, pending-seek or episode/channel hooks.
Three scenarios cover recap/intro seeking overriding a pending seek, one advance
across button and keyboard followed by no up-next on a final episode, and channel
failure preserving playback with a subsequent retry. Before the key fix, the tests
found duplicate skip controls and React duplicate-key warnings; after the fix all
three pass without those warnings. The complete frontend suite now has **361
passing tests**; typecheck and frontend lint pass. No Rust implementation changed.
The knowledge graph was refreshed. The validation app bundle rebuilt successfully and
was restarted with Episode 2 reset to 10:25 for the final-episode recheck.

The native UI bridge now inventories Nova Validation but still times out selecting
its accessibility tree. Native interaction results above come from maintainer
feedback. After the bundle restart, the maintainer repeated Episode 2 → Play now → Episode 3
and confirmed that the old up-next card was gone. The core functional native P4
checks listed above therefore pass. Detailed focus/caption/companion layout checks,
independent review, native timing measurements and real-provider qualification
remain open; none is inferred from these manual functional results.
