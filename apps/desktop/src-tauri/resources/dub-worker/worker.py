"""Nova's dubbing worker: dialogue separation, speaker embeddings and voice-cloning TTS.

Started by Nova as `python worker.py`, in its own uv environment, so PyTorch, MLX
and the separator's ONNX Runtime never load into the app (ADR-0011 pattern).

Operations: `separate`, `diarize`, `embed`, `synthesize`, `unload`.

Protocol, over stdin and stdout, one JSON object per line:
- on start the worker sends `{"ready": true, "protocol": 1}`;
- each request is `{"id": <n>, "op": "<name>", ...}`;
- each request gets exactly one answer, in order: `{"id": <n>, "ok": true, ...}` or
  `{"id": <n>, "ok": false, "error": "..."}`;
- fd 1 is pointed at stderr, so library prints can never corrupt the protocol.

Audio goes through files named in the requests, never through the pipe. One model is
loaded at a time: a request for another model unloads the current one first, so the
stages of a dub run one after another within the memory budget.
"""

from __future__ import annotations

import gc
import json
import logging
import math
import os
import sys
import time
import traceback
from collections.abc import Callable
from pathlib import Path
from typing import Any

PROTOCOL = 1

# Codec frames per second of audio for each TTS family, to turn a length limit into
# a token limit (the runaway guard). Qwen3-TTS-12Hz codes at 12.5 Hz, Chatterbox's
# S3 speech tokens run at 25 Hz, and VoxCPM2 emits one token per 4 latents of a
# 640-sample hop at 16 kHz (6.25 Hz).
TOKENS_PER_SEC = {"qwen3": 12.5, "chatterbox": 25.0, "voxcpm2": 6.25}
QWEN3_LANGS = {"en": "english", "fr": "french"}
SPEAKER_MODEL = "microsoft/wavlm-base-plus-sv"
# Gated on Hugging Face: the owner's login must have accepted its terms.
DIARIZATION_MODEL = "pyannote/speaker-diarization-community-1"
SPEAKER_RATE = 16_000
GB = 1 << 30


class Worker:
    """Holds at most one loaded model, keyed by (kind, name)."""

    def __init__(self) -> None:
        self.key: tuple[str, str] | None = None
        self.model: Any = None

    def use(self, kind: str, name: str, load: Callable[[], Any]) -> Any:
        if self.key != (kind, name):
            self.unload()
            self.model = load()
            self.key = (kind, name)
        return self.model

    def unload(self) -> None:
        if self.model is None:
            return
        self.model = None
        self.key = None
        gc.collect()
        try:
            import mlx.core as mx

            mx.clear_cache()
        except ImportError:
            pass
        try:
            import torch

            if torch.backends.mps.is_available():
                torch.mps.empty_cache()
        except ImportError:
            pass


def separate(worker: Worker, req: dict) -> dict:
    """Split a mix into dialogue and background. Background is the mix minus the
    dialogue, so the two always sum back to the original."""
    import numpy as np
    import soundfile as sf
    from audio_separator.separator import Separator

    model = req["model"]
    out_dir = Path(req["out_dir"])
    out_dir.mkdir(parents=True, exist_ok=True)

    def load() -> Any:
        sep = Separator(
            log_level=logging.WARNING,
            model_file_dir=req["model_dir"],
            output_dir=str(out_dir),
            output_format="WAV",
            output_single_stem="Vocals",
        )
        sep.load_model(model_filename=model)
        return sep

    # The separator writes into the folder it was loaded with.
    sep = worker.use("separator", f"{model}|{out_dir}", load)
    produced = sep.separate(req["input"], {"Vocals": "dialogue"})
    dialogue_path = out_dir / Path(produced[0]).name

    mix, rate = sf.read(req["input"], dtype="float32", always_2d=True)
    dialogue, dialogue_rate = sf.read(dialogue_path, dtype="float32", always_2d=True)
    if dialogue_rate != rate:
        raise RuntimeError(f"separator wrote {dialogue_rate} Hz for a {rate} Hz input")
    n = min(len(mix), len(dialogue))
    if dialogue.shape[1] != mix.shape[1]:
        dialogue = np.repeat(dialogue[:, :1], mix.shape[1], axis=1)
    dialogue = dialogue[:n]
    # The separator peak-normalises its stems (normalization_threshold), so the
    # dialogue it writes can be quieter than it is inside the mix; subtracting it
    # as written leaves the voice in the background (a third of it, about -10 dB,
    # on Tears of Steel). Restore the dialogue's level in the mix by least squares
    # first, so the stems sum back to the mix and loudness matches the actor.
    level = float(np.vdot(mix[:n], dialogue) / max(float(np.vdot(dialogue, dialogue)), 1e-12))
    if not 0.25 <= level <= 4.0:
        raise RuntimeError(f"separated dialogue does not fit the mix (gain {level:.3f})")
    dialogue = dialogue * level
    background = mix[:n] - dialogue
    final_dialogue = out_dir / "dialogue.wav"
    if dialogue_path != final_dialogue:
        os.replace(dialogue_path, final_dialogue)
    sf.write(final_dialogue, dialogue, rate, subtype="FLOAT")
    sf.write(out_dir / "background.wav", background, rate, subtype="FLOAT")
    return {
        "dialogue": str(final_dialogue),
        "background": str(out_dir / "background.wav"),
        "sample_rate": rate,
        "seconds": round(n / rate, 3),
        "dialogue_gain": round(level, 4),
    }


def embed(worker: Worker, req: dict) -> dict:
    """One L2-normalised speaker embedding per span of a 16 kHz mono file (WavLM x-vector).
    Spans shorter than `min_sec` get `null`."""
    import numpy as np
    import soundfile as sf
    import torch
    from transformers import AutoFeatureExtractor, WavLMForXVector

    def load() -> Any:
        extractor = AutoFeatureExtractor.from_pretrained(SPEAKER_MODEL)
        model = WavLMForXVector.from_pretrained(SPEAKER_MODEL).eval()
        return extractor, model

    extractor, model = worker.use("speaker", SPEAKER_MODEL, load)
    audio, rate = sf.read(req["audio"], dtype="float32")
    if rate != SPEAKER_RATE or audio.ndim != 1:
        raise RuntimeError(f"speaker audio must be {SPEAKER_RATE} Hz mono")
    min_sec = float(req.get("min_sec", 0.6))
    out: list[list[float] | None] = []
    for start, end in req["spans"]:
        clip = audio[int(start * rate) : int(end * rate)]
        if len(clip) < min_sec * rate:
            out.append(None)
            continue
        inputs = extractor(clip, sampling_rate=rate, return_tensors="pt")
        with torch.inference_mode():
            vector = model(**inputs).embeddings[0].numpy()
        out.append([round(float(x), 6) for x in vector / (np.linalg.norm(vector) + 1e-9)])
    return {"model": SPEAKER_MODEL, "embeddings": out}


def diarize(worker: Worker, req: dict) -> dict:
    """Speaker turns of a 16 kHz mono file, as `[start, end, label]`. Uses pyannote's
    exclusive mode (one speaker at a time), which lines up with transcript lines."""
    import soundfile as sf
    import torch
    from pyannote.audio import Pipeline

    def load() -> Any:
        pipeline = Pipeline.from_pretrained(DIARIZATION_MODEL)
        if pipeline is None:
            raise RuntimeError(f"could not load {DIARIZATION_MODEL} (terms accepted? logged in?)")
        # 35 s for a 734 s film on MPS against 317 s on CPU (M3 Pro).
        if torch.backends.mps.is_available():
            pipeline.to(torch.device("mps"))
        return pipeline

    pipeline = worker.use("diarization", DIARIZATION_MODEL, load)
    audio, rate = sf.read(req["audio"], dtype="float32")
    if rate != SPEAKER_RATE or audio.ndim != 1:
        raise RuntimeError(f"diarization audio must be {SPEAKER_RATE} Hz mono")
    output = pipeline({"waveform": torch.from_numpy(audio)[None], "sample_rate": rate})
    turns = [
        [round(turn.start, 3), round(turn.end, 3), str(label)]
        for turn, _, label in output.exclusive_speaker_diarization.itertracks(yield_label=True)
    ]
    return {"model": DIARIZATION_MODEL, "turns": turns}


def load_tts(name: str, cache_limit_gb: float) -> Any:
    import mlx.core as mx
    from mlx_audio.tts.utils import load as load_model

    # Freed MLX buffers stay cached and count toward the peak. 1 GB cost no speed in
    # the E0 bake-off and brought peaks to 5.5-11 GB.
    mx.set_cache_limit(int(cache_limit_gb * GB))
    model = load_model(name)
    mx.clear_cache()
    mx.reset_peak_memory()
    return model


def synthesize(worker: Worker, req: dict) -> dict:
    """Say `text` in the voice of `ref_audio`, writing `out`. `max_sec` bounds the
    generation (the runaway guard); a take that reaches it is reported, not hidden."""
    import mlx.core as mx
    import numpy as np
    import soundfile as sf
    from mlx_audio.utils import load_audio

    family = req["family"]
    if family not in TOKENS_PER_SEC:
        raise ValueError(f"unknown TTS family {family!r}")
    model = worker.use(
        "tts", req["model"], lambda: load_tts(req["model"], float(req.get("cache_limit_gb", 1.0)))
    )
    max_sec = float(req["max_sec"])
    max_tokens = math.ceil(max_sec * TOKENS_PER_SEC[family]) + 2
    mx.random.seed(int(req.get("seed", 0)))

    kwargs: dict[str, Any] = {"text": req["text"], "verbose": False}
    lang = req["lang"]
    if family == "qwen3":
        if lang not in QWEN3_LANGS:
            raise ValueError(f"Qwen3-TTS has no {lang!r}")
        kwargs.update(
            ref_audio=req["ref_audio"],
            ref_text=req["ref_text"],
            lang_code=QWEN3_LANGS[lang],
            max_tokens=max_tokens,
        )
    elif family == "chatterbox":
        kwargs.update(ref_audio=req["ref_audio"], lang_code=lang, max_new_tokens=max_tokens)
    else:  # voxcpm2: reference cloning, language from the text
        kwargs.update(
            ref_audio=load_audio(req["ref_audio"], sample_rate=model.sample_rate),
            max_tokens=max_tokens,
        )

    started = time.monotonic()
    chunks = [np.asarray(r.audio, dtype=np.float32).reshape(-1) for r in model.generate(**kwargs)]
    if not chunks:
        raise RuntimeError("no audio generated")
    audio = np.concatenate(chunks)
    rate = int(model.sample_rate)
    elapsed = time.monotonic() - started
    seconds = len(audio) / rate
    Path(req["out"]).parent.mkdir(parents=True, exist_ok=True)
    sf.write(req["out"], audio, rate, subtype="FLOAT")
    return {
        "out": req["out"],
        "sample_rate": rate,
        "seconds": round(seconds, 3),
        "synth_sec": round(elapsed, 3),
        "hit_limit": seconds >= max_sec - 0.25,
        "accel_peak_mb": round(mx.get_peak_memory() / 1e6, 1),
    }


def unload(worker: Worker, _req: dict) -> dict:
    worker.unload()
    return {}


OPS: dict[str, Callable[[Worker, dict], dict]] = {
    "separate": separate,
    "embed": embed,
    "diarize": diarize,
    "synthesize": synthesize,
    "unload": unload,
}


def main() -> None:
    protocol = os.fdopen(os.dup(1), "w", buffering=1, encoding="utf-8")
    os.dup2(2, 1)
    sys.stdout = sys.stderr

    def send(message: dict) -> None:
        # An answer that cannot be encoded (a numpy scalar, a NaN) is reported as
        # that request's error instead of ending the worker or breaking the protocol.
        try:
            line = json.dumps(message, ensure_ascii=False, allow_nan=False)
        except (TypeError, ValueError) as error:
            line = json.dumps(
                {"id": message.get("id"), "ok": False, "error": f"unencodable answer: {error}"}
            )
        protocol.write(line + "\n")
        protocol.flush()

    worker = Worker()
    send({"ready": True, "protocol": PROTOCOL})
    for line in sys.stdin:
        if not line.strip():
            continue
        try:
            req = json.loads(line)
        except ValueError as error:
            send({"id": None, "ok": False, "error": f"malformed request: {error}"})
            continue
        rid = req.get("id")
        op = req.get("op")
        if op == "shutdown":
            worker.unload()
            send({"id": rid, "ok": True})
            return
        handler = OPS.get(op)
        if handler is None:
            send({"id": rid, "ok": False, "error": f"unknown op {op!r}"})
            continue
        started = time.monotonic()
        try:
            answer = handler(worker, req)
            answer.update(id=rid, ok=True, elapsed_sec=round(time.monotonic() - started, 3))
        except Exception as error:  # one failed request never ends the worker
            traceback.print_exc()
            answer = {"id": rid, "ok": False, "error": f"{type(error).__name__}: {error}"}
        send(answer)


if __name__ == "__main__":
    main()
