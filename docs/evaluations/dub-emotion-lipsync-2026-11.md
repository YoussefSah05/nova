# Dubbing: emotion transfer, lip-sync cost and the streaming budget (2026-11-17)

These are measurements, on the M3 Pro (18 GB), that decide how the dub carries the actors'
emotion, whether lip-sync can run as the film plays, and whether a dub can start right away.
The owner asked for:
- one voice per speaker;
- the original voices removed, with music and effects kept;
- the speakers' emotions kept;
- lip-sync and the other kinds of sync;
- a dub that starts at once, like captions and translation;
- existing checkpoints only, no training.

## 1. Emotion transfer

**Setup**
- **Lines:** 25 Tears of Steel lines (from the D1 run): every line at least 1.5 s long and
  dubbed in both languages.
- **Translations and models:** the run's own translations. French uses Qwen3-TTS 1.7B and
  Arabic uses VoxCPM2, the D1 routes. All runs use the same seed.
- **Script:** `tools/dub-bench/dub_bench/emotion.py`.
- **Emotion metric:**
  - audEERING's wav2vec2 MSP-Podcast regressor gives arousal, dominance and valence for the
    original line and for each dub.
  - The score is how well the dub follows the original across lines (Pearson r).
  - SceneTTS-Bench (arXiv 2609.26255) uses the same kind of dimensional regressor.
  - emotion2vec embedding cosine was not used, because it does not track human judgments
    (arXiv 2604.26347).
- **Error:** round-trip error, WER for French and CER for Arabic.
- **Similarity:** WavLM-SV cosine to the speaker's reference clip.

| Route | Voice reference | Arousal r | Dominance r | Error (mean) | Speaker sim | Speed (× real time) |
|---|---|---|---|---|---|---|
| fr Qwen3-TTS 1.7B | speaker clip (D1) | 0.64 | 0.61 | 0.095 | 0.82 | 0.98 |
| | line's own audio | **0.89** | **0.87** | 0.197 | 0.78 | 0.83 |
| | speaker clip + line audio | 0.79 | 0.75 | 0.095 | **0.83** | 1.08 |
| | **rule: line ≥ 3 s → own audio, else combined** | **0.87** | 0.81 | 0.098 | **0.83** | ≈1.0 |
| ar VoxCPM2 | speaker clip (D1) | 0.61 | 0.58 | **0.043** | **0.80** | 0.92 |
| | line's own audio | **0.89** | **0.86** | 0.112 | 0.72 | 0.79 |
| | speaker clip + line audio | 0.73 | 0.69 | 0.113 | 0.79 | 0.96 |
| | **rule: line ≥ 3 s → own audio, else combined** | 0.78 | 0.76 | 0.118 | 0.79 | ≈0.9 |
| ar IndexTTS-2.5 | speaker clip | 0.57 | 0.55 | 0.136 | 0.78 | 3.2 |
| | speaker clip + line as emotion reference | **0.91** | **0.87** | 0.062 | 0.78 | **7.0** |

### Findings
- **The per-speaker reference loses the delivery.** Arousal follows the actor at only
  r ≈ 0.6.
- **Cloning from the line's own audio carries it.** Arousal reaches r ≈ 0.89, as good as
  IndexTTS-2.5's dedicated emotion reference, at an eighth of the cost.
- **Short line clips lose the voice.** Under 3 s, speaker similarity drops by 0.15–0.5 on some
  lines. Adding the speaker clip in front keeps the voice.
- **IndexTTS-2.5 is too slow to dub as the film plays.** It runs at 7× real time with an
  emotion reference, and has no French. It is also the D0 rejection.
- **The length rule has a price for Arabic.** The mean CER rises from 0.04 to 0.12, while the
  median line stays perfect. VoxCPM2 is weaker at continuing from a reference recorded in
  another language.
- **Valence (positive vs negative) is not carried by any route.** Its r ranges from −0.3 to
  0.5 and is not reliable at 25 lines. Arousal and dominance (intensity, assertiveness) are
  carried.
- **Caveat:** 25 lines from one film. The figures rank the options; they are not
  production-grade estimates.

**Pick:** the length rule for both languages. The worst Arabic lines are re-checked by
listening.

### In the pipeline (whole film, both languages)

`crates/dub` applies the rule as follows:
- **Under 1.5 s:** the line keeps the speaker reference. Short lines are outside the bench's
  range, and a first whole-film run showed their round-trip error rising.
- **1.5 s to 3 s:** the speaker reference, then the line. A line the reference already holds
  is moved to the end rather than heard twice. When it was heard twice, the model repeated
  it ("Et action !" came out as "Reaction! Reaction!").
- **3 s and longer:** the line's own audio.

Tears of Steel re-dubbed: 25 lines used a delivery reference (21 combined, 4 own). The speaker
reference column is the D1 listening-fix run.

| | fr: speaker reference | fr: delivery | ar: speaker reference | ar: delivery |
|---|---|---|---|---|
| Arousal r, lines ≥ 1.5 s | 0.64 (bench) | **0.86** | 0.61 (bench) | 0.62 |
| Round-trip error, lines ≥ 1.5 s | 0.09 | 0.14 | 0.15 | 0.18 |
| Speaker similarity, lines ≥ 1.5 s | 0.83 | 0.82 | 0.83 | 0.79 |
| Round-trip error, shorter lines (unchanged rule) | 0.31 | 0.31 | 0.49 | 0.45 |

**Results**
- **French:** the bench result holds on the whole film.
- **Arabic:** no gain in the pipeline, against 0.78 on the bench's single takes.
  - The suspected cause is the pipeline's retakes and tempo fitting (7 stretched lines),
    which may favour flatter takes. This is not verified.
  - It is the first thing to check in D2. Until then, Arabic pays the small accuracy cost
    without a measured benefit.

## 2. Lip-sync (changing the actors' mouths)

**Candidates (published numbers, not reproduced here)**

| Model | Published speed | Notes |
|---|---|---|
| MuseTalk 1.5 | 30 fps at 256² on a V100 (paper). An MLX port claims ~34 faces/s "on an M-series GPU", chip unnamed, and publishes weights without code. | Single-step latent inpainting. The fastest open model. |
| LatentSync 1.6 | 23.5 min for 1 min of video with 20 steps (a developer's Apple Silicon report) | Best LSE-C on HDTF, but diffusion makes it far from real time |
| Wav2Lip | Light | Blurry mouths at film resolution |

**Measured: MuseTalk 1.5 on this machine**
- Upstream weights, PyTorch MPS.
- Each face costs a VAE encode of two crops, one UNet pass and a VAE decode.
- The script is `tools/dub-bench/dub_bench/lipsync_speed.py`.

| Precision | Batch 1 | Batch 4 | Batch 8 | GPU memory |
|---|---|---|---|---|
| fp16 | 2.6 faces/s | 2.7 | 2.7 | 2.4–6.3 GB |
| fp32 | 2.5 | 2.6 | 2.6 | 6.3–10.8 GB |

**Verdict: lip-sync cannot run as the film plays on this machine.**
- **Too slow:**
  - A 24 fps film needs 24 faces/s for each speaking face on screen.
  - Even counting only the frames where someone speaks (140 s of this 734 s film), it needs
    about 4.6/s, with no headroom for dense scenes. MuseTalk gives 2.6/s, before face detection, tracking, deciding which
    face is speaking, and pasting the mouth back.
- **Too big:** it would also share the GPU and 6–7 GB of memory with the voice model, which
  already peaks at 8–9 GB.
- **Possible later, as a background render:** about 22 min of GPU per 12-minute film for the
  mouths alone (140 s × 24 frames at 2.6 faces/s), plus detection and re-encoding,
  feeding a re-encoded video stream. That is a separate, later milestone, if the owner wants
  it.
- **For the instant dub, sync means timing,** the way professional dubs do it, which match
  the mouth's timing rather than its shapes (§5 of the dubbing plan): lines start and end
  with the actor's speech, pauses inside lines are kept, length is fitted to the slot, and
  loudness matches the actor.

## 3. Streaming budget (instant start)

Each stage's cost per second of film, from the full Tears of Steel run (734 s), one stage at
a time on the GPU:

| Stage | Cost per second of film | Peak memory |
|---|---|---|
| Separation (Mel-RoFormer) | 0.25 s | not measured |
| Speaker turns (pyannote community-1) | 0.06 s | not measured |
| Voice, fr (Qwen3-TTS 1.7B; speech is 22% of the film) | 0.29 s | 9.1 GB |
| Voice, ar (VoxCPM2; speech is 31% of the film) | 0.36 s | 7.9 GB |
| **Total, one language** | **0.6–0.65 s** | |

**A dub can keep ahead of playback with about 35% spare.**
- **Instant start** comes from playing the original audio until the first dubbed line is
  ready, as captions do. The pipeline then stays ahead of the playhead.
- **Memory is the constraint.** The separator, the speaker model and the voice model cannot
  load and unload per chunk, so they have to stay loaded together next to the app. The
  in-app milestone measures that before choosing between the 1.7B and 0.6B voice routes.

## 4. After the owner's listening: "robotic" (2026-11-17)

**Feedback**
- The owner heard the dub as robotic, "not the same frequency of talking" as the actors.
- Asked what they meant, they picked all four causes on offer: pace and pauses, flat
  delivery, a buzzy sound, and a voice unlike the actor.

**Measured on the whole film (French)**
- **Pitch** matches the actors within 4%.
- **Pace** is uneven from line to line. The dub's syllable rate is 0.86–1.40× the actor's
  (interquartile range), and 28% of lines run more than 1.4× faster.
- **Pauses:** a first, loose measure said the actor pauses inside 40% of lines and the dub
  kept 16%. **Corrected later the same day:** measured on the separated dialogue (energy within
  30 dB of the line peak, gaps of 0.15 s or more), only 8 of 86 lines have a pause inside them.
  The line plan already splits lines at the actor's pauses, so those silences are kept between
  lines.
- **Invented text:** Opus-MT adds subtitle-corpus material to short lines:
  - "Tom." → "C'est toi qui as fait ça.";
  - "No!" → "Non, c'est pas vrai !";
  - "Alex." → "Alex. - Oui.".
  The voice then rushes to fit it into half a second.
- **Screams and efforts** ("Waaaaa!") sound synthetic when a voice model reads them.

**Tried and rejected**
- **Rewriting lines to fit the slot with Qwen2.5-3B:** LaBSE meaning similarity fell from
  0.88 to 0.76, and 12 of 30 lines changed meaning.
- **Picking the best fit among 8 Marian outputs:** lines at the actor's pace rose only from
  49% to 62%, and the pick flipped tu/vous within a scene.
- **Cleaning the voice samples** (ClearerVoice MossFormer2) helped only the two noisiest of
  seven samples.

**Line decisions** (`crates/dub/src/script.rs`)
- Efforts, screams and interjections keep the actor's own audio.
- A lone word the translation leaves unchanged (a name) keeps the actor.
- A one-word line translated into more than three words keeps the actor.
- A dash continuation the source doesn't have is cut.
- On Tears of Steel this keeps 8 French lines (3 efforts, 3 invented, 2 names) and 3 Arabic
  lines (efforts).

**Voices: blind listening test**
- **Setup:** six lines from calm to shouted, each with the actor and then three voices per
  language under fixed letters.
- **The owner picked A in both languages:**
  - French: Fish S2 Pro (over Qwen3-TTS 1.7B and VoxCPM2);
  - Arabic: VoxCPM2 (over IndexTTS-2.5 and Fish).
- **Fish S2 Pro builds measured** on 12 lines:

| Build | Seconds per second of speech | First audio (median) | Peak memory | WER mean | Arousal r |
|---|---|---|---|---|---|
| bf16 | 4.0 | 6.8 s | 15.1 GB | 0.15 | 0.72 |
| 8-bit (mlx-community) | 2.4–3.5 | 4.3–7.0 s | 10.4–10.9 GB | 0.20 | 0.79 |
| Qwen3-TTS 1.7B (for reference) | ≈1.0 | | 9.1 GB | 0.21 | 0.83 |

- **Choice:** the 8-bit build; it is the only one that fits next to the app.
- **Speed:** it can't keep up with playback, so the owner chose a French dub prepared ahead.
- **Not usable here:** Fish Drama 3 needs a 64 GB Mac.

**Fish speaks short French lines with an English accent**
- **Symptom:** in the first whole-film Fish run, lines under 1 s rose from 0.28 to 0.46
  round-trip WER against Qwen3. Whisper heard English:
  - "Deux minutes" → "Do me nude";
  - "Tu l'aimes" → "To them";
  - "A bord !" → "Abort!".
- **Cause:** Fish has no language setting. It infers the language from the text and the voice
  sample, and on a short line the English sample wins. Qwen3 is told the language.
- **Fix:** voice a short line from the speaker's longest take already dubbed in French
  (`Delivery::Dubbed`). Longer lines are dubbed first so that take exists.
- **Measured on 60 lines under 1.5 s:**

| Voice sample | WER mean | Lines with WER ≥ 0.5 | Length / slot (median) | WeSpeaker margin over other actors |
|---|---|---|---|---|
| Speaker's English clip | 0.32 | 35% | 1.12 | 0.11 |
| Speaker's French Fish take | **0.10** | **12%** | 1.33 | **0.14** |

- **Trade-off:** the takes come out longer, and the fitting ladder absorbs it.
- **The voice stays the actor's:** the WeSpeaker margin is slightly larger. Absolute
  similarity is low on 1-second clips.

**Whole film with the fix** (85 French lines; Qwen3 is the earlier delivery-reference run):

| Lines | Qwen3-TTS | Fish, English sample | Fish, dubbed take |
|---|---|---|---|
| under 1 s (39) | **0.28** | 0.46 | 0.34 |
| 1–1.5 s (21) | 0.31 | 0.32 | **0.20** |
| 1.5 s and longer (25) | 0.14 | **0.10** | 0.15 |
| All, mean WER | 0.26 | 0.32 | **0.25** |

- 60 short lines used a dubbed take.
- **Gap to the bench:** the shortest lines still trail Qwen3 and the bench (0.10). The
  pipeline retakes and tempo-fits to the slot, and the bench didn't; this is not verified.
- **Speaker similarity:** WavLM-SV similarity to the English reference fell from 0.76 to
  0.66. That is expected when the sample is a French take, and WavLM-SV is known to
  separate film actors poorly. The WeSpeaker check above showed no loss.
- **The owner's ear decides.**

## 5. OmniVoice for both languages (2026-11-17)

**The owner's feedback on Fish:** "the sound doesn't match the speakers, doesn't stick to the
speaker". The owner asked for the best checkpoint per language, without another bake-off.

**Evidence: IWSLT 2026 cross-lingual voice cloning task** (English speaker → French/Arabic,
findings Tables 13–14, ECAPA speaker similarity)
- The OmniVoice systems led speaker similarity in both languages: French 0.81 (LoRA) and
  0.75 (base); Arabic 0.79.
- Fish S2 Pro, even after RL fine-tuning, scored 0.60 in French and 0.64 in Arabic.
- VoxCPM2 scored 0.67 in Arabic, and Qwen3-TTS 0.48–0.58 in French.

**Pick:** `mlx-community/OmniVoice-bfloat16` (k2-fsa, 0.6B, weights CC-BY-NC).
- It is told the language and each take's length (`duration_s`).
- Peak memory is 3.4 GB; it runs at about 1.6 s per second of speech, a fixed ~3 s per line.

**Take length** (all runs are the whole film; error = round-trip WER fr / CER ar; sim =
WavLM-SV to the speaker reference):

| Run | fr short (<1.5 s) | fr long | fr all | fr sim | ar short | ar long | ar all | ar sim |
|---|---|---|---|---|---|---|---|---|
| Previous voices (Fish + dubbed take / VoxCPM2) | **0.29** | **0.12** | **0.24** | 0.66 | **0.31** | **0.14** | **0.27** | 0.74 |
| OmniVoice, actor's length within 0.9–1.25× natural | 0.44 | 0.16 | 0.36 | **0.75** | 0.34 | 0.15 | 0.29 | 0.77 |
| + short lines at 1.3× natural, at least 1.2 s | 0.60 | 0.20 | 0.48 | 0.73 | 0.52 | 0.15 | 0.42 | **0.78** |
| + bounded by the room at 1.15× tempo (current) | 0.42 | 0.16 | 0.34 | 0.74 | 0.40 | 0.15 | 0.33 | 0.77 |

**Findings**
- **Squeezing kills short lines.** Isolated short lines given room scored 0.21 (fr) and 0.19
  (ar).
- **Giving them that room in the film fails.** The takes then ran into the next line, which
  the mix does not cut, and both lines were lost.
- **Two thirds of this film's lines are under 1.5 s.** Their slots are too short for the
  translations at OmniVoice's pace.
- **Voice identity improved,** which is what the owner asked for. Short-line intelligibility
  is worse than the previous voices.
- **Next:** shorter translations for short slots (isochrony-aware translation), and the
  owner's ear.

### Pace and fitting (later the same day)

**OmniVoice fills the length it is given with speech, not silence.** The measured speech span
was 0.94 of the file. So the earlier length rules made lines slow rather than padded.

**Its rule-based length estimate is tuned for slow read speech.**
- Takes that Qwen3-TTS, Fish and VoxCPM2 generated at their own pace took 0.52× the estimate
  under 2 s, and 0.65–0.79× above.
- OmniVoice said 125 short lines as accurately at 0.55× as at 0.85×:

| Pace | 0.55× | 0.70× | 0.85× |
|---|---|---|---|
| fr WER | 0.18 | 0.18 | 0.16 |
| ar CER | 0.22 | 0.20 | 0.20 |

**Natural length** is now the estimate scaled to measured speech:
- French: 0.55× under 2 s, 0.75× above.
- Arabic: 0.7× and 0.8×, never under 0.8 s, because one-word lines said in half a second
  garbled in the film.

**Translation fitting** (`fit_text`):
- Lines whose natural length exceeds the room at 1.15× tempo are rewritten by Aya Expanse 8B
  (4-bit MLX), given the scene so far.
- A rewrite is kept only if its LaBSE similarity to the source drops at most 0.05.
- With the calibrated length, few lines need it on this film: French 2 shortened, 3 kept;
  Arabic 5 shortened, 9 kept.

**Whole film, final settings:**

| | fr short | fr long | fr all | fr sim | ar short | ar long | ar all | ar sim |
|---|---|---|---|---|---|---|---|---|
| Previous voices (Fish / VoxCPM2) | 0.29 | 0.12 | 0.24 | 0.66 | **0.31** | 0.14 | **0.27** | 0.74 |
| OmniVoice, calibrated pace + fitting | **0.21** | **0.11** | **0.18** | **0.74** | 0.42 | **0.09** | 0.33 | **0.76** |

**Results**
- **French is better on every measure.**
- **Arabic:**
  - Short lines trail VoxCPM2: 0.33 against 0.25 without the recognizer's stock
    hallucinations ("اشتركوا في القناة"), which hit 3–5 short lines in every run.
  - Long lines are better (0.09 against 0.14).
  - Speaker identity is better here, and much better on IWSLT's ECAPA measure.
- **Open:** the IWSLT Arabic LoRA (`amanuelbyte/omnivoice-lora-ar`, lower CER than base in
  the task) is in PyTorch format; it would need converting to MLX.

## 6. Arabic-tuned OmniVoice and DiariZen: both measured, neither adopted (2026-11-17)

**IWSLT Arabic LoRA** (`amanuelbyte/omnivoice-lora-ar`)
- **Format:** a PEFT checkpoint holding the base weights with their LoRA (r 32, α 64,
  rsLoRA). The audio embeddings and heads were also retrained.
- **Conversion:** merged into k2-format weights (196 layers, scale 11.3) and laid out as the
  MLX build. It loads and runs in mlx-audio.
- **Result on 65 Arabic short lines at the pipeline's pace:** CER 0.21 against 0.22 for the
  base model. No gain, so it was not adopted.

**Where Arabic short lines lose their words**
- The raw takes score 0.27 CER; the same lines in the mixed track score 0.42.
- The dub sits at the actor's loudness (about 5 dB over the background in both languages).
- Arabic recognition degrades under music and effects: 0.48 on short lines below the median
  dub-to-background ratio, against 0.35 above.
- The remaining gap is the mix and the scorer, not the voice. A dialogue lift for Arabic is
  the lever if the owner hears it too.

**DiariZen** (`BUT-FIT/diarizen-wavlm-large-s80-md-v2`, own Python 3.10 / torch 2.1.1 env)

| | pyannote community-1 | DiariZen large-s80-md-v2 |
|---|---|---|
| Time for the 734 s film | ≈45 s (MPS) | **998 s (CPU only)** |
| Peak memory | not measured | 12.7 GB RSS |
| Speakers found | 5 | 5 |
| WeSpeaker margin, same vs other speaker (lines ≥ 1 s) | 0.05 | 0.04 |
| Lines in their speaker's minority voice type (pitch split at 165 Hz) | 26% | 25% |

- The two agree on 73% of line pairs.
- **No measurable gain on this film, at 20× the time and memory,** so pyannote stays.
- **Caveat:** there is no ground-truth RTTM for Tears of Steel, and both proxies are coarse.
