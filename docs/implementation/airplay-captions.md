# Captions on the TV over AirPlay

Status: part 1 (a film's captions in its own language) in progress, 2026-11-16.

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
