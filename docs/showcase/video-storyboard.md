# Nova video storyboard

Plan for a launch video, a vertical cut and two LinkedIn posts. Scenes use existing footage where it
exists and mark everything else **TO RECORD**. Nothing here describes footage that has not been
made.

**Existing footage and stills**

| Asset | What it is |
|---|---|
| [`docs/assets/demo/nova-intelligence-demo.mp4`](../assets/demo/nova-intelligence-demo.mp4) | 2½-minute release-build session on *Tears of Steel* (13 October 2026): captions before Play, EN/FR/AR captions, dialogue search, model install. Predates the caption reading-time and overlap fixes. |
| [`captions-translated-demo.webp`](../assets/screenshots/captions-translated-demo.webp) | Frame from that demo: English line with French translation |
| [`player-dialogue-search.webp`](../assets/screenshots/player-dialogue-search.webp) | Dialogue search with 13 native matches on a synthetic-speech sample |
| [`search-hybrid-catalogue.webp`](../assets/screenshots/search-hybrid-catalogue.webp) | Hybrid search on the author's real library |
| [`library-films-grid.webp`](../assets/screenshots/library-films-grid.webp), [`live-guide-epg.webp`](../assets/screenshots/live-guide-epg.webp), [`title-detail-versions.webp`](../assets/screenshots/title-detail-versions.webp) | Library, guide and title page (October interface) |
| [`tv-remote-sample-state.webp`](../assets/screenshots/tv-remote-sample-state.webp) | TV remote screen rendered with sample state |

All October footage shows the interface before the NOVA Spatial redesign. A launch video should
be re-recorded on the current interface; the October demo can serve as a rough cut.

**Recording rules.** Release build, 1440×900 window on a 2× display, one theme. Use the Demo
profile with the Blender open films for anything involving playback or captions, or the owner's
library with the profile menu, source names and any provider host kept out of frame. Never show
Settings → Playlists, playlist URLs, usernames or tokens.

## Positioning

**Line:** Nova turns a raw IPTV playlist into a cinema you can understand: captions, translation
and search, all made on your Mac.

**Audience:** macOS users with their own M3U or Xtream playlist; engineers and recruiters
interested in local AI inside a real desktop app.

**Three strongest selling points**
1. Captions for any film, timed to the word, ready before Play: first caption 2.1 s on a cold
   start, mean word-start error 50 ms on a reference set
   ([evaluation](../evaluations/caption-timing-2026-10-13.md)).
2. Translation and dialogue search that run entirely on the Mac, with no account and no
   telemetry.
3. Built for playlists of tens of thousands of entries: 42,212 entries imported in about 2 s on
   one provider; a Live guide page on 8,658 channels in 1.9 ms after a query fix.

**Opening hook (first 3 s):** a film plays with no subtitles; a French line fades in under the
English one. On-screen text: "Made on this Mac. Nothing sent anywhere."

## Long-form cut (2–3 min, 16:9)

| # | Shot | On-screen action | Caption | Voice-over | Camera | Duration |
|---|---|---|---|---|---|---|
| 1 | Player, *Tears of Steel* | Line appears in English, then French underneath | "Made on this Mac." | "This film had no subtitles a second ago." | Static, full window | 0:00–0:05 |
| 2 | Brand mark | Orbital NOVA wordmark on dark | "Nova · a local-first IPTV player" | "Nova is a player for your own IPTV playlist." | Static | 0:05–0:09 |
| 3 | Import **TO RECORD** (Demo profile or fixture provider) | Add a playlist; progress streams; library fills | "M3U · Xtream · XMLTV" | "It turns tens of thousands of provider rows into films, shows and channels." | Slow push-in on progress | 0:09–0:22 |
| 4 | Discover / Movies **TO RECORD** (current interface) | Scroll the Orbit, open a film | "One entry per film, with artwork and audio language" | "Duplicates collapse into one title, matched to TMDB with your own key." | Follow scroll | 0:22–0:35 |
| 5 | Live guide **TO RECORD** (current interface; still: `live-guide-epg.webp`) | Open a channel family, scan the timeline | "Channel families · programme guide" | "Seventy-two entries for one network become one family with a guide." | Pan along timeline | 0:35–0:45 |
| 6 | Playback menu, existing demo footage | Open the menu; captions prepare before Play | "Captions prepared before you press Play" | "Opening the menu warms the speech model and transcribes the opening." | Static | 0:45–0:58 |
| 7 | Player, existing demo footage | English captions, word timing | "Whisper + forced alignment · 50 ms mean word-start error*" | "Each word is placed on the audio, so captions start with the speech." | Slow zoom on caption | 0:58–1:12 |
| 8 | Player, existing demo footage | Switch to French, then Arabic right to left | "English · Français · العربية" | "Translation runs locally, sentence by sentence." | Static | 1:12–1:25 |
| 9 | Dialogue search, existing demo footage (still: `player-dialogue-search.webp`) | Type a paraphrase; click a match; player seeks | "Search what was said" | "Remember a line, not a time? Search the dialogue and jump to it." | Crop to panel, then pull back | 1:25–1:40 |
| 10 | Catalog search **TO RECORD** (still: `search-hybrid-catalogue.webp`) | Type "astronauts lost in space" | "Search by meaning" | "Describe a film and find it, in any language in your library." | Static | 1:40–1:52 |
| 11 | Settings → Models catalog **TO RECORD** | Pick models, watch the queue progress | "Pinned, checksum-verified models" | "Every model is optional, pinned and verified. Without them, Nova still plays." | Static | 1:52–2:05 |
| 12 | AirPlay **TO RECORD** (on a real TV; still: `tv-remote-sample-state.webp`) | Send a film to the TV, toggle captions | "On the TV, with captions" | "Send a film to the TV and its captions go with it." | Static, then phone shot of TV | 2:05–2:20 |
| 13 | Architecture card (Mermaid from the README, rendered) | Highlight worker, proxy, runtime | "Rust · Tauri 2 · React 19 · whisper.cpp · ONNX Runtime" | "Under it: a Rust core, an out-of-process speech worker and a closed stream proxy." | Static | 2:20–2:35 |
| 14 | End card | Logo, repository URL | "github.com/YoussefSah05/nova · MIT" | "Nova. Open source, on your Mac." | Static | 2:35–2:40 |

\* Measured on 779 LibriSpeech reference words; French and Arabic timing is not measured. Show this
footnote on screen with scene 7.

Do not show the AI dub, Google Cast or Ask Nova: the dub has not been checked in the running app,
Cast has not run on a real device, and Ask Nova is not built.

## Vertical cut (30–45 s, 9:16)

Crop the player to the picture and caption area; put captions in the top third of the frame.

| # | Content | Text on screen | Duration |
|---|---|---|---|
| 1 | Scene 1: English line, French appears | "Subtitles made on my Mac" | 0–4 s |
| 2 | Scene 8: switch to Arabic, right to left | "English · Français · العربية" | 4–10 s |
| 3 | Scene 6: captions ready before Play | "Ready before you press Play" | 10–17 s |
| 4 | Scene 9: dialogue search and jump | "Search what was said" | 17–27 s |
| 5 | Scene 10: catalog search by meaning **TO RECORD** | "Find films by meaning" | 27–35 s |
| 6 | End card | "Nova · open source · github.com/YoussefSah05/nova" | 35–40 s |

## Thumbnail concept

The *Tears of Steel* frame from `captions-translated-demo.webp` without the chapter card (take a
clean frame from the same demo moment **TO RECORD** or re-export), the English and French lines
enlarged, and the orbital NOVA mark in the corner. Text: "Captions in any language. Offline."

## LinkedIn angles

**1. Local AI inside a media player, without hurting playback.** Whisper can abort its process and
the first Core ML load compiles for over 30 s, so Nova runs it in a resident worker process, starts
on Metal, switches to Core ML between decodes, and falls back step by step when a window fails.
Result: first caption on a cold start 2.1 s instead of 32.1 s. Visual: scene 6 clip plus the
process diagram from [the architecture overview](../architecture/overview.md).

**2. Measuring before claiming.** Caption timing looked fine until a reference set showed Whisper's
DTW timestamps were never computed (flash attention disabled them). Fixing that and adding VAD and
CTC alignment took mean word-start error from 398 ms to 50 ms on 779 words, and the post says
plainly that French and Arabic are not measured. Visual: the before/after numbers from the
[evaluation](../evaluations/caption-timing-2026-10-13.md) over the scene 7 clip.
