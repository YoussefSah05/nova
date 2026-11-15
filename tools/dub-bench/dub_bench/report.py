"""Summarise scored runs: one row per candidate and direction, plus the human
row (the real target-language recording of each sentence, another speaker).

    python -m dub_bench.report --jobs jobs.jsonl --run <dir> [--run <dir> ...]
"""

from __future__ import annotations

import argparse
import json
import statistics as st
from pathlib import Path

from .metrics import score_human, score_run


def _p(values: list[float], q: float) -> float | None:
    if not values:
        return None
    values = sorted(values)
    return values[min(len(values) - 1, max(0, round(q / 100 * len(values) + 0.5) - 1))]


def summarise(label: str, scores: list[dict], results: dict[str, dict], meta: dict) -> list[dict]:
    rows = []
    for direction in sorted({s["direction"] for s in scores} | {r["direction"] for r in results.values()}):
        s = [x for x in scores if x["direction"] == direction]
        r = [x for x in results.values() if x["direction"] == direction]
        skipped = {x.get("skipped") for x in r if x.get("skipped")}
        ratios = [x["dur_ratio"] for x in s if x["dur_ratio"]]
        rtf = [x["rtf"] for x in r if x.get("rtf")]
        first = [x["first_audio_sec"] for x in r if x.get("first_audio_sec") is not None]
        rows.append(
            {
                "candidate": label,
                "direction": direction,
                "lines": len(s),
                "failed": sum(1 for x in r if not x.get("ok") and not x.get("skipped")),
                "runaway": sum(1 for x in s if x.get("runaway")),
                "skipped": next(iter(skipped)) if skipped else None,
                "sim": round(st.mean(x["sim"] for x in s), 3) if s else None,
                "err": round(st.mean(x["err"] for x in s), 3) if s else None,
                "dur_ratio_p50": round(st.median(ratios), 2) if ratios else None,
                "within_10pct": round(sum(0.9 <= x <= 1.1 for x in ratios) / len(ratios), 2)
                if ratios
                else None,
                "rtf_p50": round(st.median(rtf), 2) if rtf else None,
                "first_audio_p50": round(st.median(first), 2) if first else None,
                "first_audio_p95": round(_p(first, 95), 2) if first else None,
                "load_sec": meta.get("load_sec"),
                "peak_rss_mb": meta.get("peak_rss_mb"),
                "accel_peak_mb": meta.get("accel_peak_mb"),
            }
        )
    return rows


def markdown(rows: list[dict]) -> str:
    cols = [
        ("candidate", "Candidate"),
        ("direction", "Dir"),
        ("lines", "N"),
        ("runaway", "Runaway"),
        ("sim", "SIM"),
        ("err", "WER/CER"),
        ("dur_ratio_p50", "Dur/slot p50"),
        ("within_10pct", "±10%"),
        ("rtf_p50", "RTF p50"),
        ("first_audio_p50", "First audio p50"),
        ("accel_peak_mb", "Peak GPU MB"),
    ]
    out = ["| " + " | ".join(c[1] for c in cols) + " |", "|" + "---|" * len(cols)]
    for r in rows:
        if r.get("skipped") and not r["lines"]:
            cells = [r["candidate"], r["direction"], "—", f"not supported ({r['skipped']})"] + [""] * (len(cols) - 4)
        else:
            cells = ["—" if r.get(k) is None else str(r[k]) for k, _ in cols]
        out.append("| " + " | ".join(cells) + " |")
    return "\n".join(out)


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--jobs", type=Path, required=True)
    p.add_argument("--run", type=Path, action="append", default=[])
    p.add_argument("--json", type=Path, help="also write the rows as JSON")
    args = p.parse_args()
    jobs = [json.loads(l) for l in args.jobs.read_text(encoding="utf-8").splitlines()]
    rows = summarise("human (other speaker)", score_human(jobs, args.jobs.parent), {}, {})
    for run in args.run:
        meta = json.loads((run / "meta.json").read_text())
        results = {
            r["id"]: r
            for r in map(json.loads, (run / "results.jsonl").read_text(encoding="utf-8").splitlines())
        }
        label = meta["model"].split("/")[-1] + "".join(
            f" {k}={v}" for k, v in meta["options"].items() if k != "family"
        )
        rows += summarise(label, score_run(jobs, run), results, meta)
    print(markdown(rows))
    if args.json:
        args.json.write_text(json.dumps(rows, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
