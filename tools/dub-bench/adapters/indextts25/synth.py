"""dub-bench adapter: IndexTTS-2.5 through its MLX runtime.

Runs in the environment of a checkout of vanch007/mlx-indextts2 (MIT), pinned
in setup.sh, with the mlx-community/IndexTTS-2.5-fp16 weights:

    python synth.py --model <weights dir> --jobs jobs.jsonl --out <dir> \
        [--option duration=fit]

IndexTTS-2.5 speaks zh/en/ja/es/ar; French jobs are skipped. `duration=fit`
synthesises with `duration_factor = slot / natural length` (the model's own
duration control) and reports the fitted line. The natural length comes from an
earlier natural run (`natural_from=<run dir>`), or from a first synthesis.
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import mlx.core as mx  # noqa: E402
import numpy as np  # noqa: E402

import protocol  # noqa: E402

LANGS = {"en", "ar"}


def load(model_dir: str, opts: dict[str, str]):
    from mlx_indextts.generate_v25 import IndexTTSv25

    return IndexTTSv25(model_dir)


def supported(job: dict) -> str | None:
    return None if job["tgt_lang"] in LANGS else f"indextts-2.5 has no {job['tgt_lang']}"


def natural_sec(job: dict, opts: dict[str, str]) -> float | None:
    """Length of the line from an earlier natural run (`natural_from=<dir>`)."""
    run = opts.get("natural_from")
    wav = Path(run) / f"{job['id']}.wav" if run else None
    if wav is None or not wav.exists():
        return None
    import soundfile as sf

    return sf.info(wav).duration


def synth(model, job: dict, opts: dict[str, str]) -> protocol.Synthesis:
    fit = opts.get("duration") == "fit"
    natural = natural_sec(job, opts) if fit else None
    audio = None
    if natural is None:
        audio = model.generate(job["text"], job["ref_audio"], language=job["tgt_lang"])
    extra = {}
    if fit:
        if natural is None:
            natural = len(audio) / model.sample_rate
        factor = min(2.0, max(0.5, job["slot_sec"] / natural)) if natural else 1.0
        audio = model.generate(
            job["text"], job["ref_audio"], language=job["tgt_lang"], duration_factor=factor
        )
        extra = {"natural_sec": round(natural, 3), "duration_factor": round(factor, 3)}
    return protocol.Synthesis(audio=np.asarray(audio, dtype=np.float32), sample_rate=model.sample_rate, extra=extra)


def accel_peak_mb() -> float | None:
    get = getattr(mx, "get_peak_memory", None) or mx.metal.get_peak_memory
    return round(get() / 1e6, 1)


if __name__ == "__main__":
    protocol.run(__doc__, load, synth, accel_peak_mb=accel_peak_mb, supported=supported)
