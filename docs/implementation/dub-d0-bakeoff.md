# Dubbing D0: voice model bake-off (contract)

Date: 2026-11-15. Status: **parked 2026-11-16** (TTS runs done; see the status doc). Research behind this:
[`docs/research/dubbing-sota-2026-11.md`](../research/dubbing-sota-2026-11.md).

D0 measures the candidates before any dubbing code goes into the app. No published numbers exist
for Apple Silicon, nor for cloning *from* French or Arabic speakers, so the route choice has to
come from Nova's own measurements.

## Scope

**In scope:** text-to-speech with voice cloning (zero-shot, cross-lingual), plus the speed and
memory of each candidate on the target machine (M3 Pro, 18 GB).

**Later D0 stages, separate harness runs:**
- source separation (dialogue vs music and effects)
- diarization
- duration-aware translation (Opus-MT N-best vs LLM rewrite)
- emotion transfer, which needs expressive data (FLEURS is read speech)

**Not in scope:** app code. The app stays untouched until a route is chosen.

## Harness: `tools/dub-bench`

The candidates are Python models (MLX, PyTorch with MPS) with conflicting dependencies.
`tools/ai-bench` is Rust and stays the ASR/MT bench. `tools/dub-bench` is a small Python
orchestrator with **one isolated uv environment per candidate**. Each adapter runs as a
subprocess over a JSONL job protocol, the same isolation the app will need (an out-of-process
dub worker).

```text
dub_bench.dataset   gold-parallel jobs from FLEURS (same FLORES sentence in en/fr/ar)
adapters/<model>/   own pyproject + synth.py: jobs.jsonl in → <id>.wav + results.jsonl out
dub_bench.metrics   speaker similarity, round-trip WER/CER, duration fit, RTF, memory
dub_bench.report    per candidate × direction summary → docs/evaluations/dub-bakeoff-*.md
```

All environments, caches, model weights and outputs live under `$DUB_BENCH_ROOT` on the external
drive. The internal disk has no room for them.

### Data

- **Source:** FLEURS test en_us / fr_fr / ar_eg. 267 FLORES sentences are recorded in all three
  languages.
- **Jobs:** for a direction `src → tgt`, the voice reference is the source clip and the text is
  the **gold FLORES translation** in `tgt`. Translation errors therefore can't leak into the voice
  scores. The slot is the source clip's duration, as dubbing would demand.
- **Directions:** en→fr, en→ar, fr→en, ar→en, fr→ar. N = 40 sentences per direction
  (seeded), which keeps a full candidate run under an hour.

### Metrics

| Metric | How | Notes |
|---|---|---|
| Speaker similarity | cosine of `microsoft/wavlm-base-plus-sv` x-vectors, output vs source clip | Not comparable in absolute terms with papers (they use WavLM-large). Compare candidates only. |
| Intelligibility | round-trip WER (en, fr) and CER (ar) with whisper large-v3-turbo | |
| Duration fit | output duration / slot; share within ±10%, and with `target_sec` support | Untuned output measures natural length; duration control is a separate pass |
| Speed | load time, time to first audio (streaming adapters), RTF | Warm, after one discarded job |
| Memory | peak RSS of the adapter process | |
| Listening | blind A/B clips for the user | Final say on naturalness |

### Gates (per route; from the plan)

- Speaker similarity no more than 0.05 below the best candidate in the direction.
- Round-trip WER no more than 1.5× the source-language ASR WER (offline, same whisper).
- With duration control: at least 85% of lines within ±10% of their slot.
- Live route: first audio ≤ 2 s, RTF < 0.5. Quality route: RTF < 1.0.
- Peak memory ≤ 8 GB (it has to share 18 GB with playback, Whisper and the app).

### Candidates (in order of setup)

1. Qwen3-TTS 0.6B and 1.7B (mlx-audio)
2. Chatterbox Multilingual (mlx-audio or PyTorch)
3. IndexTTS-2 / 2.5 (PyTorch MPS; mlx-indextts for 2)
4. VoxCPM2
5. Voxtral TTS
6. Fish Audio S2 Pro (4B; may not fit)

A candidate that can't run on this machine is recorded with the reason, not dropped silently.

## Done when

- every runnable candidate has a row per direction
- `docs/evaluations/dub-bakeoff-2026-11.md` records the matrix, the listening notes and the route
  choice
- an ADR records the routes and the licence position (licensing is not a constraint, at the
  user's direction)
- `docs/nova-implementation-status.md` is updated
