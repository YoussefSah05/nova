"""Whole-title transcript for the offline dub (D1) when the app has not captioned all of it.

    python -m dub_bench.transcribe --audio dialogue-16k.wav --out segments.json [--lang en]

Runs mlx-whisper large-v3-turbo with word timestamps and writes
`{"language": ..., "model": ..., "segments": [{"start", "end", "text"}]}`, the input
`nova-dub-offline --segments` takes. Segment bounds are tightened to their first and
last word, as the app's aligner does for captions.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

MODEL = "mlx-community/whisper-large-v3-turbo"


def transcribe(audio: str, lang: str | None) -> dict:
    import mlx_whisper

    result = mlx_whisper.transcribe(
        audio,
        path_or_hf_repo=MODEL,
        language=lang,
        word_timestamps=True,
        condition_on_previous_text=False,
    )
    segments = []
    for seg in result["segments"]:
        text = seg["text"].strip()
        words = seg.get("words") or []
        if not text:
            continue
        start = words[0]["start"] if words else seg["start"]
        end = words[-1]["end"] if words else seg["end"]
        segments.append({"start": round(start, 3), "end": round(end, 3), "text": text})
    return {"language": result.get("language", lang), "model": MODEL, "segments": segments}


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--audio", required=True)
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--lang", default=None)
    ns = p.parse_args()
    out = transcribe(ns.audio, ns.lang)
    ns.out.write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"{len(out['segments'])} segments, language {out['language']}")


if __name__ == "__main__":
    main()
