# Captions on the TV over AirPlay

Status: part 1 (a film's captions in its own language) checked on the TV; part 2 (translated
captions) built, waiting for its TV check, 2026-11-16.

## Why

While a title plays over AirPlay, the TV fetches Nova's stream itself and the Mac shows the TV
remote screen. Captions and translations are drawn by the Mac's player, so the TV shows none.
The caption session also keeps following the Mac's paused player instead of the TV.

## Verified before building (2026-11-16)

- **The TV shows HLS subtitle tracks.** On the user's AirPlay receiver (Samsung QRQ60, AirPlay
  2), QuickTime played an HLS master with two `EXT-X-MEDIA TYPE=SUBTITLES` WebVTT renditions in
  4 s segments. The TV fetched the subtitle playlists and segments itself. It showed the
  captions and followed the sender's language choice and its "off".
- **Timestamp base.** The VOD HLS encoder (`nova_media::vod_hls` settings) starts a segment at
  title time *t* with MPEG-TS timestamp *t* + 1.4 s, also after a seek restart (ffmpeg's default
  mux delay). So every subtitle segment carries
  `X-TIMESTAMP-MAP=MPEGTS:126000,LOCAL:00:00:00.000`.

## Part 1 contract: a film's captions on the TV

**Reuse:**
- the stored transcript (`segments_overlapping`, `covered_windows`, `is_complete`);
- the player's caption session, which already runs while captions are on;
- the VOD HLS segment plan;
- the cast listener and its receiver gate;
- the AirPlay engine.

**Proxy (`crates/hls-proxy`):**
- **`CaptionSource` trait:** `window(from, to)` returns the cues overlapping the span, and
  whether the span is fully transcribed.
- **Session captions:** a VOD session can carry caption tracks (`set_captions`).
- **Routes**, on the local and cast listeners:
  - `vod-master.m3u8`: one `SUBTITLES` rendition per track (`DEFAULT=NO`, `AUTOSELECT=NO`, so
    the TV fetches it only when it is chosen), then the video playlist;
  - `subs/{track}.m3u8`: the same 4 s segment plan as the video;
  - `subs/{track}/{n}.vtt`: the cues overlapping segment *n*. It waits up to 15 s for the
    segment to be transcribed, then serves what there is.
- **The cast link** for a VOD session with captions points at `vod-master.m3u8`.

**Desktop:**
- **The caption source** reads the profile's stored transcript for the title's content key and
  audio track.
- **`airplay_engage`:**
  - attaches the caption source for a film;
  - takes the chosen audio track, so the TV plays that track and its captions match it.
- **VOD HLS:** encodes the chosen audio track (`-map 0:a:N`).
- **AirPlay engine:** `airplay_set_captions(on)` selects the legible rendition, or none, on the
  `AVPlayerItem`. A choice made before the item is ready is applied once it is.

**Player (frontend):**
- During AirPlay the caption session follows the TV's position.
- The TV remote screen has a captions button (on/off), and the player tells the engine
  whenever it changes.
- Captions already on when AirPlay starts are on for the TV too.

**UX:** turning captions on shows them on the TV. Already-transcribed parts, such as a prepared
film, appear at once. New parts appear once transcribed, at about the same delay as in the
Mac's player.

**Resources:** no new provider connection. The caption session's short audio reads are the same
as during local playback with captions.

**Tests:**
- Playlist and VTT shape (timestamp map, cue clipping, an empty segment) and the wait-then-serve
  rule, pure.
- Proxy routes for master, subtitle playlist and segment on both listeners, and the cast link
  URL.
- The caption source's coverage rule against a profile DB.
- Frontend: the playhead follows the TV, and the captions button calls the engine.

**Non-goals (later parts):**
- part 2, translated captions on the TV;
- part 3, live channels;
- dubbing (E5/E6), which goes through the same stream as an audio rendition.

## Part 1 results (2026-11-16)

**On the TV (Samsung QRQ60, a 2 h 45 min provider film):**
- The TV loaded `vod-master.m3u8`.
- Each press of the remote screen's captions button selected or cleared the rendition on the
  item. The log shows "captions shown/hidden" with the rendition available.
- With captions on, the TV fetched 33 subtitle segments (49–65, about 3:16–4:20). Each was
  served at once with its lines, and no request had to wait.
- The TV asked for subtitles about 17 segments (68 s) ahead of the picture. That is within the
  caption session's 90 s lead.

**Review:** an independent review checked:
- the content key and track match the caption session's writer;
- a transcript created after engage is still found;
- silent coverage is recorded;
- the routes and the receiver gate;
- seeks on the TV are followed.

Fixed:
1. A segment waited 15 s even when nothing was transcribing (model missing, captions failed).
   It now waits only while a caption session is transcribing that title and track. After 3 s
   with none, it is served at once.
2. A new title's item could reuse the last item's address and skip the caption selection. The
   choice is now applied again for every loaded item.
3. The choice was recorded as applied before the item's subtitle group had loaded. It now
   waits for the group.
4. The master declared AAC even for a title without the chosen audio stream. It now carries no
   `CODECS`.
5. The captions button showed for films that went to the TV without VOD HLS, with nothing to
   show. `airplay_engage` now says whether the stream has captions.
6. Turning captions back on from the TV screen lost a translation mode. It now restores the
   last mode.

Accepted:
- A receiver that buffers further ahead than the 90 s lead would get empty segments. The TV
  asked 68 s ahead, and the server logs a segment served before it was transcribed (`ready=false`).
- The audio track index is the player's position in its track list, the same assumption the
  caption session makes.
- In translation modes the TV shows the original language until part 2.

## Part 2: translated captions on the TV (2026-11-16)

**What the user saw:** the TV listed only English, the film's own language. Part 1 sent only
the original captions.

**Built:**
- **Tracks:** the TV's stream lists "Original" and then English, French and Arabic. It leaves
  out the original's own language once the transcript knows it.
- **Translated segments:** a translated subtitle segment reads the same stored lines once its
  span is final. It then translates them with `translate_lines`, cache first. Lines the Mac has
  already translated cost nothing; the rest go through the local models (realtime class).
- **Return value:** `airplay_engage` takes `captionTrack` (`source` or a language code) and
  returns the TV's `captionTracks`.
- **Selection:** `airplay_set_captions` selects a track by its index.
- **Player:** the player maps its caption choice to a TV track. Source captions show the
  original, and translation or dual show the target language.
- **TV remote screen:** a captions menu (Off, Original and each language) sets the player's
  mode and target.

**Stopping (fixed the same day):**
- Stop AirPlay now ends the external playback session, not only the item, so the TV leaves
  Nova's picture.
- Quitting Nova releases the TV directly from the exit event. Before, a queued main-thread call
  never ran once the app was exiting.

**To check on the TV:**
- the language menu switches the TV's captions;
- translated lines arrive in time;
- Stop AirPlay and quitting Nova clear the TV.

## Caption look on the TV (2026-11-16)

**Tested on the Samsung TV** with a QuickTime stream that had five subtitle tracks:
- **Applied:** a WebVTT `STYLE` block's colours, and bold/italic markup.
- **Not applied:** font size and cue position.

**Built:**
- **Style source:** subtitle segments carry a `STYLE ::cue` block made from the profile's
  caption style: the text colour, then either a black box at its opacity or no box
  (transparent, with a text shadow where the TV draws one).
- **Menu:** the TV captions menu adds Text (White, Yellow, Cyan) and Background (Box, No box).
  These save the profile's caption style, which the Mac player shares.
- **Reload:** after the style is saved, `airplay_reload_captions` clears the TV's caption
  selection. The next status tick selects it again, so the TV drops the captions it loaded
  ahead (about a minute) and fetches them with the new look.

**To check on the TV:** No box shows bare text, and the new look appears within a few seconds
of a change.
