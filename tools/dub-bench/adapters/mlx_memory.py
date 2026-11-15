"""MLX memory limits for adapters, so peak numbers reflect what a model needs.

MLX keeps freed buffers in a cache and reports them in its peak. An adapter
calls `apply(opts)` before loading: `mem_limit_gb=<x>` caps total MLX memory
(the app's worker would get this from its lease), `cache_limit_gb=<y>` caps the
buffer cache. Both are off by default, so runs stay comparable with uncapped
ones. `after_load()` resets the peak so it covers synthesis, not the one-off
load.
"""

from __future__ import annotations

import mlx.core as mx

GB = 1 << 30


def apply(opts: dict[str, str]) -> None:
    if "mem_limit_gb" in opts:
        mx.set_memory_limit(int(float(opts["mem_limit_gb"]) * GB))
    if "cache_limit_gb" in opts:
        mx.set_cache_limit(int(float(opts["cache_limit_gb"]) * GB))


def after_load() -> None:
    mx.clear_cache()
    mx.reset_peak_memory()


def peak_mb() -> float:
    return round(mx.get_peak_memory() / 1e6, 1)
