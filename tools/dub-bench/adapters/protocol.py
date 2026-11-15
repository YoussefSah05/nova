"""The job protocol every adapter speaks, standard library only.

An adapter is `synth.py` in its own uv environment:

    python synth.py --model <id> --jobs jobs.jsonl --out <dir> [--limit N]

It loads the model once, synthesises a warm-up job (discarded), then every job,
writing `<dir>/<job id>.wav`, one line per job to `<dir>/results.jsonl`, and
`<dir>/meta.json` (model, load time, peak memory, sample rate). A job that
fails is recorded with its error and the run goes on.
"""

from __future__ import annotations

import argparse
import json
import resource
import sys
import time
import traceback
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any


@dataclass
class Synthesis:
    """One synthesised line: float samples (mono) and their rate."""

    audio: Any
    sample_rate: int
    # Seconds from the call to the first audio chunk, for streaming adapters.
    first_audio_sec: float | None = None
    extra: dict = field(default_factory=dict)


def args(description: str) -> argparse.Namespace:
    p = argparse.ArgumentParser(description=description)
    p.add_argument("--model", required=True)
    p.add_argument("--jobs", type=Path, required=True)
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--limit", type=int, default=0, help="jobs per direction (0 = all)")
    p.add_argument("--directions", default="", help="comma list, e.g. en-fr,fr-en")
    p.add_argument("--option", action="append", default=[], help="key=value adapter option")
    return p.parse_args()


def options(ns: argparse.Namespace) -> dict[str, str]:
    return dict(o.split("=", 1) for o in ns.option)


def jobs(ns: argparse.Namespace) -> list[dict]:
    wanted = {d for d in ns.directions.split(",") if d}
    seen: dict[str, int] = {}
    out = []
    with open(ns.jobs, encoding="utf-8") as f:
        for line in f:
            job = json.loads(line)
            if wanted and job["direction"] not in wanted:
                continue
            n = seen.get(job["direction"], 0)
            if ns.limit and n >= ns.limit:
                continue
            seen[job["direction"]] = n + 1
            out.append(job)
    return out


def peak_rss_mb() -> float:
    # macOS reports bytes, Linux kilobytes.
    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return peak / 1e6 if sys.platform == "darwin" else peak / 1e3


def run(
    description: str,
    load: Callable[[str, dict[str, str]], Any],
    synth: Callable[[Any, dict, dict[str, str]], Synthesis],
    accel_peak_mb: Callable[[], float | None] = lambda: None,
    supported: Callable[[dict], str | None] = lambda job: None,
) -> None:
    """Drive an adapter. `supported(job)` returns a reason to skip a job
    (e.g. a language the model lacks), or None."""
    import numpy as np
    import soundfile as sf

    ns = args(description)
    opts = options(ns)
    ns.out.mkdir(parents=True, exist_ok=True)
    todo = jobs(ns)
    began = time.perf_counter()
    model = load(ns.model, opts)
    load_sec = time.perf_counter() - began

    runnable = [j for j in todo if supported(j) is None]
    if runnable:  # warm-up: first-call compilation is not steady-state speed
        try:
            synth(model, runnable[0], opts)
        except Exception:  # noqa: BLE001 - reported on the real run
            pass

    rate = None
    with open(ns.out / "results.jsonl", "w", encoding="utf-8") as results:
        for job in todo:
            row: dict[str, Any] = {"id": job["id"], "direction": job["direction"]}
            reason = supported(job)
            if reason:
                row.update(ok=False, skipped=reason)
            else:
                try:
                    t0 = time.perf_counter()
                    s = synth(model, job, opts)
                    synth_sec = time.perf_counter() - t0
                    audio = np.asarray(s.audio, dtype=np.float32).reshape(-1)
                    sf.write(ns.out / f"{job['id']}.wav", audio, s.sample_rate)
                    rate = s.sample_rate
                    audio_sec = len(audio) / s.sample_rate
                    row.update(
                        ok=True,
                        synth_sec=round(synth_sec, 4),
                        audio_sec=round(audio_sec, 4),
                        rtf=round(synth_sec / audio_sec, 4) if audio_sec else None,
                        first_audio_sec=s.first_audio_sec,
                        **s.extra,
                    )
                except Exception as e:  # noqa: BLE001 - one bad line must not end the run
                    row.update(ok=False, error=f"{type(e).__name__}: {e}")
                    traceback.print_exc(file=sys.stderr)
            results.write(json.dumps(row, ensure_ascii=False) + "\n")
            results.flush()
            print(f"{row['id']}: {'ok' if row.get('ok') else row.get('skipped') or row.get('error')}",
                  file=sys.stderr)

    meta = {
        "model": ns.model,
        "options": opts,
        "load_sec": round(load_sec, 2),
        "peak_rss_mb": round(peak_rss_mb(), 1),
        "accel_peak_mb": accel_peak_mb(),
        "sample_rate": rate,
        "jobs": len(todo),
    }
    (ns.out / "meta.json").write_text(json.dumps(meta, indent=2))


def stream_first(chunks: Iterator[Any]) -> tuple[list[Any], float]:
    """Drain a chunk iterator, timing the first chunk."""
    t0 = time.perf_counter()
    out, first = [], None
    for chunk in chunks:
        if first is None:
            first = time.perf_counter() - t0
        out.append(chunk)
    return out, first if first is not None else 0.0
