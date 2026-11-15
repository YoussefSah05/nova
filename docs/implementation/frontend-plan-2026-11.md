# Frontend plan — player redesign and casting (2026-11)

Status: planned, not started. Completed frontend slices (P1–P5, keyboard navigation) are recorded
in `nova-implementation-status.md`. Each item below follows the per-milestone execution in the
long-term architecture (§64): investigation, a written contract, implementation, validation,
independent review and a status update.

## 1. Player redesign: layout, controls and their behaviour

### Why

The player gained features one slice at a time: chapters and thumbnails, track pickers and sync,
skips and up next, channel switching and the guide sheet. Its control bar is now a single row of
icon buttons whose set changes with the media, and several actions sit in menus or keys that
viewers don't find. The redesign sets one layout that holds today's features and the ones planned
or in progress, so later features get a place instead of another icon.

### Features the layout must hold

| Group | Today | Planned or in progress |
| --- | --- | --- |
| Transport | play/pause, ±10 s, frame step, speed, seek bar with chapters and previews, live bar and jump to live | start over and catch-up on live |
| Episode and channel | skip recap/intro, up next, next episode, channel up/down, guide sheet, live variant picker | previous channel |
| Language | captions off/source/translation/dual, caption style, file subtitles, audio tracks, subtitle and audio sync | **dubbing**: language and voice, voice-over or replacement, "dub joins" progress and failure |
| Picture | quality, cinema mode, full screen, PiP | AI picture enhancement on/off (separate backend track) |
| Companion | now playing, transcript and dialogue search | AI job status (transcribe, translate, dub) |
| Devices | AirPlay | **casting to TVs and phones** (item 2): device picker, "Playing on …", remote controls |
| Help | shortcut sheet | — |

### Investigation

- Capture the public players that can be inspected without an account (YouTube's watch page
  exposed its real controls in the P4 research) and the guidance from platform design docs (Apple
  Human Interface Guidelines for media playback, Material media controls). Compare their control
  grouping, what shows by default and what sits in menus, auto-hide timing and focus order.
- For Netflix, Prime Video and Plex, use their help and press material only; signed-in players
  could not be captured before, and that limit is recorded rather than guessed around.
- Measure Nova's player at 1024×600, 1280×720 and full screen with dual captions, the companion
  and cinema mode, as in the P4 layout check.

### Expected shape (to confirm in the contract)

- A primary row (transport and time) and a small set of always-visible actions, with language,
  picture and device settings grouped into one or two panels instead of separate icon menus.
- A consistent slot for transient actions (skip, up next, dub joining, cast status), extending
  the P4 action stack.
- One motion system for show/hide, panel open and focus, honouring reduced motion.
- Keyboard, pointer and the new arrow-key navigation behaving the same way in every panel.

### Constraints

Keep the native mpv embed rules (the HTML chrome draws over the video layer), the playback clock
split from P1, the shortcut registry, focus restoration and contextual Escape from P4, and the
caption-safe area. No playback engine change.

## 2. Casting: playing Nova's content on a TV or phone (backend and frontend)

### What "mirroring" should mean here

Production apps (YouTube, Netflix, Plex, Prime Video) **send the stream to the receiver**, which
decodes the original video, rather than encoding the screen. Casting keeps source quality and
frame rate, doesn't load the Mac's encoder and keeps working when the Mac is busy. Screen
mirroring (macOS's own AirPlay display mirroring) is the fallback for anything the receiver can't
play, and Nova can only point to it, not start it. The plan therefore builds casting first and
treats mirroring as a documented fallback.

### Receivers and protocols to evaluate

| Receiver | Protocol | Notes to verify |
| --- | --- | --- |
| Apple TV, AirPlay TVs | AirPlay video (exists, `airplay.rs`, AVFoundation hand-off) | Extend: captions, dub audio, channel switching while casting |
| Chromecast, Google TV | Google Cast (mDNS discovery, Default Media Receiver) | No official macOS sender SDK; open-source senders exist. The Cast channel uses protobuf: confirm a pure-Rust implementation, since a second C++ protobuf next to ONNX Runtime is ruled out |
| Samsung, LG and other smart TVs | DLNA/UPnP AV (SSDP discovery, AVTransport) | Codec and container support varies by model |
| Phones and tablets | A LAN web receiver (QR code or link) playing HLS from Nova | No native app needed; check iOS Safari and Android Chrome HLS support |

### Backend work (to confirm in the contract)

- **LAN delivery** through `hls-proxy`: bind beyond localhost only while a cast session is
  active, with per-session unguessable tokens, no open relay and no provider URLs or credentials
  sent to the receiver (M25).
- **One upstream connection:** the receiver pulls through Nova, so IPTV providers with
  connection limits see a single connection, and the Mac stops its own playback while casting.
- **Compatibility:** probe receiver capabilities and remux by default, transcoding (FFmpeg,
  hardware encoder) only when the receiver can't decode the source codec or container.
- **Tracks:** captions as WebVTT, and the dub as the alternate HLS audio rendition the AI engine
  plan already defines, so translation and dubbing work on the TV.
- **Session control:** play, pause, seek, volume, track changes and channel switching from Nova;
  resume progress written as for local playback; recovery when the receiver drops.

### Frontend work

A device picker in the player and on title pages, a "Playing on …" state that keeps Nova's
controls working as a remote, cast state in the lifecycle (sleep, quit, network change), and
clear errors when a device can't play the stream.

### Investigation

Official Google Cast, Apple AirPlay and UPnP AV documentation and sender guidelines (the Cast
design checklist for the cast button and its states). How Plex, YouTube and VLC handle discovery,
capability negotiation, transcoding fallback and remote control. Where public web senders can be
captured, record their behaviour; otherwise use documentation, and say so.

### Quality targets (to measure, not assumed)

Startup to first frame on the receiver, end-to-end latency on live channels, rebuffering on a
typical home network, and source resolution and frame rate preserved when remuxing.

## Order

1. Player redesign research and contract first: it defines where the cast button, cast state,
   dubbing controls and enhancement toggle live.
2. Casting research can start alongside it; casting implementation follows the redesign so its
   controls land in the new layout.
3. Dubbing UI arrives with the AI engine work and uses the slots the redesign reserves.
