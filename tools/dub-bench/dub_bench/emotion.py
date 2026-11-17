"""Emotion transfer on real film lines: which voice reference carries the actor's delivery.

    python -m dub_bench.emotion generate --run <nova-dub-offline --out folder> --out <dir> \
        --python <dub-worker python> --worker <worker.py> [--refs speaker,line,combined]
    python -m dub_bench.emotion score --out <dir>

`generate` takes the dubbed lines of an offline run (slot >= 1.5 s, dubbed in every track),
cuts each line's original audio from the separated dialogue, and has the dub worker say the
run's own translation with one of three references:
- `speaker`: the speaker's reference clip, as the D1 pipeline does;
- `line`: the line's own original audio (its delivery, but only a second or two of voice);
- `combined`: the speaker reference, 0.3 s of silence, then the line's audio.

`score` measures arousal, dominance and valence (audEERING wav2vec2 MSP-Podcast regressor)
of every dub and of the original line, and reports how well the dub follows the original
across lines (Pearson r, mean absolute difference), plus round-trip error and speaker
similarity to the speaker reference. Embedding cosine (emotion2vec) is not used: it does
not track human judgments of emotional similarity (arXiv 2604.26347).
"""

from __future__ import annotations

import argparse
import json
import subprocess
from pathlib import Path

import numpy as np
import soundfile as sf
import soxr

from dub_bench import metrics

EMOTION_MODEL = "audeering/wav2vec2-large-robust-12-ft-emotion-msp-dim"
MIN_SLOT_SEC = 1.5
GAP_SEC = 0.3


def select_lines(run: Path, out: Path) -> list[dict]:
    report = json.loads((run / "report.json").read_text(encoding="utf-8"))
    references = {r["speaker"]: r for r in report["prepare"]["references"]}
    tracks = {t["lang"]: {d["index"]: d for d in t["detail"]} for t in report["tracks"]}
    first = next(iter(tracks.values()))
    dialogue, rate = sf.read(run / "stems" / "dialogue.wav", dtype="float32", always_2d=True)
    dialogue = dialogue.mean(axis=1)
    (out / "line").mkdir(parents=True, exist_ok=True)
    lines = []
    for index, d in sorted(first.items()):
        if d["slot_sec"] < MIN_SLOT_SEC or d["speaker"] not in references:
            continue
        if not all(index in t and t[index]["fit"] for t in tracks.values()):
            continue
        start, end = int(d["start"] * rate), int((d["start"] + d["slot_sec"]) * rate)
        line_ref = out / "line" / f"{index}.wav"
        sf.write(line_ref, dialogue[start:end], rate, subtype="FLOAT")
        lines.append(
            {
                "index": index,
                "speaker": d["speaker"],
                "slot": d["slot_sec"],
                "source": d["source"],
                "line_ref": str(line_ref),
                "speaker_ref": str(run / "references" / f"speaker-{d['speaker']}.wav"),
                "speaker_text": references[d["speaker"]]["text"],
                "texts": {lang: t[index]["text"] for lang, t in tracks.items()},
            }
        )
    (out / "lines.json").write_text(json.dumps(lines, ensure_ascii=False, indent=1), encoding="utf-8")
    return lines


def combined_reference(line: dict, out: Path) -> str:
    voice, rate = sf.read(line["speaker_ref"], dtype="float32", always_2d=True)
    own, own_rate = sf.read(line["line_ref"], dtype="float32", always_2d=True)
    own = own.mean(axis=1)
    if own_rate != rate:
        own = soxr.resample(own, own_rate, rate)
    path = out / "combined" / f"{line['index']}.wav"
    path.parent.mkdir(parents=True, exist_ok=True)
    gap = np.zeros(int(GAP_SEC * rate), dtype=np.float32)
    sf.write(path, np.concatenate([voice.mean(axis=1), gap, own]), rate, subtype="FLOAT")
    return str(path)


def reference(line: dict, kind: str, out: Path) -> tuple[str, str]:
    if kind == "speaker":
        return line["speaker_ref"], line["speaker_text"]
    if kind == "line":
        return line["line_ref"], line["source"]
    return combined_reference(line, out), f"{line['speaker_text']} {line['source']}"


def generate(ns: argparse.Namespace) -> None:
    report = json.loads((ns.run / "report.json").read_text(encoding="utf-8"))
    routes = {t["lang"]: t["route"] for t in report["tracks"]}
    lines = select_lines(ns.run, ns.out)
    worker = subprocess.Popen(
        [str(ns.python), str(ns.worker)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True
    )
    assert worker.stdout is not None and worker.stdin is not None
    if not json.loads(worker.stdout.readline()).get("ready"):
        raise SystemExit("the dub worker did not start")
    request_id = 0

    def ask(message: dict) -> dict:
        nonlocal request_id
        request_id += 1
        worker.stdin.write(json.dumps({"id": request_id, **message}) + "\n")
        worker.stdin.flush()
        return json.loads(worker.stdout.readline())

    for lang, route in routes.items():
        for kind in ns.refs.split(","):
            folder = ns.out / f"{lang}-{route['family']}-{kind}"
            folder.mkdir(parents=True, exist_ok=True)
            for line in lines:
                ref_audio, ref_text = reference(line, kind, ns.out)
                answer = ask(
                    {
                        "op": "synthesize",
                        "family": route["family"],
                        "model": route["model"],
                        "lang": lang,
                        "text": line["texts"][lang],
                        "ref_audio": ref_audio,
                        "ref_text": ref_text,
                        "max_sec": max(2.5, 2.4 * line["slot"]),
                        "seed": 7,
                        "out": str(folder / f"{line['index']}.wav"),
                    }
                )
                print(lang, kind, line["index"], answer.get("ok"), answer.get("seconds"),
                      answer.get("synth_sec"), answer.get("error") or "", flush=True)
        ask({"op": "unload"})
    ask({"op": "shutdown"})
    worker.wait(60)


class EmotionScorer:
    """Arousal, dominance, valence in [0, 1] for 16 kHz mono audio."""

    def __init__(self) -> None:
        import torch
        from torch import nn
        from transformers import Wav2Vec2Processor
        from transformers.models.wav2vec2.modeling_wav2vec2 import (
            Wav2Vec2Model,
            Wav2Vec2PreTrainedModel,
        )

        class Head(nn.Module):
            def __init__(self, config) -> None:
                super().__init__()
                self.dense = nn.Linear(config.hidden_size, config.hidden_size)
                self.dropout = nn.Dropout(0.0)
                self.out_proj = nn.Linear(config.hidden_size, config.num_labels)

            def forward(self, x):
                return self.out_proj(self.dropout(torch.tanh(self.dense(self.dropout(x)))))

        class EmotionModel(Wav2Vec2PreTrainedModel):
            def __init__(self, config) -> None:
                super().__init__(config)
                self.wav2vec2 = Wav2Vec2Model(config)
                self.classifier = Head(config)
                self.post_init()

            def forward(self, x):
                return self.classifier(self.wav2vec2(x)[0].mean(dim=1))

        self.torch = torch
        self.processor = Wav2Vec2Processor.from_pretrained(EMOTION_MODEL)
        self.model = EmotionModel.from_pretrained(EMOTION_MODEL).eval()

    def __call__(self, audio: np.ndarray) -> np.ndarray:
        values = self.processor(audio, sampling_rate=metrics.RATE)["input_values"][0]
        with self.torch.no_grad():
            return self.model(self.torch.from_numpy(values)[None]).numpy()[0]


def score(ns: argparse.Namespace) -> None:
    lines = json.loads((ns.out / "lines.json").read_text(encoding="utf-8"))
    emotion = EmotionScorer()
    original = {line["index"]: emotion(metrics.load16k(line["line_ref"])) for line in lines}
    voices: dict[int, np.ndarray] = {}
    tmp = ns.out / "score-clip.wav"
    results = {}
    for folder in sorted(p for p in ns.out.iterdir() if p.is_dir() and p.name.count("-") == 2):
        lang = folder.name.split("-")[0]
        rows = []
        for line in lines:
            path = folder / f"{line['index']}.wav"
            if not path.exists():
                continue
            audio = metrics.load16k(path)
            if line["speaker"] not in voices:
                voices[line["speaker"]] = metrics.load16k(line["speaker_ref"])
            sf.write(tmp, audio, metrics.RATE)
            hyp = metrics.transcribe(tmp, lang)
            rows.append(
                {
                    "index": line["index"],
                    "slot": line["slot"],
                    "avd": emotion(audio).tolist(),
                    "original": original[line["index"]].tolist(),
                    "err": metrics.error_rate(line["texts"][lang], hyp, lang),
                    "sim": metrics.similarity(audio, voices[line["speaker"]]),
                }
            )
        results[folder.name] = {"summary": summarize(rows), "rows": rows}
        print(folder.name, json.dumps(results[folder.name]["summary"]), flush=True)
    tmp.unlink(missing_ok=True)
    (ns.out / "score.json").write_text(json.dumps(results, indent=1), encoding="utf-8")


def summarize(rows: list[dict]) -> dict:
    dub = np.array([r["avd"] for r in rows])
    original = np.array([r["original"] for r in rows])
    summary: dict = {"lines": len(rows)}
    for k, name in enumerate(("arousal", "dominance", "valence")):
        summary[f"{name}_r"] = round(float(np.corrcoef(dub[:, k], original[:, k])[0, 1]), 3)
        summary[f"{name}_mae"] = round(float(np.abs(dub[:, k] - original[:, k]).mean()), 3)
    summary["err_mean"] = round(float(np.mean([r["err"] for r in rows])), 3)
    summary["sim_mean"] = round(float(np.mean([r["sim"] for r in rows])), 3)
    return summary


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="command", required=True)
    g = sub.add_parser("generate")
    g.add_argument("--run", type=Path, required=True)
    g.add_argument("--out", type=Path, required=True)
    g.add_argument("--python", type=Path, required=True)
    g.add_argument("--worker", type=Path, required=True)
    g.add_argument("--refs", default="speaker,line,combined")
    s = sub.add_parser("score")
    s.add_argument("--out", type=Path, required=True)
    ns = p.parse_args()
    generate(ns) if ns.command == "generate" else score(ns)


if __name__ == "__main__":
    main()
