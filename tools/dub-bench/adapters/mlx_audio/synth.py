"""dub-bench adapter: voice cloning through mlx-audio.

    python synth.py --model <hf repo> --option family=qwen3 --jobs jobs.jsonl --out <dir>

Families: `qwen3` (Qwen3-TTS Base, reference audio + transcript), `chatterbox`
(Chatterbox Multilingual, reference audio), `voxcpm2` (reference audio),
`fish` (Fish Audio S2 Pro, reference audio + transcript). VoxCPM2 and Fish take
the reference as samples, loaded as mlx-audio's own CLI does.
Options: `stream=1` times the first audio chunk (live-route latency);
`exaggeration=<x>` for Chatterbox; `mem_limit_gb` / `cache_limit_gb` (see
mlx_memory.py).
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import mlx.core as mx  # noqa: E402
import numpy as np  # noqa: E402
from mlx_audio.tts.utils import load as load_tts  # noqa: E402
from mlx_audio.utils import load_audio  # noqa: E402

import mlx_memory  # noqa: E402
import protocol  # noqa: E402

QWEN3_LANGS = {"en": "english", "fr": "french"}


def family(opts: dict[str, str]) -> str:
    f = opts.get("family", "")
    if f not in {"qwen3", "chatterbox", "voxcpm2", "fish"}:
        raise SystemExit("--option family=qwen3|chatterbox|voxcpm2|fish is required")
    return f


def load(model_id: str, opts: dict[str, str]):
    family(opts)
    mlx_memory.apply(opts)
    model = load_tts(model_id)
    mlx_memory.after_load()
    return model


def supported(opts: dict[str, str]):
    def check(job: dict) -> str | None:
        if family(opts) == "qwen3" and job["tgt_lang"] not in QWEN3_LANGS:
            return f"qwen3-tts has no {job['tgt_lang']}"
        return None

    return check


def synth(model, job: dict, opts: dict[str, str]) -> protocol.Synthesis:
    f = family(opts)
    kwargs: dict = {"text": job["text"], "verbose": False}
    if f == "qwen3":
        kwargs.update(
            ref_audio=job["ref_audio"],
            ref_text=job["ref_text"],
            lang_code=QWEN3_LANGS[job["tgt_lang"]],
        )
    elif f == "chatterbox":
        kwargs.update(ref_audio=job["ref_audio"], lang_code=job["tgt_lang"])
        if "exaggeration" in opts:
            kwargs["exaggeration"] = float(opts["exaggeration"])
    elif f == "voxcpm2":  # reference cloning (mode 4)
        kwargs.update(ref_audio=load_audio(job["ref_audio"], sample_rate=model.sample_rate))
    else:  # fish
        kwargs.update(
            ref_audio=load_audio(job["ref_audio"], sample_rate=model.sample_rate),
            ref_text=job["ref_text"],
        )
    stream = opts.get("stream") == "1"
    if stream:
        kwargs["stream"] = True
    results, first = protocol.stream_first(iter(model.generate(**kwargs)))
    if not results:
        raise RuntimeError("no audio generated")
    audio = np.concatenate([np.asarray(r.audio, dtype=np.float32).reshape(-1) for r in results])
    return protocol.Synthesis(
        audio=audio,
        sample_rate=results[0].sample_rate,
        first_audio_sec=round(first, 4) if stream else None,
    )


def accel_peak_mb() -> float | None:
    return mlx_memory.peak_mb()


if __name__ == "__main__":
    ns_opts = protocol.options(protocol.args(__doc__))
    protocol.run(__doc__, load, synth, accel_peak_mb=accel_peak_mb, supported=supported(ns_opts))
