# dub-bench

Offline bake-off of voice-cloning TTS models for dubbing (milestone D0, see
`docs/implementation/dub-d0-bakeoff.md`). It is not part of the app build.

Each job asks a model to say a gold target-language sentence in the voice of a
source-language FLEURS recording, within that recording's length. Using gold
translations keeps the voice scores free of translation errors.

## Layout

- `dub_bench/` — the core environment: job builder (`dataset.py`), scoring
  (`metrics.py`: WavLM-SV speaker similarity, Whisper round-trip WER/CER,
  speech-span duration fit) and the report (`report.py`).
- `adapters/protocol.py` — the job protocol every adapter speaks (stdlib only).
- `adapters/<name>/synth.py` — one adapter per model family, each in its own
  uv environment so conflicting dependencies never meet.

## Setup

Everything (environments, caches, weights, outputs) lives under
`$DUB_BENCH_ROOT`, which must be on a disk with room for models and must not be
exFAT (uv breaks on AppleDouble files; use an APFS disk image there instead).

```sh
export DUB_BENCH_ROOT=/Volumes/nova-dub
source env.sh
UV_PROJECT_ENVIRONMENT=$DUB_BENCH_ROOT/envs/core uv sync --frozen
(cd adapters/mlx_audio && UV_PROJECT_ENVIRONMENT=$DUB_BENCH_ROOT/envs/mlx-audio uv sync --frozen)
adapters/indextts25/setup.sh
```

## Run

```sh
CORE=$DUB_BENCH_ROOT/envs/core/bin/python
$CORE -m dub_bench.dataset --fleurs <fleurs dir> --out $DUB_BENCH_ROOT/data/fleurs-parallel-40
J=$DUB_BENCH_ROOT/data/fleurs-parallel-40/jobs.jsonl
$CORE -m dub_bench.metrics --jobs $J --human

$DUB_BENCH_ROOT/envs/mlx-audio/bin/python adapters/mlx_audio/synth.py \
  --model mlx-community/Qwen3-TTS-12Hz-0.6B-Base-bf16 --option family=qwen3 \
  --jobs $J --out $DUB_BENCH_ROOT/runs/qwen3-0.6b
$CORE -m dub_bench.metrics --jobs $J --run $DUB_BENCH_ROOT/runs/qwen3-0.6b
$CORE -m dub_bench.report --jobs $J --run $DUB_BENCH_ROOT/runs/qwen3-0.6b
```

Run one model at a time: concurrent GPU work skews the speed numbers.
`--option stream=1` records time to first audio for live-route candidates.
