#!/bin/bash
# Environment and weights for the IndexTTS-2.5 adapter, under $DUB_BENCH_ROOT.
set -euo pipefail
: "${DUB_BENCH_ROOT:?source tools/dub-bench/env.sh first}"
SRC=$DUB_BENCH_ROOT/src/mlx-indextts2
REV=a766636  # "feat: complete IndexTTS 2.5 runtime"
[ -d "$SRC" ] || git clone -q https://github.com/vanch007/mlx-indextts2.git "$SRC"
git -C "$SRC" checkout -q "$REV"
(cd "$SRC" && UV_PROJECT_ENVIRONMENT=$DUB_BENCH_ROOT/envs/indextts25 uv sync -q --frozen --extra v25)
hf download mlx-community/IndexTTS-2.5-fp16 --local-dir "$DUB_BENCH_ROOT/models/IndexTTS-2.5-fp16" --quiet
echo "python: $DUB_BENCH_ROOT/envs/indextts25/bin/python  model: $DUB_BENCH_ROOT/models/IndexTTS-2.5-fp16"
