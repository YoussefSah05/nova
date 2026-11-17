"""Score an offline dub (D1) line by line, from the mixed track as it will be heard.

    python -m dub_bench.dub_score --run <nova-dub-offline --out folder> [--lang fr]

For each dubbed line of each track in `report.json`, it cuts the line from
`dub-<lang>.wav` (background, efforts and the dub together) and measures:
- intelligibility: Whisper round trip against the text the line was asked to say
  (WER for en/fr, CER for ar, as in the E0 bake-off);
- speaker similarity: WavLM-SV cosine between the dubbed line and the voice
  reference it was cloned from (cross-lingual, so lower than same-language
  figures).
Writes `<run>/score-<lang>.json` and prints a summary.
"""

from __future__ import annotations

import argparse
import json
import statistics
from pathlib import Path

import numpy as np
import soundfile as sf
import soxr

from dub_bench import metrics

PAD_SEC = 0.15


def clip16k(audio: np.ndarray, rate: int, start: float, end: float) -> np.ndarray:
    piece = audio[max(0, int((start - PAD_SEC) * rate)) : int((end + PAD_SEC) * rate)]
    return soxr.resample(piece, rate, metrics.RATE) if rate != metrics.RATE else piece


def score_track(run: Path, track: dict) -> dict:
    lang = track["lang"]
    audio, rate = sf.read(run / f"dub-{lang}.wav", dtype="float32", always_2d=True)
    audio = audio.mean(axis=1)
    refs: dict[int, np.ndarray] = {}
    tmp = run / f"score-{lang}-clip.wav"
    lines = []
    for d in track["detail"]:
        if d.get("fit") is None:
            continue
        clip = clip16k(audio, rate, d["start"], d["start"] + d["speech_sec"])
        sf.write(tmp, clip, metrics.RATE)
        hyp = metrics.transcribe(tmp, lang)
        speaker = d["speaker"]
        if speaker not in refs:
            refs[speaker] = metrics.load16k(run / "references" / f"speaker-{speaker}.wav")
        lines.append(
            {
                "index": d["index"],
                "speaker": speaker,
                "fit": d["fit"]["kind"],
                "text": d["text"],
                "hyp": hyp,
                "err": round(metrics.error_rate(d["text"], hyp, lang), 4),
                "sim": round(metrics.similarity(clip, refs[speaker]), 4),
            }
        )
    tmp.unlink(missing_ok=True)
    errs = [line["err"] for line in lines]
    sims = [line["sim"] for line in lines]
    return {
        "lang": lang,
        "metric": "cer" if lang == "ar" else "wer",
        "lines": len(lines),
        "err_mean": round(statistics.fmean(errs), 4) if errs else None,
        "err_median": round(statistics.median(errs), 4) if errs else None,
        "share_err_under_0.3": round(sum(e < 0.3 for e in errs) / len(errs), 3) if errs else None,
        "sim_mean": round(statistics.fmean(sims), 4) if sims else None,
        "detail": lines,
    }


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--run", type=Path, required=True)
    p.add_argument("--lang", default="")
    ns = p.parse_args()
    report = json.loads((ns.run / "report.json").read_text(encoding="utf-8"))
    for track in report["tracks"]:
        if ns.lang and track["lang"] != ns.lang:
            continue
        score = score_track(ns.run, track)
        out = ns.run / f"score-{track['lang']}.json"
        out.write_text(json.dumps(score, ensure_ascii=False, indent=1), encoding="utf-8")
        summary = {k: v for k, v in score.items() if k != "detail"}
        print(json.dumps(summary, ensure_ascii=False))


if __name__ == "__main__":
    main()
