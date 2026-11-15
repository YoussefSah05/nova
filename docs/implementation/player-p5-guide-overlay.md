# In-player guide overlay (player P5) — implementation contract

## Reconciliation and scope

The Live section's grid guide shipped in UI-4 (`features/live/GuideGrid.tsx`,
`features/live/data.ts`, `epg_guide`). The status matrix line "no grid guide view" under
M24 was stale. While watching a live channel, the player only offers Page Up/Down
within the channel's group (P4) and the cinema-mode channel strip. To look at other
channels' programmes, the viewer has to leave the player.

| Area | Before this pass | Work |
| --- | --- | --- |
| Live section grid guide | Implemented (UI-4) | Reuse as is |
| Guide in the player | Missing | Bottom guide sheet over the playing video |
| Channel switching from the player | Group neighbours (P4) and cinema strip | Any channel in the sheet's scope |

## References

Signed-in Plex and YouTube TV players could not be observed. These points come from their
public help material:

- Plex: opening the guide during playback keeps the current channel playing, and choosing
  a channel returns to full-screen playback of that channel
  ([Plex support](https://support.plex.tv/articles/navigating-the-big-screen-apps/)).
- YouTube TV: a mini guide opens at the bottom of the screen during playback, the current
  programme keeps playing behind it, and Back dismisses it
  ([YouTube blog](https://blog.youtube/news-and-events/youtube-tv-live-guide-and-library/),
  [TechHive](https://www.techhive.com/article/3509582/how-to-make-the-most-of-youtube-tv.html)).

The layout and keys below are Nova's own design choices, not either product's implementation.

## Contract

- **Reuse.** `GuideGrid`, `useGuideChannels`, `useGuidePrograms`, `guideWindow`/`useMinute`,
  `resolveLiveChannelMedia`, `ChannelSwitchError` and `usePlayerOverlayFocus`. No new IPC
  command, DTO, migration or setting. Commands used: `list_live_channels`, `epg_guide`,
  `get_live_channel`, `resolve_live_channel`.
- **Sheet.** `PlayerGuide` covers the lower part of the video region, live only. The video
  keeps playing; the bottom control bar hides while the sheet is open. The header has a
  title, scope chips (the playing channel's category when it has one, Favourites, All
  channels) and a close button. Default scope: the playing channel's category, else All.
- **Selection.** The playing channel is preselected, scrolled into view and focused on open
  when it is in the loaded rows; otherwise selection starts at the first row. Arrow keys,
  Home/End, Enter and double click behave as in the Live section.
- **Switch.** Enter or double click resolves the channel (`get_live_channel` →
  `resolve_live_channel`) and hands it to `onPlayMedia`; the sheet then closes. Choosing the
  playing channel just closes the sheet. A resolution that finishes after the sheet closed,
  the media changed or the player unmounted is ignored. A failure keeps current playback,
  leaves the sheet open and shows the scoped channel-switch error. One switch resolves at a
  time.
- **Keys.** **G** toggles the sheet on live TV (registered in `playerShortcuts`). Escape
  closes the sheet before leaving cinema mode, leaving full screen or closing the player.
  While the sheet is open, Page Up/Down do not zap. Closing returns focus to the player
  surface.
- **Coexistence.** The sheet counts as an open menu, so controls do not auto-hide. Opening
  it closes the companion, and opening the companion closes it. It works in cinema mode.
  It is unavailable for VOD and episodes.
- **Lifecycle.** The sheet closes when the playing media changes. Its queries only run
  while it is open.

## Tests

- Sheet: scope chips and their channel requests; playing channel preselected; Enter
  switches through `onPlayMedia`; choosing the playing channel only closes; a failed
  resolution keeps the sheet and reports the error; a late resolution after close is
  ignored; a second Enter while resolving is ignored.
- Keyboard: G toggles on live only; Escape closes the sheet first; Page Up/Down are
  inert while it is open; the shortcut registry entry is handled.
- Full player: the Guide button opens the sheet on live, and switching closes it with
  the new channel playing.

## Non-goals

A previous-channel shortcut, a custom channel order, programme reminders, catch-up/start-over
(Xtream `tv_archive`), browsing beyond the 12-hour window, picture-in-picture video while the
guide is open, and any backend or EPG ingest change.

## Implementation and review results

- Implemented as contracted in `PlayerGuide.tsx`, `PlayerModal.tsx`, `usePlayerKeyboard.ts`,
  `playerShortcuts.ts` and an optional `revealSelected` on `GuideGrid`.
- Independent review found four confirmed issues, all fixed with regressions:
  - the switch guard never re-armed under React strict mode, so development builds dropped
    every switch;
  - returning to the channel the guide was opened on reopened it;
  - with the playing channel outside the loaded rows, focus stayed on the sheet, so arrows
    changed the volume (the first row is now selected and focused);
  - the one-shot row reveal stayed armed and could later jump scroll and focus.
- Two low findings were also fixed: the sheet's ref callback changed identity on every render,
  causing focus churn, and Enter before the playing channel resolved could start a real switch.
  Moving focus into the grid after a scope-chip change was kept on purpose.
- Validation: typecheck, ESLint, Prettier, 378 frontend tests and the production build pass.
  No Rust code changed. Native interaction has not been checked on device yet.
