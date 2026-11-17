# Dub D1: one title dubbed end to end, offline

Status: done 2026-11-17 (`feat/dub-d1-offline`), listening fixes on `fix/dub-sync-and-original-leak`.
Plan: [`ai-engine-plan-2026-11.md`](ai-engine-plan-2026-11.md) (E5 fast dub, E6 full dub).
Voice picks: E0 in [`../nova-implementation-status.md`](../nova-implementation-status.md).
Research: [`../research/dubbing-sota-2026-11.md`](../research/dubbing-sota-2026-11.md).

## Goal

Dub one film from the command line, with no app involved, to a file you can watch and listen to:

**separate → group speakers → pick voice references → translate → synthesise → fit → mix → mux**

The result is an MKV holding:
- the original video;
- one "AI dub" audio track per target language;
- the original audio track.

D1 proves the pipeline and its pieces. D2 then moves those pieces into the app
(`dub_session`, the HLS alternate rendition and the audio picker).

## Scope

**In scope**

- **`resources/dub-worker/`**: a Python worker in its own uv environment, following the
  ADR-0011 pattern:
  - JSON lines on stdin and stdout, one answer per request, fd 1 pointed at stderr;
  - one model loaded at a time;
  - operations: `separate`, `diarize`, `embed`, `synthesize` and `unload`.
- **`crates/dub`**: a pure-Rust library with the reusable parts:
  - the worker client, with deadlines, kill on drop, and errors typed with thiserror;
  - the line plan (fragments merged into lines; each line's slot and the room it may
    spill into);
  - speaker grouping and reference picking;
  - the fitting ladder;
  - loudness matching and the mix;
  - the per-line report.
- **`crates/media`**: PCM decode and encode, the `atempo` stretch, and the MKV mux.
  These go here so every ffmpeg invocation stays in this crate.
- **`tools/dub-offline`**: the CLI. It reads a stored transcript from a profile database
  (read-only), or a transcript file, translates with the installed Opus-MT models, and runs
  the pipeline.
- **`tools/dub-bench`**: `dub_bench.transcribe` (a whole-title transcript with mlx-whisper,
  for titles the app has not captioned in full) and `dub_bench.dub_score` (round trip and
  speaker similarity, per line, on the mixed track).

**Out of scope (later milestones)**

- **Translation fitted to timing (N-best plus LLM rewrite):** D1 uses 1-best Opus-MT and fits
  at synthesis time. Translation fitting is the next quality lever.
- **Everything in the app:** worker lifecycle under `ModelRuntimeManager`, the manifest
  entries, the HLS alternate rendition, the UI, storage and caching.

## Decisions

### Separation

- **Model:** `vocals_mel_band_roformer.ckpt`, through audio-separator 0.48.
- **Score:** vocals SDR 12.6. This is the maintainers' figure on music (MUSDB), not on film
  dialogue.
- **Background:** computed as the mix minus the dialogue, so the two stems always sum back to
  the original.

### Speakers

- **Default: pyannote `speaker-diarization-community-1`**, exclusive mode, on the dialogue
  stem at 16 kHz on MPS.
  - The model is gated; the owner accepted its terms on 2026-11-17.
  - `env.sh` keeps `HF_TOKEN_PATH` on the user's login, because moving `HF_HOME` to the
    bench disk also moved where the token is looked up.
  - Each line takes the label that overlaps it longest, or the nearest turn.
  - A line heard as speech for less than 30% of its length keeps the original audio.
    This catches Whisper's inventions over music ("Thank you." in the credits).
- **Fallback (`--embedding-speakers`):** one WavLM-base-plus-sv x-vector per line, with
  lines under 1 s widened inside their neighbours, then average-linkage clustering on
  cosine similarity.
- **Reference:** each speaker's clean lines, longest first, up to about 10 s, joined with the
  matching source text (Qwen3 needs it).

### TTS routes (from E0)

| Target | Route | Notes |
|---|---|---|
| fr, en | Qwen3-TTS 1.7B | the balanced tier |
| ar | VoxCPM2 | the balanced tier |
| ar (fallback) | Chatterbox | measured in E0 |

- **Runaway guard:** a token limit at 1.5× the line's room (at least 2.5 s), from each
  codec's frame rate:
  - Qwen3: 12.5 Hz;
  - Chatterbox: 25 Hz;
  - VoxCPM2: 6.25 Hz.
- A take that reaches the limit counts as a failed take and is never used. A line whose
  takes all fail keeps the original audio and is reported as failed.

### Fitting ladder, per line

The ladder works on speech length after leading and trailing silence are trimmed.

1. Use the take if it fits the line's slot (with a +10% tolerance, never past the room).
2. Otherwise use it if it fits the room before the next line starts.
3. Otherwise try up to two more takes with new seeds, and keep the shortest.
4. Otherwise apply an `atempo` stretch of up to 1.15×, as the last resort (Netflix: "avoid
   time-stretching").
5. Anything still too long is recorded as an overflow and kept, never cut mid-word.

### Mix

- **Base:** the background stem at full level.
- **Each line:**
  - placed at its start;
  - gain set by BS.1770 loudness (the `ebur128` crate) to the original line's loudness on the
    dialogue stem, clamped to ±12 dB;
  - 20 ms fades.
- **Dialogue stem outside lines:** kept at full level (efforts, breaths, crowd). It is ducked to
  silence inside each line, with a 0.12 s margin and 60 ms ramps, so the original speech is
  replaced rather than doubled.
- **Limiter:** a final sample-peak limiter at −1.5 dBFS. This is not true-peak; recorded as a
  deviation from the plan's −1 dBTP.

### Known limits (from the review, accepted for D1)

- **One failure ends the track:** a synthesis timeout or a worker exit ends that language's
  track, and takes on disk are not reused on a rerun. D2 adds retries and per-line caching.
- **Whole-file buffers:** decoding holds about three copies of the PCM, and WAV sizes are
  32-bit. That is fine up to about 3 h; D2 streams to disk.
- **Overlapping source segments:** when the next segment starts before this one ends, the
  line has no room past its end, and its dub can still meet the next one. This is rare
  after merging.
- **Stem reuse:** stems are reused only when `stems/model.txt` names the same separation
  model.

### Output

The MKV holds:
- the copied video;
- an AAC 192 kb/s track per dub, titled for example "Français (AI dub)" and tagged with its
  language;
- the original audio, copied;
- `report.json` with per-line and per-stage figures.

## Verification

- **Unit tests** (`crates/dub`):
  - line merging and slots;
  - clustering on synthetic embeddings;
  - reference picking;
  - each rung of the fitting ladder;
  - gain math against known loudness values;
  - the mix duck envelope;
  - the worker client against a scripted fake worker: ready line, answers, a malformed line, a
    deadline, and a worker that dies.
- **Unit tests** (`crates/media`): the PCM round trip and the `atempo` length.
- **End to end:** Tears of Steel (734 s, CC BY), dubbed to French and Arabic.
  - Figures per stage: time, RTF, peak memory.
  - Fit: the share of lines inside their slot or room, stretched lines, overflows.
  - Whisper round-trip WER/CER on the dub track.
  - Speaker count.
  - A listening check by the owner.
- `just lint && just typecheck && just test`, then `graphify update .`.

## Results (2026-11-17, M3 Pro 18 GB)

**Material**
- **Film:** Tears of Steel, 734 s, CC BY.
- **Transcript:**
  - The stored app transcript stops at 304 s (captions are made only for the part
    watched).
  - The run used `dub_bench.transcribe` on the dialogue stem: 106 segments, 53 s.
  - 105 lines after merging fragments.
- **Targets:** French (Qwen3-TTS 1.7B) and Arabic (VoxCPM2), Opus-MT 1-best translations.
- **Output:** `runs/d1-tos/tears_of_steel_720p.dub.mkv` on the bench volume, with video,
  "Français (AI dub)" (default), "العربية (AI dub)" and Original.

**Stages**

| Stage | Time | Notes |
|---|---|---|
| Separation | 186 s (RTF 0.25) | reused on reruns |
| Diarization | 35–46 s on MPS (317 s on CPU) | 154 turns, 5 speakers |
| Fallback embeddings, 12 lines | 13 s | 7 groups for about 3 people; why diarization is the default |
| French, 105 lines | 263 s | |
| Arabic, 105 lines | 287 s | |

**Per track**

| | French | Arabic |
|---|---|---|
| Lines dubbed | 92 of 105 | 91 of 105 |
| Left original (no speech heard) | 11 | 11 |
| Left original (every take stopped by the guard) | 2 | 3 |
| Fit: slot / room / stretched / overflow | 57 / 27 / 5 / 3 | 52 / 30 / 4 / 5 |
| Retakes | 30 | 39 |
| Takes stopped by the runaway guard | 11 | 20 |
| Synthesis RTF (all takes, over their speech) | 1.29 | 1.08 |
| Peak MLX memory | 9.4 GB | 8.1 GB |

**Round trip on the mixed track** (`dub_bench.dub_score`: WER for fr, CER for ar, capped at
1 per line)

| Lines | French | Arabic |
|---|---|---|
| ≥ 1.5 s (fr 28, ar 29 lines) | mean 0.11, median 0, 86% under 0.3 | mean 0.15, median 0.08, 86% under 0.3 |
| < 1.5 s (fr 64, ar 62 lines) | mean 0.37, median 0 | mean 0.44, median 0.34 |
| Speaker similarity to the reference (cross-lingual) | 0.85 (≥ 1.5 s), 0.78 (short) | 0.84, 0.73 |

These figures are from the run after the review fixes. The first run used stopped takes
(it now keeps the original instead) and let slot tolerance run into the next line.

**Lines whose every take was stopped by the guard:**
- **French:** "You have your robotics, and I just want to be awesome in space." and
  "Memory overrated! 90%!"
- **Arabic:** "We have main engine start." and two "Waaaaa!"

**Reading the scores**
- **Short lines:** part of the short-line error is the scorer. On 0.3–0.7 s clips Whisper
  writes its subtitle-credit inventions ("Sous-titrage Société Radio-Canada",
  "اشتركوا في القناة"): 2 lines in French, 6 in Arabic. One-word references also make
  any slip a 100% error.
- **The no-speech rule:**
  - It caught the 5 invented credit lines.
  - It also left 6 real short lines in English, which pyannote did not hear as speech:
    "Amen.", "Come on.", "I'm sorry.", "I know.", "Okay.", "Yeah!".
- **Synthesis RTF** is above the E0 single-take figures because retakes count. Overlong
  first takes are the main cost.
- **Not yet done:** the owner's listening check.

**Next quality levers** (in this order)
1. **Translation fitted to timing:** N-best Opus-MT or an LLM rewrite, scored on
   predicted spoken length. Most overflows and retakes are French and Arabic running
   longer than the English.
2. **Sorting the guarded takes:** 11 French and 20 Arabic takes reached the length limit
   (1.5× the room, at least 2.5 s). Check which were runaways and which were long
   translations, since the latter belong to lever 1.
3. **Keeping short real lines** that diarization misses: a lower share threshold when the
   ASR words carry confidence.

## Listening fixes (2026-11-17)

The owner's listening check said the voices were good. Two problems remained: the original
voices could still be heard under the dub, and the dub was not fully in sync.

**Causes, as measured**

- **Separation left the voice in the background.**
  - audio-separator peak-normalises its stems (`normalization_threshold` 0.9). The dialogue
    it wrote sat in the mix at 1.32× its stored level.
  - "Mix minus dialogue" therefore kept about a third of the voice in the background stem,
    about −10 dB.
  - Whisper understood the background stem alone on 12 of the 12 longest lines.
  - The same scaling made every dub about 2.4 dB quieter than the actor, because loudness
    was matched to the scaled stem.
- **The lines started early.**
  - The mlx-whisper start times were 0.2–0.9 s early against the app's CTC-aligned
    transcript (median 0.43 s early; only 1 of 16 lines within 0.15 s).
  - pyannote's onsets agree with the aligner within about 30 ms.
- **Speech past a line's edges was not ducked:** 31 s of the 140 s of diarized speech.

**Fixes**

- **Worker:** restores the dialogue's level in the mix (least squares) before subtracting
  it. Stems now carry a format marker (`v2`), so the old stems were made again. The gain
  after the fix is 0.993.
- **`speakers::snap_to_speech`:** line edges that fall in silence (or at the tail of
  another turn) move onto diarized speech, by at most 1 s. Edges inside continuing speech
  extend by at most 0.6 s, never into the next line. On this film 77 starts and 92 ends
  moved.
- **`mix::duck_spans`:** the original dialogue is ducked over every speech turn that
  touches a dubbed line, except lines kept in the original on purpose.

**After the fixes** (same film, both languages)

| | Before | After |
|---|---|---|
| Background alone understood by Whisper (12 longest lines) | 12 of 12 | 4 of 12, mostly garbled |
| Dub start against the aligned start, median | 0.43 s early | 0.05 s early |
| Lines within 0.15 s of the aligned start | 1 of 16 | 10–11 of 16 |
| Round-trip error, mean over all lines (fr WER / ar CER) | 0.40 / 0.59 | 0.25 / 0.40 |
| Diarized speech left un-ducked | 31 s | 23 s |

**Notes on the "after" figures**

- **What is left un-ducked:** 23 s of speech that neither transcript has words for (shouts,
  efforts, breaths, robot sounds). Keeping it is intended.
- **Speaker similarity** fell from 0.81 to 0.76 (fr) and from 0.76 to 0.75 (ar). Before the
  fix, the actor's own voice leaked into the scored clips, which flattered the score
  against a reference cut from that voice.
- **Remaining bleed** is on loud or reverberant lines (the nightmare line at 39.5 s). If
  listening still finds it, the next step is a gentle background duck under dubbed lines,
  or a separation model trained on dialogue.
