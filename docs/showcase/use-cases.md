# Nova use cases

Five workflows Nova supports today, each traced to the code and to the
[implementation status](../nova-implementation-status.md). Every image is a capture of the real
app; its caption says when it was taken and what data it shows. Captures from October 2026 show
the interface before the NOVA Spatial redesign of November 2026.

- [1. Turn a raw playlist into a library](#1-turn-a-raw-playlist-into-a-library)
- [2. Watch a film in a language you don't speak](#2-watch-a-film-in-a-language-you-dont-speak)
- [3. Find the moment a line was said](#3-find-the-moment-a-line-was-said)
- [4. Find a film you can describe but not name](#4-find-a-film-you-can-describe-but-not-name)
- [5. Prepare captions ahead and watch on the TV](#5-prepare-captions-ahead-and-watch-on-the-tv)

---

## 1. Turn a raw playlist into a library

**Problem.** A provider playlist is tens of thousands of rows such as `FR| Inception (2010) 4K`,
the same channel repeated per quality and language, and no artwork or guide.

**Functionality.** Import from an M3U URL or file, or Xtream credentials; XMLTV guides; title
cleaning and de-duplication into canonical films and shows; optional TMDB enrichment with your
own token; live channels grouped into families with source-scoped variants.

**Workflow.**
1. Add a playlist in the profile's **Playlists & guide** settings.
2. Nova imports live, films and series in parallel and streams progress to the UI
   (`playlist:import:progress`).
3. Browse films and shows by genre and decade, 200 titles per page, or open **Live** and pick a
   channel family.

**Output.**

![The films grid filtered to Animation: 1,673 of 21,856 films, with posters](../assets/screenshots/library-films-grid.webp)

<sub>Films filtered to Animation in the author's real library (21,856 films). Capture of
12 October 2026, top bar with the profile name cropped.</sub>

![A channel family on the programme guide timeline with a now-playing panel](../assets/screenshots/live-guide-epg.webp)

<sub>One channel family (72 provider entries) on the XMLTV timeline, with now/next and the
selected programme. Real provider guide data, 12 October 2026.</sub>

![A film page with TMDB metadata, audio language and the chosen version](../assets/screenshots/title-detail-versions.webp)

<sub>A film page: TMDB artwork, cast and rating, the audio language confirmed from the stream,
and the version Nova plays. The playlist's name in the Versions panel is redacted.</sub>

**Value.** One entry per film or channel, with artwork, audio language and a guide, instead of a
spreadsheet of provider rows.

**Engineering.** Parsers live in `crates/m3u`, `crates/xtream` and `crates/epg`; Xtream
`get.php` is routed through the JSON API. On one real provider, 42,212 entries imported in about
2.1–2.4 s (`cargo run -p nova-xtream --example probe`, measured twice on the author's Mac). Live
identity and variants come from profile migration 0044; a query fix in migration 0046 took a
Live guide page on an 8,658-channel profile from 72,838 ms to 1.9 ms
([status log](../nova-implementation-status.md#live-loading-performance--2026-10-12)).

---

## 2. Watch a film in a language you don't speak

**Problem.** Most provider films have no subtitles, and few in the viewer's language.

**Functionality.** Source captions from Whisper large-v3-turbo with word timing (Silero VAD and
an MMS-300M forced aligner), and translated captions between English, French and Arabic with
Opus-MT, shown alone or under the original line. Arabic renders right to left.

**Workflow.**
1. Install the caption, timing and translation models from **Settings → Models** (pinned,
   checksum-verified downloads).
2. Open a film's playback menu. Nova warms the speech worker and transcribes the opening before
   Play.
3. Choose **Translation** or **Source + translation** and a language.

**Output.**

![A film playing with the English line and its French translation](../assets/screenshots/captions-translated-demo.webp)

<sub>Frame from the recorded demo in the release build, 13 October 2026, on *Tears of Steel*
(CC BY 3.0, Blender Foundation). The numbered card is a chapter title added in the video edit.
Full video: [nova-intelligence-demo.mp4](../assets/demo/nova-intelligence-demo.mp4).</sub>

![Settings, Models: Whisper, caption timing, translation and embedding models installed](../assets/screenshots/settings-models-oct.webp)

<sub>Settings → Models on a Demo profile, 13 October 2026. The page has since become one catalog
grouped by feature, with a shared download queue (D3, 30 November 2026); no capture of that
version yet.</sub>

**Value.** Any film with speech becomes watchable with captions in three languages, without
sending audio or text off the Mac.

**Engineering.** Whisper runs in a resident worker process
([ADR 0011](../adr/0011-resident-asr-worker-process.md)), so a native crash cannot stop playback.
A failing window is retried one step down (worker with timing, worker alone, `whisper-cli`).
Measured in the [caption timing evaluation](../evaluations/caption-timing-2026-10-13.md): mean
word-start error 50 ms against 398 ms for interpolated timing (779 LibriSpeech words), and first
caption on a cold start 2.1 s instead of 32.1 s (one Mac). Translation is split into sentences
first, because Opus-MT dropped sentences from multi-sentence lines. Native end-to-end
qualification of translation on a provider stream is still open (M18 in the status log).

---

## 3. Find the moment a line was said

**Problem.** You remember what someone said, not when.

**Functionality.** Dialogue search over the playing title's stored transcript, combining FTS5
and per-segment E5 embeddings with reciprocal rank fusion. Choosing a result seeks the player.

**Workflow.**
1. With captions on, open the player's Nova panel and choose **Find → Dialogue** (as named in the
   October interface below).
2. Type a phrase or a paraphrase.
3. Choose a match; playback jumps to it.

**Output.**

![Player with the dialogue search panel: query "turn speech into text" and 13 timed matches](../assets/screenshots/player-dialogue-search.webp)

<sub>Native capture of 11 October 2026 on an original engineering brief spoken by the macOS
text-to-speech voice (synthetic speech, not a person), imported from a loopback M3U on a
fictional profile. The query "turn speech into text" returned the captioning
passage at 0:03 first; selecting it moved playback to 0:03.</sub>

**Value.** A paraphrase finds the line, and one click puts you there.

**Engineering.** `apps/desktop/src-tauri/src/commands/search.rs` fuses lexical and semantic ranks
with `nova_search::rrf_fuse` (`k = 60`); without the embedding model the search stays lexical. The
transcript is the same one that drives captions, so search needs no separate indexing pass.

---

## 4. Find a film you can describe but not name

**Problem.** Provider titles are short and inconsistent; you remember the premise, not the name.

**Functionality.** Hybrid catalog search: FTS5 with aliases plus multilingual-E5 embeddings over
titles and metadata, fused with RRF, grouped into films, shows and channels.

**Workflow.** Press ⌘K or open **Search** and type a description.

**Output.**

![Search for "astronauts lost in space" returning 18 films and 6 shows](../assets/screenshots/search-hybrid-catalogue.webp)

<sub>The query "astronauts lost in space" on the author's real library, 12 October 2026: 18 films
and 6 shows, including titles in French and Spanish. Top bar with the profile name cropped.</sub>

**Value.** Search works across languages and on meaning, and still works without the model.

**Engineering.** Vectors are reused across refreshes by model and exact text (migration 0045):
an unchanged ~37k-title refresh went from about 3 minutes of embedding to under a second.
Semantic search falls back to lexical on any model failure (M13/AI12 in the status log).

---

## 5. Prepare captions ahead and watch on the TV

**Problem.** Captions made while watching cost compute during playback, and a film sent to the TV
loses the Mac's caption overlay.

**Functionality.** **Prepare captions** on a film page transcribes, and optionally translates, the
whole title as a background job that pauses while anything plays and resumes after a restart.
AirPlay sends the film to the TV as seekable VOD HLS from the proxy's LAN listener, with the
stored transcript as a WebVTT subtitle track; the Mac shows a remote screen.

**Workflow.**
1. On a film page, choose **Prepare captions** (captions only, or with a translation).
2. Play the film and pick the TV from the AirPlay button.
3. Use the remote screen to seek, pause and choose the TV's caption track.

**Output.**

![A film page with the Prepare captions menu under its actions](../assets/screenshots/film-prepare-captions-fixture.webp)

<sub>Nova's real React interface rendered with fixture responses (a three-film open-movie demo
catalogue, no provider data), 18 November 2026. Artwork: *Big Buck Bunny*, © Blender Foundation,
CC BY 3.0.</sub>

![The TV remote screen with a captions menu offering Original, French and Arabic](../assets/screenshots/tv-remote-sample-state.webp)

<sub>The real `RemotePlaybackScreen` component rendered with sample state, 18 November 2026; no
TV was connected for this capture. Artwork: *Sintel*, © Blender Foundation, CC BY 3.0.</sub>

**Value.** Captions are ready before the film starts, and they follow the film to the TV.

**Engineering and status.** Whole-title jobs are rows on the profile's governed job queue
(`ai_title_job_submit`, `ai:title:progress`); one writer per transcript lets the player pre-empt a
job of the same title. Verified on the author's TV (a Samsung with AirPlay 2): films stream and
seek, and captions in the film's own language show and hide. **Not yet verified:** the manual
whole-title run on a real film, and the translated TV tracks (built, waiting for a TV check).
Details: [casting](../implementation/casting.md),
[AirPlay captions](../implementation/airplay-captions.md),
[whole-title jobs](../implementation/e3-whole-title-jobs.md).

---

## Not a use case yet

- **AI dub.** The dub pipeline is wired to the player's Audio page on the
  `feat/dub-instant-expressive` branch but has not been checked in the running app. The offline
  command-line dub of *Tears of Steel* is documented in
  [dub-d1-offline.md](../implementation/dub-d1-offline.md).
- **Ask Nova** and **About this title** are on the [roadmap](../roadmap.md).
