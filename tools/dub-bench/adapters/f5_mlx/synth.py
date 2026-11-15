"""dub-bench adapter: F5-TTS through f5-tts-mlx (pinned in pyproject.toml).

    python synth.py --model lucasnewman/f5-tts-mlx --jobs jobs.jsonl --out <dir> \
        [--option duration=fit] [--option steps=8]

F5-TTS is a flow-matching model whose output length is an input: the caller
sets the total frames (reference + new speech). The base model speaks English
and Chinese, so only English targets run. `duration=fit` asks for exactly the
job's slot; without it the length comes from the package's own estimate
(reference speaking rate x text length).
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import mlx.core as mx  # noqa: E402
import numpy as np  # noqa: E402
import soundfile as sf  # noqa: E402
import soxr  # noqa: E402
from f5_tts_mlx.cfm import F5TTS  # noqa: E402
from f5_tts_mlx.generate import FRAMES_PER_SEC, SAMPLE_RATE, TARGET_RMS, estimated_duration  # noqa: E402
from f5_tts_mlx.utils import convert_char_to_pinyin  # noqa: E402

import mlx_memory  # noqa: E402
import protocol  # noqa: E402

# f5-tts-mlx 0.2.6 passes MLX scalars inside the noise shape
# (`normal((channels, dur))`), which MLX >= 0.30 rejects. Cast the shape.
_normal = mx.random.normal


def _normal_int_shape(shape=(), *args, **kwargs):
    return _normal(tuple(int(d) for d in shape), *args, **kwargs)


mx.random.normal = _normal_int_shape

LANGS = {"en"}


def load(model_id: str, opts: dict[str, str]):
    mlx_memory.apply(opts)
    model = F5TTS.from_pretrained(model_id)
    mlx_memory.after_load()
    return model


def supported(job: dict) -> str | None:
    return None if job["tgt_lang"] in LANGS else f"f5-tts base has no {job['tgt_lang']}"


def reference(path: str) -> mx.array:
    audio, rate = sf.read(path, dtype="float32", always_2d=True)
    audio = audio.mean(axis=1)
    if rate != SAMPLE_RATE:
        audio = soxr.resample(audio, rate, SAMPLE_RATE)
    ref = mx.array(audio)
    rms = mx.sqrt(mx.mean(mx.square(ref)))
    return ref * TARGET_RMS / rms if rms < TARGET_RMS else ref


def synth(model, job: dict, opts: dict[str, str]) -> protocol.Synthesis:
    ref = reference(job["ref_audio"])
    ref_sec = ref.shape[0] / SAMPLE_RATE
    if opts.get("duration") == "fit":
        new_sec = job["slot_sec"]
    else:
        # The estimate is the total length, reference included.
        new_sec = estimated_duration(ref, job["ref_text"], job["text"], 1.0) - ref_sec
    text = convert_char_to_pinyin([job["ref_text"] + " " + job["text"]])
    wave, _ = model.sample(
        mx.expand_dims(ref, axis=0),
        text=text,
        duration=int((ref_sec + new_sec) * FRAMES_PER_SEC),
        steps=int(opts.get("steps", 8)),
        method="rk4",
        cfg_strength=2.0,
        sway_sampling_coef=-1.0,
    )
    wave = wave[ref.shape[0] :]
    mx.eval(wave)
    return protocol.Synthesis(
        audio=np.asarray(wave, dtype=np.float32),
        sample_rate=SAMPLE_RATE,
        extra={"requested_sec": round(new_sec, 3)},
    )


def accel_peak_mb() -> float | None:
    return mlx_memory.peak_mb()


if __name__ == "__main__":
    protocol.run(__doc__, load, synth, accel_peak_mb=accel_peak_mb, supported=supported)
