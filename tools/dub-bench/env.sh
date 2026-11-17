# Source this before running dub-bench: `DUB_BENCH_ROOT=/path/on/a/big/disk source env.sh`.
# Every environment, cache, model and output goes under $DUB_BENCH_ROOT.
if [ -z "${DUB_BENCH_ROOT:-}" ]; then
  echo "set DUB_BENCH_ROOT to a directory on a disk with room for models" >&2
  return 1 2>/dev/null || exit 1
fi
export UV_CACHE_DIR="$DUB_BENCH_ROOT/cache/uv"
export UV_PYTHON_INSTALL_DIR="$DUB_BENCH_ROOT/cache/python"
export HF_HOME="$DUB_BENCH_ROOT/cache/hf"
# Moving HF_HOME also moves where the login token is looked up; keep the user's
# own login (gated models such as pyannote need it).
export HF_TOKEN_PATH="${HF_TOKEN_PATH:-$HOME/.cache/huggingface/token}"
export TORCH_HOME="$DUB_BENCH_ROOT/cache/torch"
export XDG_CACHE_HOME="$DUB_BENCH_ROOT/cache/xdg"
export TMPDIR="$DUB_BENCH_ROOT/tmp"
export PYTORCH_ENABLE_MPS_FALLBACK=1
mkdir -p "$UV_CACHE_DIR" "$UV_PYTHON_INSTALL_DIR" "$HF_HOME" "$TORCH_HOME" "$XDG_CACHE_HOME" "$TMPDIR" \
  "$DUB_BENCH_ROOT/envs" "$DUB_BENCH_ROOT/runs"
