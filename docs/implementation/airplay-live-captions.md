# Captions on the TV for live channels (AirPlay, part 3)

Status: merged 2026-11-16 for live channels the TV already gets through the remux (HEVC); HLS channels pending.

## Why

Parts 1 and 2 ([`airplay-captions.md`](airplay-captions.md)) send a film's captions to the TV
as WebVTT subtitle renditions. Live channels have none: `main` has no live transcription at
all. The June prototype (branch `feat/phase-9-live-transcription`, never merged) opened a
second provider connection, which IPTV accounts often refuse.

## Verified before building (2026-11-16)

- **Live renditions on the TV.** A synthetic live stream played on the Samsung over AirPlay:
  - the stream was ffmpeg fMP4 HLS, 1 s segments, a growing playlist with no end;
  - it carried a WebVTT rendition whose segment *N* held "Caption *N*";
  - the TV showed the captions in step with the picture's counter (user: "it's working").
- **The TV fetches subtitle segment *N* together with video segment *N*,** at the moment the
  segment appears (it plays about 3 s behind the live edge). It never fetches a segment again.
  A caption that isn't transcribed by then is lost. So the TV's picture must be held back by
  at least the transcription delay.
- **fMP4 timestamps.** ffmpeg's fMP4 HLS media time equals stream time (segment 2 starts at
  2.0 s), so `X-TIMESTAMP-MAP=MPEGTS:0,LOCAL:00:00:00.000` maps cue times to media time.

## Contract

**One provider connection.**
- A live channel keeps the route it has on the TV. TV test (2026-11-16): sending every live
  channel through the remux stalled them after 1 to 3 segments (all the user's channels are
  HLS, played on the TV as they are). So captions are offered only for live channels the TV
  already gets through the remux (HEVC repackaged to `hvc1`).
- Turning captions on starts the audio tap: a second ffmpeg that reads the remux's own local
  playlist, never the provider, and writes its audio as 16 kHz mono WAV chunks with a CSV list
  (`-f segment -segment_list`). It hears exactly the audio the TV plays, and a tap that fails
  (a channel without sound) fails alone.
- `-copyts` keeps the chunks on the output's media timeline. Measured: the CSV start of the
  first chunk is early, the end is exact, so a chunk starts at its end minus its length.
- The remux's ffmpeg messages are logged at debug, URLs redacted, to diagnose stalls.

**Stopping AirPlay.** An emptied player kept the TV's route: the TV stayed on Nova's AirPlay
screen. Stop (and closing the title) now releases the player that had the TV and puts a fresh
one in its place; the next title needs a TV picked again.

**Live transcriber (`apps/desktop/src-tauri/src/live_captions.rs`).**
- **Loop:** it follows the chunk list. While captions are on, it decodes each chunk with the
  film path's speech engine (`recognize`, same model and timing stage), offset by the chunk's
  start. It keeps the last few minutes of cues, and records how far it has transcribed.
- **Waste and lag:** chunks are deleted once read. While captions are off they are skipped.
  When it falls behind, it skips to stay within the hold-back, rather than build a lag.
- **No downloads:** it only uses a speech model that is already installed.

**Proxy.**
- **Master:** `live-master.m3u8` names the caption rendition and the live media playlist.
- **Subtitle playlist:** it mirrors the media playlist: same media sequence, same segments,
  one subtitle segment per video segment.
- **Subtitle segment *N*:** it covers video segment *N*'s span. It waits up to 4 s for that
  span to be transcribed, then serves what there is.
- **Segment times** stay on the stream's timeline as the window slides: each segment's
  start is remembered by its number.
- **First listing:** a receiver always gets at least the first 3 segments, never an empty
  playlist.
- **End of stream:** when the remux ends, everything is listed with `#EXT-X-ENDLIST`;
  discontinuities are kept on both the video and subtitle lists.
- **Hold-back:** once captions are turned on, the media playlist (and so the subtitle one)
  lists only segments that ended at least `LIVE_HOLD_SEC` before the newest. The TV pauses once
  while the delay builds, then plays that far behind live with captions in step. The hold
  stays for the rest of the session, so turning captions off doesn't skip ahead.

**Engage and the player.**
- `airplay_engage` for a live channel returns one caption track, "Original".
- `airplay_set_captions` turns the live transcriber and the hold-back on or off.
- The TV remote screen shows the captions menu for live channels too.

**Not in this part:**
- translated live captions (the translation cache is keyed by stored transcript lines; live
  cues aren't stored);
- live captions on the Mac's own player;
- storing live transcripts;
- re-detecting the language: the first chunk with speech sets it for the channel.

**Measured on the device, then tuned:**
- decode time per chunk, which sets the hold-back;
- whether cue times line up with speech on a real channel;
- the TV's pause when captions turn on.

## Results (2026-11-16, Samsung QRQ60)

- First build (every live channel forced through the remux): live channels stalled on the TV
  after 1 to 3 segments, and pause or resume then buffered without recovering. Reverted: live
  channels keep their route.
- After the revert: live channels play and pause or resume on the TV, and Stop or closing a
  title takes the TV off Nova's AirPlay screen (user: "it's working").
- Not measured yet: captions on a live HEVC channel (timing, decode time per chunk, hold
  length).

## Next

- Find why the remux stalls on the provider's HLS channels: the ffmpeg messages are now
  logged (debug, URLs redacted).
- Then switch a live HLS channel to the remux only when captions are turned on (reloading the
  TV's item), so channels without captions keep their working route.
- Re-detect the language now and then rather than once per channel.
