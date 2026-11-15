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
