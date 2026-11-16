# Player redesign — research and proposed contract

Status: layout approved 2026-11-15; R1 in progress. Plan context:
[`frontend-plan-2026-11.md`](frontend-plan-2026-11.md) item 1.

## Nova today

The bottom bar shows up to **19 controls** in one row, depending on the media:

1. Transport: play/pause, back 10 s, forward 10 s, volume, time.
2. Conditional: audio track, live variant, guide, quality.
3. Usually present: speed, captions, sync, caption style, transcript, cinema, picture in picture,
   AirPlay, shortcuts, full screen.

The top bar holds the title (with the live guide summary), the companion button and close.
Transient actions (skip, up next) sit in a stack under the title. Each menu is its own popover
(`ChromeMenu`, caption menu, sync menu, caption style, live variants), with its own layout.

Planned features would each add another icon: dubbing, casting, picture enhancement, start
over/catch-up and previous channel (see the plan's feature table).

## References

| Source | How observed | Findings |
| --- | --- | --- |
| YouTube watch page | Captured in a signed-out browser: control accessibility tree with the settings menu open | About 8 visible controls: play, mute and volume, time, autoplay, captions, **one Settings gear**, theater, full screen. Seek bar across the top of the bar. The gear lists rows with their **current value** ("Playback speed: Normal", "Quality: Auto (480p)", "Sleep timer: Off") plus toggles; each row opens a sub-page. |
| Netflix | [Help: subtitles and audio](https://help.netflix.com/en/node/113300), [playback speed](https://help.netflix.com/node/116584), [player control tests](https://about.netflix.com/en/news/player-control-tests) | Audio and subtitles are one control, "Audio & Subtitles". Speed is its own control. Netflix tested making language and audio settings easier to find. The signed-in player was not observed. |
| Apple HIG | [Playing video](https://developer.apple.com/design/human-interface-guidelines/playing-video) | Separate **transport controls** (playback tasks such as subtitles and audio language) from **content tabs** (Info, Episodes, Chapters). A custom player should follow the system player's habits. Keep actions "a step or two" away. Space plays or pauses. Resume without asking. Overlays should be unobtrusive and translucent. |
| Google Cast | [Design checklist: Cast button](https://developers.google.com/cast/docs/design_checklist/cast-button) | The Cast button sits in the **player's top-right**, in a consistent position on every screen with playable content. States: unavailable, available, connecting (animated) and connected (filled). On web media controls, it sits to the left of full screen. |
| Plex, Prime Video | Not observed | Signed-in players weren't available. Nothing is claimed about them. |

## Proposed layout

```
┌──────────────────────────────────────────────────────────────────────────┐
│ ←  Title · S1 E2 "Episode"                         [Cast/AirPlay] [Nova] │  top: identity + devices
│    (live: channel · now playing · time left)                             │
│                                                                          │
│                                              ┌──────────────────────┐    │
│                                              │ Skip intro / Up next │    │  transient action slot
│                                              │ Dub joining… / Cast  │    │  (one stack, bottom-right)
│        captions (lift above the bar while it shows)                      │
│ ━━━━━━━━━━━━━━━━●━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ 12:04 / 44:10     │  seek bar / live bar
│ ▶  ⟲10  10⟳  🔊━━   │            [Episodes|Guide] [Aa Audio & subtitles] │
│                      │                 [⚙ Settings] [▭ Cinema] [⧉] [⛶]  │
└──────────────────────────────────────────────────────────────────────────┘
```

- **Visible at most:** 11 controls: 4 transport, then up to 6 on the right, plus the device
  button and the companion at the top.
- **Top right:** the device button (AirPlay now, casting later), as the Cast checklist says. The
  companion stays next to it.
- **Content button:** "Episodes" for series (the existing episode browser), "Guide" for live
  (the P5 sheet), absent for films. This matches Apple's content tabs.
- **Audio & subtitles panel** (the Netflix model). It holds captions (off, source, translation,
  dual), the translation language, the audio track, subtitle files, a link to the caption style,
  and later **dubbing**: language, voice, voice-over or replacement, with its "joining" progress.
- **Settings panel** (the YouTube model): rows with their current value. Quality or live variant,
  speed, audio and subtitle sync, and later picture enhancement. Keyboard shortcuts move here too.
  Each row opens a sub-page with Back, and Escape steps back one level.
- **Transcript** moves into the companion's existing Find tab instead of having its own button.
- **One panel system** replaces the five popover kinds: one anchor, one width, one row style and
  one keyboard model (arrows, Enter, Escape back, focus restored).

## Behaviour

- **Show and hide:**
  - controls hide after 3 s of idle playback;
  - pointer movement, a key or focus reveals them;
  - an open panel pins them;
  - pausing keeps them shown.
- **Captions** move up while the bar shows, so the controls never cover them.
- **Transient actions** share one bottom-right slot above the bar, in priority order:
  1. errors;
  2. skip;
  3. up next;
  4. dub or cast status.
  They keep P4's focus and Escape rules.
- **Motion:** fades and short slides on the existing motion tokens, with reduced motion
  respected. Panels slide up from their anchor.
- **Live:** the same layout with the live bar. "Start over" and catch-up later appear on the live
  bar and in the Guide, not as new buttons.
- **Unchanged:** keyboard shortcuts (the registry), arrow-key navigation, P1's playback clock
  split, the native mpv embed and the caption-safe area.

## Slices (each with its own contract, tests and review)

1. **R1 — panel system:**
   - Settings and Audio & subtitles panels replace the existing popovers;
   - the bar drops to the new set;
   - transcript moves to the companion.
2. **R2 — layout zones:**
   - top-right device slot and the Episodes/Guide content button;
   - the transient action slot moved bottom-right;
   - captions lift above the bar.
3. **R3 — behaviour and polish:**
   - motion, hide timing and focus order;
   - checks at 1024×600, 1280×720 and full screen, with dual captions, the companion and cinema
     mode;
   - empty slots ready for dubbing and casting.

No IPC, persistence or engine changes are expected in R1–R3.

## Decisions (2026-11-15)

- Direction approved as proposed; R1 (panel system) first.
- Cinema mode and the −10/+10 buttons stay visible on the bar.

## R1 contract — panel system

- **`PlayerPanel`.** A trigger button and a panel anchored above it. It has a root page of rows
  and sub-pages, and each row shows its current value.
  - **Choosing an option** returns to the root page, so the new value shows. The translation
    language is the exception: it stays, so a caption mode can be picked next.
  - **Keys:** Up and Down move focus (sliders and selects keep their own keys). Escape goes back
    one page, then closes.
  - **Closing:** a pointer press outside closes it. Focus moves into the panel on open, returns
    to the row that opened a sub-page on Back, and returns to the trigger on close.
  - **Accessibility:** the panel is a labelled dialog; option lists are radio groups.
- **Settings panel:**
  - Quality (when the file has two or more video tracks) or Stream variant (live).
  - Speed (VOD), Sync (VOD) and Keyboard shortcuts.
- **Audio & subtitles panel:**
  - Subtitles: caption mode, translation target, subtitle files, retry and status notes.
  - Audio (two or more tracks) and Caption style.
- **Shift+C** opens Audio & subtitles on its Subtitles page.
- **Transcript** opens from the companion's Find tab; its bar button goes.
- **Reused bodies:** the caption choices, sync controls, caption style controls and live variant
  options become panel pages. The old trigger wrappers (`CaptionButton`, `CaptionStyleButton`,
  the sync and variant triggers, `ChromeMenu`) are removed.
- **One open state.** A single panel state replaces the seven separate open flags, and it still
  keeps the controls from auto-hiding.
- **Bar after R1:** play, −10, +10, volume, time | Guide (live), Audio & subtitles, Settings,
  Cinema, PiP, AirPlay, Full screen. R2 moves AirPlay to the top right and adds Episodes.
- **Tests:** panel navigation, keys, focus and outside close; each panel's rows, values and
  selections; Shift+C; a full-player test with both panels; the moved caption and sync tests.
- **Non-goals:** layout zones, caption lift and motion (R2/R3), and dubbing or casting content.

### R1 implementation and review results

- Built as contracted. The page bodies are `CaptionChoices`, `SyncControls`, `LiveVariantOptions`
  and `CaptionStyleControls`. Caption style shows the text size as its value.
- The live variant switch and its request guard live in `useLiveVariantSwitch`, for as long as
  the player is open. A result that lands after a newer pick or a channel change is dropped, even
  if the page was closed meanwhile.
- Independent review fixed:
  - closing the page lost the variant guard;
  - a late variant result closed whichever panel was open;
  - focus went to the page body after the shortcut sheet opened from Settings;
  - Shift+C opened the panel under the guide, which hides the bar (it now closes the guide);
  - Settings didn't light up for a changed speed or sync;
  - sync hints named Z and X, which stand down inside the panel (the shortcut sheet lists them);
  - a stale sub-page could reopen when its row came back;
  - focus could drop to the page body when a control disappeared (Up and Down now bring it back);
  - Tab could leave the panel open behind the focus (leaving it now closes it).
- Recorded, not changed: a live stream with two or more video tracks shows both Quality and
  Stream variant, as before.

## R2 contract — layout zones

- **Device slot, top right.** The AirPlay button moves from the bar to the top bar, left of the
  companion button, as the Cast checklist places the cast button. The native picker over it is
  re-measured when the companion opens or closes, since the companion narrows the video. It also
  hides with the top bar, so it no longer floats while the guide covers the bottom bar.
- **Content button.** "Episodes" for series episodes toggles cinema mode, which shows the
  episode browser. "Guide" stays for live TV. Films have neither.
- **Bottom inset.** The video region exposes the visible bar's height as `--player-bottom-inset`
  (0 while the bar is hidden or the guide covers it), measured with a resize observer.
- **Captions lift.** The caption stack sits at the higher of 12% and the inset plus a gap. It
  moves with the layout motion tokens, and not at all under reduced motion.
- **Transient actions, bottom right.** The skip and up-next stack moves from under the title to
  the bottom right, just above the inset, and keeps P4's focus and Escape rules. Notices and the
  channel-switch error stay at the top centre.
- **Bar after R2:** play, −10, +10, volume, time | Episodes or Guide, Audio & subtitles,
  Settings, Cinema, PiP, Full screen. Top: title | AirPlay, Nova, Close.
- **Tests:** AirPlay sits in the top bar; Episodes toggles cinema; the inset follows the bar's
  visibility; the caption stack and action stack read the inset; the picker is re-measured when
  the companion opens.
- **Non-goals:** Cast and DLNA devices, dubbing status in the action slot, and the layout checks
  at 1024×600 and 1280×720 (R3).

### R2 implementation and review results

- Built as contracted. `useBottomInset` measures both the bar and the action stack. The stack's
  height plus a gap becomes `--player-actions-lift`, so captions also rise above a skip or
  up-next card.
- Independent review fixed:
  - the action stack drew over an open Settings or Audio & subtitles panel and took its clicks
    (it now steps aside while a panel is open);
  - the up-next card covered the right end of long captions (captions now clear the stack);
  - the card covered the seek preview near the end of an episode (the stack steps aside while
    the pointer is over the seek bar, but not for keyboard seeks);
  - the AirPlay picker floated over the shortcut sheet and the error screen (it now hides under
    them);
  - the AirPlay slot could shrink at narrow widths;
  - Episodes had no shortcut hint (it now shows T, the cinema key);
  - tests were missing for the inset under the guide and for the picker's hiding.
- Recorded, not changed: Episodes and Cinema both toggle cinema mode for series, as the
  contract's bar list says.

## R3 — behaviour, motion and layout checks

Contract:

- **Motion:**
  - Bar panels rise from their button rather than sliding in from the side; the companion keeps
    its slide. The panel body fades in on open and on every page change.
  - Everything follows the global reduced-motion rule, which shortens every animation and
    transition.
- **Hide timing:** unchanged at 2.5 s of idle playback (`CONTROLS_HIDE_DELAY_MS`); the 3 s in the
  behaviour list above was a rounding.
- **Focus order** (unchanged; the AirPlay slot is native and not a Tab stop):
  1. the caption banner's actions;
  2. the action stack;
  3. any open overlay (guide, shortcut sheet, paused Play button, error Close);
  4. the top bar (companion, close);
  5. the bottom bar.
- **Panel focus** scrolls into view in a long list (many subtitle tracks at 1024×600).
- **Live bar:** the time slot no longer repeats "LIVE". The live bar's badge carries it: a
  "Live" status at the live edge, and a "Go live" button behind it (before, a disabled button).
- **Layout check:** the full player in a browser with mocked native calls, at 1024×600,
  1280×720 and 1920×1080. Cases:
  - an episode with captions and up next, and an episode during its intro;
  - a film;
  - live TV;
  - the Settings and Audio & subtitles panels;
  - the companion;
  - cinema mode with the episode browser.

Results:

- **Normal sizes.** Captions clear the up-next card and the skip button at every size, and the
  card clears the bar. With the companion open at 1024×600, the narrower video wraps captions to
  three lines, and they still clear the card. AirPlay, Nova and Close sit together at the top
  right.
- **Open panel.** It covers the right part of a two-line caption while it is open (YouTube's
  settings menu does the same). The action stack steps aside as intended.
- **Cinema mode at 1024×600** leaves a video about 375 px tall. When paused during the credits
  with captions on, captions lifted above the up-next card reach the centre play button. This
  is recorded, not changed: it needs all four conditions at the smallest size.
- **Not checked:**
  - the native picker's real position;
  - real video under the transparent chrome;
  - ProMotion smoothness;
  - dual captions with real translations (the preview fed source captions only).
  These need the app on a Mac. The preview files were removed after the check.
- **Independent review:** no functional defects. Fixed:
  - the focus-order note missed the caption banner and overlays;
  - focus could land out of view in a long panel list;
  - the live badge was a disabled button (now a status, with a test).
  Recorded: the panel's rise and the body's fade run together on open.
