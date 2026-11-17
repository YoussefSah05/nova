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
