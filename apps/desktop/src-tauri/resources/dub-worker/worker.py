"""Nova's dubbing worker: dialogue separation, speaker embeddings and voice-cloning TTS.

Started by Nova as `python worker.py`, in its own uv environment, so PyTorch, MLX
and the separator's ONNX Runtime never load into the app (ADR-0011 pattern).

Operations: `separate`, `diarize`, `embed`, `synthesize`, `fit_text`, `unload`, and for
setup and warm-up: `warm` (load the models a dub starts with), `check` (is everything
installed) and `fetch` (download one pinned model).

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
# Audio tokens per second of speech, per model family (Fish: 44.1 kHz / 2048).
TOKENS_PER_SEC = {
    "qwen3": 12.5,
    "chatterbox": 25.0,
    "voxcpm2": 6.25,
    "fish": 44_100 / 2048,
    "omnivoice": 25.0,
}
# OmniVoice is told each take's length. A line forced much shorter than its natural
# length garbles ("لا يهم يا توم" in 1.1 s instead of 1.9 s), and a much longer one drawls,
# so the actor's length is kept within these bounds of the model's own estimate.
OMNI_FASTEST = 0.9
OMNI_SLOWEST = 1.25
# OmniVoice's rule-based length estimate is calibrated for slow read speech: lines
# Qwen3-TTS, Fish and VoxCPM2 generated at their own pace took 0.52x the estimate
# when it is under 2 s and 0.65-0.79x above, and OmniVoice said 125 short lines at
# 0.55x as accurately as at 0.85x. Natural length is the estimate scaled by these.
# Per language: (pace when the estimate is short, pace when long, shortest take).
# Arabic one-word lines said in about half a second came out garbled in the film
# (round-trip CER 0.44 on short lines at 0.55x, against 0.20 at 0.7x isolated).
OMNI_PACE = {"ar": (0.7, 0.8, 0.8)}
OMNI_PACE_DEFAULT = (0.55, 0.75, 0.4)
OMNI_PACE_SPLIT_SEC = 2.0
# Either way a take stays within the line's room (the gap before the next line), at
# the fitting's top tempo, unless that would squeeze it under OMNI_FASTEST: a take
# longer than that runs into the next line and both are lost (first whole-film run
# with the short-line rule alone: 37 overflows, round-trip error 0.36 → 0.48).
OMNI_ROOM_TEMPO = 1.15
# Room for a speaker reference plus a line (delivery references) before clipping.
OMNI_REF_MAX_SEC = 20.0
QWEN3_LANGS = {"en": "english", "fr": "french"}
# Fitting translations to the actor's time (`fit_text`). A line whose natural length
# (OmniVoice's own estimate) exceeds its room at the fitting's top tempo is rewritten
# shorter by a translation LLM, given the scene so far; a rewrite is kept only if it
# still means what the actor said (LaBSE against the source).
FIT_LANGS = {"fr": "French", "ar": "Modern Standard Arabic"}
FIT_CONTEXT_LINES = 6
FIT_OPTIONS = 3
# A rewrite may lose at most this much LaBSE similarity to the source, and never
# falls under FIT_MIN_SIMILARITY.
FIT_MAX_DROP = 0.05
FIT_MIN_SIMILARITY = 0.70
LABSE_MODEL = "sentence-transformers/LaBSE"
SPEAKER_MODEL = "microsoft/wavlm-base-plus-sv"
# Gated on Hugging Face: the owner's login must have accepted its terms.
DIARIZATION_MODEL = "pyannote/speaker-diarization-community-1"
SPEAKER_RATE = 16_000
GB = 1 << 30


class Worker:
    """Holds one loaded model per kind (separator, diarizer, speaker embedder, voice,
    LLM), so a dub made window by window does not reload them for every window. A
    different model of a kind replaces the one loaded."""

    def __init__(self) -> None:
        self.models: dict[str, tuple[str, Any]] = {}

    def use(self, kind: str, name: str, load: Callable[[], Any]) -> Any:
        held = self.models.get(kind)
        if held is not None and held[0] == name:
            return held[1]
        if held is not None:
            del self.models[kind]
            self.release()
        model = load()
        self.models[kind] = (name, model)
        return model

    def unload(self) -> None:
        if not self.models:
            return
        self.models.clear()
        self.release()

    @staticmethod
    def release() -> None:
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


# Overlapping prediction windows per sample for Mel-RoFormer (the library's
# default is 8). Measured on a 66 s window of Tears of Steel: 2 is 3.8x faster
# than 8, and its dialogue differs from 8's by 34.6 dB SDR (inaudible).
SEPARATION_OVERLAP = 2


def load_separator(model: str, model_dir: str, out_dir: Path) -> Any:
    from audio_separator.separator import Separator

    sep = Separator(
        log_level=logging.WARNING,
        model_file_dir=model_dir,
        output_dir=str(out_dir),
        output_format="WAV",
        output_single_stem="Vocals",
        mdxc_params={
            "segment_size": 256,
            "override_model_segment_size": False,
            "batch_size": None,
            "overlap": SEPARATION_OVERLAP,
            "pitch_shift": 0,
        },
    )
    sep.load_model(model_filename=model)
    return sep


def separate(worker: Worker, req: dict) -> dict:
    """Split a mix into dialogue and background. Background is the mix minus the
    dialogue, so the two always sum back to the original."""
    import numpy as np
    import soundfile as sf

    model = req["model"]
    out_dir = Path(req["out_dir"])
    out_dir.mkdir(parents=True, exist_ok=True)
    sep = worker.use("separator", model, lambda: load_separator(model, req["model_dir"], out_dir))
    # It writes into its output folder; point it at this request's (as the library
    # does itself for its temporary folders).
    sep.output_dir = str(out_dir)
    if getattr(sep, "model_instance", None) is not None:
        sep.model_instance.output_dir = str(out_dir)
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


def load_speaker() -> Any:
    from transformers import AutoFeatureExtractor, WavLMForXVector

    extractor = AutoFeatureExtractor.from_pretrained(SPEAKER_MODEL)
    model = WavLMForXVector.from_pretrained(SPEAKER_MODEL).eval()
    return extractor, model


def embed(worker: Worker, req: dict) -> dict:
    """One L2-normalised speaker embedding per span of a 16 kHz mono file (WavLM x-vector).
    Spans shorter than `min_sec` get `null`."""
    import numpy as np
    import soundfile as sf
    import torch

    extractor, model = worker.use("speaker", SPEAKER_MODEL, load_speaker)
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


def load_diarization() -> Any:
    import torch
    from pyannote.audio import Pipeline

    pipeline = Pipeline.from_pretrained(DIARIZATION_MODEL)
    if pipeline is None:
        raise RuntimeError(f"could not load {DIARIZATION_MODEL} (terms accepted? logged in?)")
    # 35 s for a 734 s film on MPS against 317 s on CPU (M3 Pro).
    if torch.backends.mps.is_available():
        pipeline.to(torch.device("mps"))
    return pipeline


def diarize(worker: Worker, req: dict) -> dict:
    """Speaker turns of a 16 kHz mono file, as `[start, end, label]`. Uses pyannote's
    exclusive mode (one speaker at a time), which lines up with transcript lines."""
    import soundfile as sf
    import torch

    pipeline = worker.use("diarization", DIARIZATION_MODEL, load_diarization)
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
    elif family == "fish":  # reference audio and its transcript, language from the text
        kwargs.update(
            ref_audio=load_audio(req["ref_audio"], sample_rate=model.sample_rate),
            ref_text=req["ref_text"],
            max_tokens=max_tokens,
        )
    elif family == "omnivoice":  # told the language and the take's length
        natural = natural_sec(req["text"], lang)
        target = float(req.get("target_sec") or natural)
        shortest = OMNI_PACE.get(lang, OMNI_PACE_DEFAULT)[2]
        duration = min(max(target, natural * OMNI_FASTEST), natural * OMNI_SLOWEST)
        room = req.get("room_sec")
        if room is not None:
            duration = min(duration, max(float(room) * OMNI_ROOM_TEMPO, natural * OMNI_FASTEST))
        duration = max(duration, shortest)
        kwargs.update(
            ref_audio=req["ref_audio"],
            ref_text=req["ref_text"],
            language=lang,
            duration_s=duration,
            ref_audio_max_duration_s=OMNI_REF_MAX_SEC,
        )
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
        # A take told its length cannot run away.
        "hit_limit": family != "omnivoice" and seconds >= max_sec - 0.25,
        "accel_peak_mb": round(mx.get_peak_memory() / 1e6, 1),
    }


def natural_sec(text: str, lang: str) -> float:
    """How long `text` takes at a natural film pace: OmniVoice's own estimate (as it
    computes it when given no length), scaled to measured speech."""
    from mlx_audio.tts.models.omnivoice.duration import RuleDurationEstimator

    tokens = RuleDurationEstimator().estimate_duration(text, "Nice to meet you.", 25)
    estimate = max(tokens * 1.15, 10) / TOKENS_PER_SEC["omnivoice"]
    short, long, shortest = OMNI_PACE.get(lang, OMNI_PACE_DEFAULT)
    pace = short if estimate < OMNI_PACE_SPLIT_SEC else long
    return max(estimate * pace, shortest)


def fit_prompt(lang: str, scene: list[tuple[str, str]], source: str, text: str, chars: int) -> str:
    name = FIT_LANGS[lang]
    lines = "\n".join(f"- {s} → {t}" for s, t in scene) or "(start of the film)"
    return (
        f"You adapt film dialogue for {name} dubbing. The dubbed line must be spoken in the "
        f"time the actor takes, so it has to be shorter than this translation.\n\n"
        f"The scene so far (English → {name}):\n{lines}\n\n"
        f"Actor's line: {source}\n"
        f"Current translation: {text}\n\n"
        f"Write {FIT_OPTIONS} shorter {name} versions, from slightly shorter to much shorter, "
        f"the shortest at most {chars} characters. Keep the meaning, names and tone; speak "
        f"naturally, as people do in films; keep the forms of address used in the scene "
        f"(tu/vous, gender agreement). Answer with a JSON array of strings only."
    )


def parse_options(answer: str) -> list[str]:
    start, end = answer.find("["), answer.rfind("]")
    if start < 0 or end <= start:
        return []
    try:
        items = json.loads(answer[start : end + 1])
    except json.JSONDecodeError:
        return []
    return [i.strip() for i in items if isinstance(i, str) and i.strip()]


def fit_text(worker: Worker, req: dict) -> dict:
    """Fit each line's translation to its room. `lines`: [{index, source, text, room}],
    in film order; `text` may be null (the line keeps the original). Returns one entry
    per line with the chosen text and why."""
    from mlx_lm import generate, load
    from sentence_transformers import SentenceTransformer

    lang = req["lang"]
    if lang not in FIT_LANGS:
        raise ValueError(f"no fitting for {lang!r}")
    tempo = float(req.get("tempo", OMNI_ROOM_TEMPO))
    llm, tokenizer = worker.use("llm", req["model"], lambda: load(req["model"]))
    # LaBSE is small (1.8 GB) and only lives for this request.
    labse = SentenceTransformer(req.get("labse", LABSE_MODEL), device="cpu")

    def similarity(source: str, texts: list[str]) -> list[float]:
        vectors = labse.encode([source, *texts], normalize_embeddings=True)
        return [float(vectors[0] @ v) for v in vectors[1:]]

    scene: list[tuple[str, str]] = []
    results = []
    for line in req["lines"]:
        text = line.get("text")
        if not text:
            results.append({"index": line["index"], "text": None, "fit": "untranslated"})
            continue
        source = line["source"]
        budget = float(line["room"]) * tempo
        natural = natural_sec(text, lang)
        result = {"index": line["index"], "text": text, "natural": round(natural, 2), "budget": round(budget, 2)}
        if natural <= budget:
            result["fit"] = "fits"
        else:
            chars = max(4, int(len(text) * budget / natural))
            prompt = tokenizer.apply_chat_template(
                [{"role": "user", "content": fit_prompt(lang, scene[-FIT_CONTEXT_LINES:], source, text, chars)}],
                add_generation_prompt=True,
                tokenize=False,
            )
            options = parse_options(generate(llm, tokenizer, prompt=prompt, max_tokens=300, verbose=False))
            sims = similarity(source, [text, *options])
            floor = max(FIT_MIN_SIMILARITY, sims[0] - FIT_MAX_DROP)
            kept = [(o, s, natural_sec(o, lang)) for o, s in zip(options, sims[1:]) if s >= floor]
            fitting = [k for k in kept if k[2] <= budget]
            # The longest version that fits, else the shortest faithful one if shorter.
            pick = max(fitting, key=lambda k: k[2]) if fitting else min(kept, key=lambda k: k[2], default=None)
            result.update(options=options, similarity=round(sims[0], 3))
            if pick and pick[2] < natural:
                result.update(text=pick[0], fit="shortened" if pick in fitting else "shorter",
                              natural_after=round(pick[2], 2), similarity_after=round(pick[1], 3))
            else:
                result["fit"] = "kept"
        scene.append((source, result["text"]))
        results.append(result)
    return {"lines": results}


def unload(worker: Worker, _req: dict) -> dict:
    worker.unload()
    return {}


def warm(worker: Worker, req: dict) -> dict:
    """Load the models a dub window starts with, so the first window after the user
    shows intent does not pay for loading them (ADR 0014's warm-up on intent).
    Returns the seconds each load took; a model already loaded takes none."""
    timings: dict[str, float] = {}

    def timed(kind: str, name: str, load: Callable[[], Any]) -> None:
        started = time.monotonic()
        worker.use(kind, name, load)
        timings[kind] = round(time.monotonic() - started, 3)

    sep = req.get("separator")
    if sep:
        scratch = Path(req.get("scratch_dir") or os.environ.get("TMPDIR", "/tmp"))
        timed("separator", sep["model"], lambda: load_separator(sep["model"], sep["model_dir"], scratch))
    if req.get("diarization"):
        timed("diarization", DIARIZATION_MODEL, load_diarization)
    if req.get("speaker"):
        timed("speaker", SPEAKER_MODEL, load_speaker)
    tts = req.get("tts")
    if tts:
        timed("tts", tts["model"], lambda: load_tts(tts["model"], float(tts.get("cache_limit_gb", 1.0))))
    return {"loaded": timings}


def check(_worker: Worker, req: dict) -> dict:
    """What an install is missing: each pinned model file and the separator's files,
    looked up without the network. Imports the libraries a dub needs, so a broken
    environment fails here rather than in the first window."""
    import audio_separator.separator  # noqa: F401
    import huggingface_hub
    import mlx_audio  # noqa: F401
    import pyannote.audio  # noqa: F401
    import transformers  # noqa: F401

    missing: list[str] = []
    for model in req.get("models", []):
        for file in model["files"]:
            try:
                huggingface_hub.hf_hub_download(
                    model["repo"], file["path"], revision=model["revision"], local_files_only=True
                )
            except Exception:  # not in the cache (or its revision is not)
                missing.append(f"{model['repo']}/{file['path']}")
    sep_dir = Path(req["separator_dir"])
    for file in req.get("separator_files", []):
        path = sep_dir / file["path"]
        if not path.is_file() or path.stat().st_size != file["size"]:
            missing.append(f"separator/{file['path']}")
    return {"missing": missing, "python": sys.version.split()[0]}


def fetch(_worker: Worker, req: dict) -> dict:
    """Download one model at its pinned revision into the Hugging Face cache, only the
    files the dub loads. The cache's `main` ref is pointed at that revision, so the
    worker finds it by name with the network off. A gated model the login has no
    access to fails with `gated:` and its page."""
    import huggingface_hub
    from huggingface_hub.errors import GatedRepoError, RepositoryNotFoundError

    repo, revision = req["repo"], req["revision"]
    try:
        folder = huggingface_hub.snapshot_download(
            repo, revision=revision, allow_patterns=[f["path"] for f in req["files"]]
        )
    except (GatedRepoError, RepositoryNotFoundError) as error:
        if req.get("gated"):
            raise RuntimeError(f"gated: https://huggingface.co/{repo}") from error
        raise
    refs = Path(folder).parent.parent / "refs"
    refs.mkdir(exist_ok=True)
    (refs / "main").write_text(revision)
    return {"folder": folder}


def fetch_separator(_worker: Worker, req: dict) -> dict:
    """Download the separator's model files with the library's own downloader (it
    knows where each checkpoint is published). The app checks their SHA-256."""
    from audio_separator.separator import Separator

    sep = Separator(log_level=logging.WARNING, model_file_dir=req["model_dir"], info_only=True)
    sep.download_model_files(req["model"])
    return {}


OPS: dict[str, Callable[[Worker, dict], dict]] = {
    "separate": separate,
    "embed": embed,
    "diarize": diarize,
    "synthesize": synthesize,
    "fit_text": fit_text,
    "unload": unload,
    "warm": warm,
    "check": check,
    "fetch": fetch,
    "fetch_separator": fetch_separator,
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
