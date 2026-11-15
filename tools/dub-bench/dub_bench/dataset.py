"""Gold-parallel dubbing jobs from FLEURS.

FLEURS recordings carry the FLORES sentence number as the prefix of their id
(`1980-12741024238657315067.wav`), so the same sentence can be found in every
language. A job for `src -> tgt` asks a voice model to say the gold `tgt`
sentence in the voice of the `src` recording, within the `src` clip's length:
voice scores are then free of translation errors.
"""

from __future__ import annotations

import argparse
import json
import random
from pathlib import Path

import numpy as np
import soundfile as sf
import soxr

LANGS = {"en": "en_us", "fr": "fr_fr", "ar": "ar_eg"}
DIRECTIONS = ["en-fr", "en-ar", "fr-en", "ar-en", "fr-ar"]
REF_RATE = 16_000


def load_manifest(fleurs: Path, lang: str) -> dict[str, dict]:
    """Sentence number -> first recording of it."""
    by_sentence: dict[str, dict] = {}
    with open(fleurs / LANGS[lang] / "manifest.jsonl", encoding="utf-8") as f:
        for line in f:
            row = json.loads(line)
            by_sentence.setdefault(row["id"].split("-")[0], row)
    return by_sentence


def write_pcm16(src: Path, dst: Path) -> float:
    """Mono 16 kHz PCM16 copy (any reader can take it); returns seconds."""
    audio, rate = sf.read(src, dtype="float32", always_2d=True)
    audio = audio.mean(axis=1)
    if rate != REF_RATE:
        audio = soxr.resample(audio, rate, REF_RATE)
    dst.parent.mkdir(parents=True, exist_ok=True)
    sf.write(dst, np.clip(audio, -1.0, 1.0), REF_RATE, subtype="PCM_16")
    return len(audio) / REF_RATE


def build(fleurs: Path, out: Path, per_direction: int, seed: int) -> list[dict]:
    manifests = {lang: load_manifest(fleurs, lang) for lang in LANGS}
    common = sorted(set.intersection(*(set(m) for m in manifests.values())))
    sentences = random.Random(seed).sample(common, min(per_direction, len(common)))
    jobs = []
    for direction in DIRECTIONS:
        src, tgt = direction.split("-")
        for sentence in sentences:
            src_row, tgt_row = manifests[src][sentence], manifests[tgt][sentence]
            ref = out / "audio" / f"{src}-{sentence}.wav"
            human = out / "audio" / f"{tgt}-{sentence}.wav"
            slot = write_pcm16(fleurs / LANGS[src] / src_row["audio"], ref)
            write_pcm16(fleurs / LANGS[tgt] / tgt_row["audio"], human)
            jobs.append(
                {
                    "id": f"{direction}-{sentence}",
                    "direction": direction,
                    "src_lang": src,
                    "tgt_lang": tgt,
                    "text": tgt_row["text"],
                    "ref_audio": str(ref),
                    "ref_text": src_row["text"],
                    "slot_sec": round(slot, 3),
                    # The same sentence spoken by a person in `tgt` (another
                    # speaker): the human row of the report.
                    "human_audio": str(human),
                }
            )
    return jobs


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--fleurs", type=Path, required=True)
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--per-direction", type=int, default=40)
    p.add_argument("--seed", type=int, default=7)
    args = p.parse_args()
    jobs = build(args.fleurs, args.out, args.per_direction, args.seed)
    with open(args.out / "jobs.jsonl", "w", encoding="utf-8") as f:
        for job in jobs:
            f.write(json.dumps(job, ensure_ascii=False) + "\n")
    print(f"{len(jobs)} jobs -> {args.out / 'jobs.jsonl'}")


if __name__ == "__main__":
    main()
