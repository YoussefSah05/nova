# AI dubbing: state of the art, November 2026

The research behind the dubbing milestone (D0–D4). [V] marks a vendor's own report on its own
model, and [3P] marks an independent re-run. Nothing here was measured on Nova's hardware; that is
D0's job ([contract](../implementation/dub-d0-bakeoff.md)).

## 1. End-to-end speech translation or a cascade: a hybrid cascade

- **Hibiki-Zero** (Kyutai, Feb 2026) is the strongest open end-to-end model.
  - fr→en speaker similarity: 49.5, against 19.1 for Seamless.
  - It translates only *into English*, from fr/es/pt/de/it.
  - It runs on NVIDIA GPUs.
  - Sources: [arXiv 2602.11072](https://arxiv.org/html/2602.11072),
    [GitHub](https://github.com/kyutai-labs/hibiki-zero).
- **COMPASS** (Jun 2026) compares 1,248 configurations over 10 languages, including fr and ar.
  - **Cascades win on timing and on keeping the speaker's voice.**
  - End-to-end systems win slightly on naturalness.
  - SeamlessM4T came last everywhere.
  - UTMOS and NISQA don't predict listener preference; COMET does.
  - Source: [arXiv 2606.03241](https://arxiv.org/html/2606.03241).
- **Emotion and paralinguistics are unsolved.** The best event F1 is 0.149 (OpenSTBench,
  [arXiv 2605.30792](https://arxiv.org/html/2605.30792)).
- **Commercial live dubbing works by delaying the stream** [V, none independently measured]:
  - CAMB DubStream: 20–30 s
  - Deepdub Live: 10–15 s
  - Clevercast: 60–120 s
  - Lingopal: about 15 s
- **Verdict:** a cascade that reuses Nova's ASR, timing and translation, with a voice-cloning TTS
  conditioned on the source audio. It is the only route that covers Arabic, every stage can be
  inspected, and captions come from the same transcript.

## 2. Voice models

Figures are WER / speaker similarity.

| Model | fr | ar | Duration control | Emotion | Mac | Licence |
|---|---|---|---|---|---|---|
| IndexTTS-2.5 (0.8B) | none | zh→ar 9.51 / 71.0 SS [V] | `duration_factor` 0.5–2× | Separate from voice identity; audio, vector or text | IndexTTS-2 via mlx-indextts, RTF ≈ 0.5 on M2 Max | bilibili custom |
| VoxCPM2 (2B) | 3.42 / 0.738 [3P] | CV3 ar WER 4.44 | none | voice design | RTF ≈ 1.76 on M4 Pro (Q8) | Apache-2.0 |
| Qwen3-TTS 1.7B | **2.86 / 0.716** [3P] | **none** | instruction only | natural language | 1.4–3× faster than real time on M5 Max (mlx-audio) | Apache-2.0 |
| Fish Audio S2 Pro (4B) | 3.05 / 0.698 [V]; 3.90 / 0.658 [3P] | 3.50 / 0.750 [V] | none | inline tags | no Mac port | research / non-commercial |
| Voxtral TTS (4B) | 3.22 / 0.587 | 2.68 / 0.746 [V] | none | reference clip | mlx-audio | CC BY-NC |
| Chatterbox Multilingual (0.5B) | yes | yes | none | exaggeration slider | mlx-audio | MIT |
| F5-TTS / MaskGCT | community / yes | no | explicit length target | reference only | f5-tts-mlx | non-commercial |

**Excluded:**
- for size: Fish Drama 3 (35B MoE, 48 GB GPU) and Higgs Audio
- for language coverage: CosyVoice 3 (no Arabic), Kyutai TTS (en/fr only), and VibeVoice, CSM,
  Orpheus and MOSS-TTSD (en/zh)

**Tentative routes** (to be confirmed by D0):
- ar/en: IndexTTS-2.5
- fr: Qwen3-TTS 1.7B, with VoxCPM2 and Fish S2 Pro as challengers
- live: Qwen3-TTS 0.6B and Chatterbox Multilingual

## 3. Front end

- **ASR:** keep whisper.cpp turbo plus the MMS CTC aligner. The caption work is in
  [caption-production-2026-11](../evaluations/caption-production-2026-11.md).
  - Voxtral Realtime and Nemotron-3.5-ASR-Streaming are optional A/B candidates.
  - Neither has a demonstrated Apple Silicon runtime.
- **Diarization, VOD:** pyannote community-1.
  - DER 17.0 on AMI IHM and 8.9 on REPERE (French TV).
  - Its `exclusive` mode aligns speaker turns with ASR words.
- **Diarization, live:** Streaming Sortformer v2.1.
  - 1.04 s latency; DIHARD-III 15.09 with up to 4 speakers.
  - A hard limit of 4 speakers, so add a persistent WeSpeaker embedding bank (ResNet34 EER 0.72)
    to re-identify speakers across a broadcast.
  - Core ML port: FluidAudio.
- **Separation:** a RoFormer dialogue/vocals model.
  - Mel-RoFormer vocals: SDR 11.2 on MUSDB.
  - Music and effects come from subtracting the dialogue from the mix.
  - Causal models lose a lot (Band-SCNet 7.79 dB at 92 ms), so live runs 1–3 s chunks inside
    the stream delay.

## 4. Translation that fits the timing

- **Length control at the translation step works.**
  - N candidates plus reranking took compliance within ±10% from 33% to 91%, with BLEU unchanged
    ([arXiv 2112.08682](https://arxiv.org/pdf/2112.08682)).
  - SSPO samples about 20 LLM candidates, filters on quality estimation, and picks the one with
    the smallest duration penalty ([arXiv 2508.08550](https://arxiv.org/html/2508.08550v1)).
- **Optimise predicted spoken duration, not characters.**
  - Professional dubs miss ±10% in characters 30–53% of the time.
  - Character ratio correlates only weakly with timing (r = 0.28;
    [arXiv 2212.12137](https://ar5iv.labs.arxiv.org/html/2212.12137)).
- **Use dialogue context.** An LLM given previous lines and a character sheet (gender, tu/vous,
  names) handles French formality and Arabic gender agreement.
- **Fit in the TTS first** (within ±10%). Time-stretch only as a last resort; Netflix's guidance
  is to avoid stretching.
- **Synthesise whole sentences**, then split them at pauses.

## 5. Lip-sync: not in the main path

LatentSync 1.6 and MuseTalk 1.5 work on one cropped face and need datacenter-class GPUs. Even
professional dubs match visemes on only about 12% of on-screen speech time.

## 6. Mixing

- **Loudness:** replace the separated dialogue, and place the dub at the original dialogue's
  loudness. Measure with BS.1770 short-term loudness, VAD-gated, and apply a static gain per line
  (±1–2 LU).
- **Limiting:** finish with one true-peak limiter at −1 to −2 dBTP. Library: libebur128 / the
  Rust `ebur128` crate.
- **Masking and fallback:**
  - Mix the original back at −20 to −30 dB outside speech to mask separation artefacts.
  - Crossfade with equal power over 10–50 ms.
  - Voice-over (original ducked 10–20 dB) is the fallback mode.

## 7. Delivery in Nova's player

- An **HLS alternate audio rendition** from `crates/hls-proxy` (`EXT-X-MEDIA TYPE=AUDIO`).
- Each dub segment copies the provider's media sequence, EXTINF durations, discontinuity sequence
  and PTS, using the 90 kHz clock with its 33-bit wrap.
- A segment that isn't ready yet serves the original audio, so playback never stalls.
- A raw PCM pipe into mpv is rejected: it has no timestamps, so it can't follow seeks.

## Unresolved

- emotion transfer
- cloning *from* French or Arabic speakers
- M3 Pro speeds for every candidate
- dubbing over overlapping speech
- separation bleed on dense TV mixes
- the 4-speaker limit of streaming diarization
- mpv alternate renditions across live discontinuities
- fitting separation, TTS, LLM and Whisper together in 18 GB
