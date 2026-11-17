# Dubbing D2: an instant, expressive dub in the player (contract)

Date: 2026-11-17. Status: in progress on `feat/dub-instant-expressive`.

## Owner's request

> use the best dubbing system out there that can start instantly like we did with
> transcription and translation, … different voices for each speaker, remove the original
> sound, keep the soundtrack's effects, keep the emotions of the speakers, as well as lip
> syncing and all other types of syncing … use existing checkpoints.

## What the measurements decided

Source: [`evaluations/dub-emotion-lipsync-2026-11.md`](../evaluations/dub-emotion-lipsync-2026-11.md).

| Ask | Decision | Evidence |
|---|---|---|
| A voice per speaker | Keep D1: pyannote community-1 turns, one voice reference per speaker | D1 |
| No original voices, effects kept | Keep D1: Mel-RoFormer dialogue, level-restored before subtraction; the dialogue is ducked over every turn that touches a dubbed line | D1 listening fixes |
| Emotions | **Delivery references:** a line of at least 3 s is cloned from its own original audio; a shorter one from the speaker reference followed by the line | Arousal tracking rises from r 0.64 to 0.87 (fr) and from 0.61 to 0.78 (ar). IndexTTS-2.5's emotion reference reaches 0.91 but at 7× real time |
| Lip-sync (the mouths themselves) | **Not in the instant dub.** MuseTalk 1.5 renders 2.6 faces/s on this M3 Pro, against 24 per speaking face needed. It stays a possible later background render. | Measured |
| Other kinds of sync | Timing sync, as professional dubs do it: line edges on the actor's speech, length fitted to the slot, loudness of the actor, no drift from the video | D1 + this milestone |
| Start instantly | A session from the playhead, like captions. The original audio plays until the first dubbed line is ready, then the dub stays ahead | The pipeline costs 0.6–0.65 s per second of film |

## Steps

1. **Delivery references in the pipeline** (done):
   - `pipeline::Delivery`, with `--speaker-reference-only` to compare against D1;
   - Tears of Steel re-dubbed. French arousal tracking went from 0.64 to 0.86. Arabic stayed
     at 0.62, against the bench's 0.78; why is open, and is checked first in step 2.
2. **Windowed pipeline** (`crates/dub`):
   - `prepare` and `dub` work on a window `[from, to)` of a title instead of the whole film;
   - separation runs on the window plus a context margin;
   - speakers found in a window are matched to the title's speaker bank by embedding, so
     speaker 2 keeps its voice from one window to the next;
   - the speaker's reference grows from the clean lines heard so far;
   - the offline tool runs window by window and must match the whole-film run (sync,
     scores) before the app uses it.
3. **Resident models:**
   - the dub worker keeps the separator, the speaker models and one voice model loaded
     together (D1 loaded one at a time);
   - peak memory is measured next to the running app and playback;
   - the voice route is chosen from that measurement: Qwen3-TTS 1.7B / VoxCPM2 if they fit,
     otherwise the 0.6B / Chatterbox tier from E0.
4. **Dub session in the app (`dub_session.rs`):**
   - a sibling of the caption session; it reads the caption session's aligned lines and
     translates them with the existing translation stage, with context;
   - it renders windows ahead of the playhead and caches them per title, language and
     route, so a re-watch is instant;
   - it uses the same cold start as captions: prepare on the title page, adopt on Play.
5. **Delivery to the player:**
   - the HLS proxy serves the dub as a seekable audio-only HLS rendition covering the whole
     title, in fixed AAC segments;
   - mpv adds it as an audio track (`audio-add`) and the player selects it;
   - a segment the dub has rendered is served from the cache;
   - a segment it has not reached is held until it is ready, or until the playhead is about
     to need it, and then served from the original audio. Playback never waits on the dub.
6. **UI:**
   - the audio picker lists "Français (AI dub)" and the other dub languages;
   - while the dub catches up, the same waiting state as captions;
   - errors fall back to the original audio plus translated captions.

## Gates

- **First dubbed line:** at most 10 s after Play from cold, at most 3 s when prepared.
  Playback itself never waits.
- **Throughput:** the dub keeps ahead of the playhead across a whole film (Tears of Steel,
  then a dense-dialogue film), with no segment served as original audio after the first
  window.
- **Sync:** median dub start within 0.1 s of the aligned transcript; no drift in mpv over
  the whole film (dub against video PTS).
- **Quality:** scores no worse than the offline run of step 1 (round-trip error, speaker
  similarity, arousal tracking).
- **Memory:** peak memory of the whole app during a dub is measured and leaves the system
  out of swap.
- **Owner listening check** in the app.
