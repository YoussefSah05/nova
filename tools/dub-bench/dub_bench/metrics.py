"""Scores for synthesised lines: speaker similarity, round-trip WER/CER and
duration fit. Per-job scores are cached next to the audio (`scores.jsonl`),
so a report can be rebuilt without re-running the models."""

from __future__ import annotations

import argparse
import json
import re
import unicodedata
from functools import cache
from pathlib import Path

import jiwer
import numpy as np
import soundfile as sf
import soxr

SV_MODEL = "microsoft/wavlm-base-plus-sv"
ASR_MODEL = "mlx-community/whisper-large-v3-turbo"
RATE = 16_000
# Speech starts/ends where the 20 ms RMS first/last exceeds this far below
# the clip's peak frame.
TRIM_DB = 40.0

_HARAKAT = re.compile("[ً-ْٰـ]")


def normalize(text: str, lang: str) -> str:
    text = unicodedata.normalize("NFKC", text).lower()
    if lang == "ar":
        text = _HARAKAT.sub("", text)
        text = re.sub("[أإآ]", "ا", text).replace("ى", "ي").replace("ة", "ه")
    text = "".join(" " if unicodedata.category(c)[0] in "PS" else c for c in text)
    return " ".join(text.split())


def load16k(path: str | Path) -> np.ndarray:
    audio, rate = sf.read(path, dtype="float32", always_2d=True)
    audio = audio.mean(axis=1)
    return soxr.resample(audio, rate, RATE) if rate != RATE else audio


def speech_span_sec(audio: np.ndarray, rate: int = RATE) -> float:
    """Duration from first to last frame with sound (leading/trailing
    silence a model pads with does not count against the slot)."""
    hop = rate // 50
    frames = len(audio) // hop
    if frames == 0:
        return 0.0
    rms = np.sqrt((audio[: frames * hop].reshape(frames, hop) ** 2).mean(axis=1) + 1e-12)
    loud = np.flatnonzero(20 * np.log10(rms / rms.max()) > -TRIM_DB)
    return 0.0 if loud.size == 0 else (loud[-1] - loud[0] + 1) * hop / rate


@cache
def _sv():
    import torch
    from transformers import AutoFeatureExtractor, WavLMForXVector

    torch.set_grad_enabled(False)
    return AutoFeatureExtractor.from_pretrained(SV_MODEL), WavLMForXVector.from_pretrained(SV_MODEL).eval()


def embedding(audio: np.ndarray) -> np.ndarray:
    import torch

    extractor, model = _sv()
    inputs = extractor(audio, sampling_rate=RATE, return_tensors="pt")
    emb = model(**inputs).embeddings[0]
    return torch.nn.functional.normalize(emb, dim=-1).numpy()


def similarity(a: np.ndarray, b: np.ndarray) -> float:
    return float(np.dot(embedding(a), embedding(b)))


def transcribe(path: str | Path, lang: str) -> str:
    import mlx_whisper

    out = mlx_whisper.transcribe(
        str(path), path_or_hf_repo=ASR_MODEL, language=lang, condition_on_previous_text=False
    )
    return out["text"].strip()


def error_rate(reference: str, hypothesis: str, lang: str) -> float:
    ref, hyp = normalize(reference, lang), normalize(hypothesis, lang)
    if not ref:
        return 0.0 if not hyp else 1.0
    # Arabic: character error rate (word segmentation and clitics make WER
    # swing on spelling alone); en/fr: word error rate.
    return jiwer.cer(ref, hyp) if lang == "ar" else jiwer.wer(ref, hyp)


# A line longer than this many times its slot is a runaway generation (the
# model never emitted its stop token); it counts as a failed line.
RUNAWAY_RATIO = 4.0
# Speaker embeddings use at most this much audio: whole runaway clips do not
# fit in memory, and similarity does not need more.
SIM_MAX_SEC = 30.0


def score_line(job: dict, wav: Path) -> dict:
    audio = load16k(wav)
    runaway = bool(job["slot_sec"]) and len(audio) / RATE > RUNAWAY_RATIO * job["slot_sec"]
    hyp = "" if runaway else transcribe(wav, job["tgt_lang"])
    span = speech_span_sec(audio)
    return {
        "id": job["id"],
        "direction": job["direction"],
        "runaway": runaway,
        "sim": round(similarity(audio[: int(SIM_MAX_SEC * RATE)], load16k(job["ref_audio"])), 4),
        "err": round(error_rate(job["text"], hyp, job["tgt_lang"]), 4),
        "hyp": hyp,
        "speech_sec": round(span, 3),
        "dur_ratio": round(span / job["slot_sec"], 4) if job["slot_sec"] else None,
    }


def score_run(jobs: list[dict], run: Path) -> list[dict]:
    """Score every successful line of an adapter run (cached)."""
    cache_path = run / "scores.jsonl"
    done = {}
    if cache_path.exists():
        for line in cache_path.read_text(encoding="utf-8").splitlines():
            row = json.loads(line)
            done[row["id"]] = row
    by_id = {j["id"]: j for j in jobs}
    results = [json.loads(l) for l in (run / "results.jsonl").read_text(encoding="utf-8").splitlines()]
    with open(cache_path, "a", encoding="utf-8") as f:
        for r in results:
            if not r.get("ok") or r["id"] in done:
                continue
            row = score_line(by_id[r["id"]], run / f"{r['id']}.wav")
            done[r["id"]] = row
            f.write(json.dumps(row, ensure_ascii=False) + "\n")
            f.flush()
    return [done[r["id"]] for r in results if r["id"] in done]


def score_human(jobs: list[dict], out: Path) -> list[dict]:
    """The human row: the real recording of each sentence in the target
    language (another speaker), scored the same way."""
    cache_path = out / "human-scores.jsonl"
    done = {}
    if cache_path.exists():
        for line in cache_path.read_text(encoding="utf-8").splitlines():
            row = json.loads(line)
            done[row["id"]] = row
    with open(cache_path, "a", encoding="utf-8") as f:
        for job in jobs:
            if job["id"] in done:
                continue
            row = score_line(job, Path(job["human_audio"]))
            done[job["id"]] = row
            f.write(json.dumps(row, ensure_ascii=False) + "\n")
            f.flush()
    return [done[j["id"]] for j in jobs]


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--jobs", type=Path, required=True)
    p.add_argument("--run", type=Path, help="adapter output directory")
    p.add_argument("--human", action="store_true", help="score the human recordings")
    args = p.parse_args()
    jobs = [json.loads(l) for l in args.jobs.read_text(encoding="utf-8").splitlines()]
    if args.human:
        rows = score_human(jobs, args.jobs.parent)
    else:
        rows = score_run(jobs, args.run)
    print(f"{len(rows)} lines scored")


if __name__ == "__main__":
    main()
