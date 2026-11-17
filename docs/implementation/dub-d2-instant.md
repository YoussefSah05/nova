# Dubbing D2: an expressive dub in the player (contract)

Date: 2026-11-17. Status: in progress on `feat/dub-instant-expressive`.

## Owner's request

> use the best dubbing system out there that can start instantly like we did with
> transcription and translation, … different voices for each speaker, remove the original
> sound, keep the soundtrack's effects, keep the emotions of the speakers, as well as lip
> syncing and all other types of syncing … use existing checkpoints.

## Owner's decisions after listening (2026-11-17)

- **The first dub sounded robotic.** The owner said it did "not have the same frequency of
  talking" as the original, and named all four causes on offer:
  - pace and pauses;
  - flat delivery;
  - a buzzy or metallic sound;
  - not sounding like the actor.
- **Blind voice test:** the owner picked "A" in both languages: Fish S2 Pro for French, and
  VoxCPM2 for Arabic (the current voice). The test page is outside the repository; the
  takes are in `runs/emo/ab` on the bench volume.
- **Instant start gives way to voice quality for French.** Fish S2 Pro takes 2.4–4 s per
  second of speech on the M3 Pro, so it cannot keep up with playback. The owner chose
  **"Fish, prepared ahead"**:
  - choosing French on a title starts the dub in the background;
  - the parts already done play dubbed, and the rest plays in the original until the dub
    catches up;
  - the voice stays the same throughout.

- **Then the voices "didn't stick to the speaker".** The owner asked for the best checkpoint
  per language, without another bake-off. The IWSLT 2026 cross-lingual voice cloning results
  put OmniVoice first for speaker similarity in both French and Arabic, and Fish last. Both
  languages moved to **OmniVoice**.
- **French can start instantly again.** OmniVoice dubbed each language of a 12-minute film in
  about 4½ minutes, including translation fitting. The "prepared ahead" choice was made for
  Fish's speed, so it no longer applies.

## What the measurements decided

Source: [`evaluations/dub-emotion-lipsync-2026-11.md`](../evaluations/dub-emotion-lipsync-2026-11.md).

| Ask | Decision | Evidence |
|---|---|---|
| A voice per speaker | Keep D1: pyannote community-1 turns and one voice reference per speaker | D1 |
| No original voices, effects kept | Keep D1: Mel-RoFormer dialogue, restored to its level before subtraction. The dialogue is ducked over every turn that touches a dubbed line | D1 listening fixes |
| Emotions | **Delivery references:** a line of 3 s or more is cloned from its own original audio; a line of 1.5–3 s from the speaker reference followed by the line | French arousal tracking went from 0.64 to 0.86 on the whole film. Arabic shows no gain yet (open) |
| Voice | **OmniVoice** (MLX bf16, 3.4 GB peak) for French and Arabic. It is told the language and each take's length, at a natural pace calibrated per language | IWSLT 2026 speaker similarity (fr 0.75–0.81, ar 0.79, against Fish's 0.60/0.64). Whole film: fr WER 0.18 against 0.24 before; ar CER 0.33 against 0.27 (short lines worse, long lines better) |
| Pace and translation | The actor's own audio for efforts, screams and lone names; invented translator output removed (`script.rs`). Lines too long for their room are shortened by Aya Expanse 8B, kept only if LaBSE similarity to the source holds (`fit_text`) | Opus-MT added subtitle material to short lines. A 3B LLM rewrite lost meaning on 12 of 30 lines; the 8B rewrite with a meaning guard changed 2 French and 5 Arabic lines |
| Lip-sync (the mouths themselves) | **Not in this milestone.** MuseTalk 1.5 renders 2.6 faces/s on this M3 Pro, against the 24 needed for each speaking face | Measured |
| Other kinds of sync | Timing sync, as professional dubs do it: line edges on the actor's speech, length fitted to the slot, the actor's loudness, no drift from the video. The actor's pauses inside lines are next | D1 + this milestone |
| Start | **Instant** in both languages: OmniVoice is fast enough to follow the playhead | 259–279 s of work per language for a 734 s film |

## Steps

1. **Delivery references in the pipeline** (done):
   - `pipeline::Delivery`, with `--speaker-reference-only` to compare against D1;
   - French arousal tracking went from 0.64 to 0.86.
2. **Line decisions, voices and fitting** (done):
   - `script::decide` keeps the actor's audio for efforts, lone names and invented
     translations, and cuts dash-continuations the source doesn't have;
   - French and Arabic go to OmniVoice; `--french-voice` / `--arabic-voice` select Fish,
     Qwen3, VoxCPM2 or Chatterbox to compare;
   - each take's length follows the actor within 0.9–1.25× its natural length and the room;
   - `fit_translations` shortens lines too long for their room;
   - Fish's short lines are voiced from the speaker's dubbed French take
     (`Delivery::Dubbed`), as Fish infers the language.
   - **Next:** the IWSLT Arabic LoRA converted to MLX for Arabic short lines, and DiariZen in
     place of pyannote for speaker turns.
3. **Keep the actor's pauses** (dropped): only 8 of 86 lines on Tears of Steel have a pause
   inside them (gaps of 0.15 s or more), because the line plan already splits at the actor's
   pauses. Voicing those few in phrases is not worth the work; the earlier "40% of lines"
   figure was a loose measure, since corrected.
4. **Windowed pipeline** (`crates/dub`):
   - the dub is made window by window, from the resume point onward;
   - speakers are matched across windows by embedding;
   - the windowed result must match the whole-film run (sync, scores).
5. **Dub session in the app:**
   - a session from the playhead, a sibling of the caption session, rendering windows ahead
     of playback and caching them per title, language and route;
   - it uses the same cold start as captions: prepare on the title page, adopt on Play;
   - peak memory is measured with the app and playback running.
6. **Delivery to the player:**
   - the HLS proxy serves the dub as a seekable audio-only HLS rendition covering the whole
     title, in fixed AAC segments;
   - mpv adds it as an audio track (`audio-add`), and the player selects it;
   - a segment the dub has rendered is served from the cache, and a segment not yet
     rendered is served from the original audio, so playback never waits on the dub.
7. **UI:**
   - the audio picker lists "Français (AI dub)" with the progress of the preparation;
   - errors fall back to the original audio plus translated captions.

## Gates

- **Playback:** never waits on the dub; parts not yet dubbed play in the original.
- **Preparation speed:** measured per film. Tears of Steel, then a film with dense dialogue.
- **Sync:** median dub start within 0.1 s of the aligned transcript; no drift in mpv over
  the whole film (dub against video PTS).
- **Quality:**
  - round-trip error and arousal tracking no worse than step 1;
  - pace per line close to the actor's (the spread of dub/actor syllable rate narrower than
    0.86–1.40);
  - pauses inside lines kept.
- **Memory:** peak memory of the whole app during a background dub is measured and leaves
  the system out of swap.
- **Owner listening check** in the app.
