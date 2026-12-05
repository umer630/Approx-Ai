"""Build a decontaminated copy of a dataset's eval/test splits. The originals and the train split are never modified.

A held-out record is removed when it overlaps the training split:
  * exact:  its first user prompt (NFKC, lower-cased, whitespace collapsed, edge punctuation stripped) equals a train prompt;
  * answer: its first assistant answer equals a train answer (normalised the same way);
  * near:   >= 50 % of the word 8-grams of its first prompt occur in train prompts (prompts with >= 8 words only).
Test records that share a prompt with the kept eval records are removed too, so eval and test stay disjoint.

    python training/tools/decontaminate_eval.py --model nick-4.8            # writes datasets/dist/nick-4.8-clean-eval/
Only counts are reported; no quality score or review state is invented or changed.
"""
from __future__ import annotations

import argparse
import collections
import gzip
import hashlib
import json
import re
import unicodedata
from datetime import datetime, timezone
from pathlib import Path

TRAINING = Path(__file__).resolve().parents[1]
N = 8


def norm(s: str) -> str:
    s = re.sub(r"\s+", " ", unicodedata.normalize("NFKC", s).lower()).strip()
    return re.sub(r"^[\W_]+|[\W_]+$", "", s)


def first(r: dict, role: str) -> str:
    return norm(next((m["content"] for m in r["messages"] if m["role"] == role), ""))


def grams(s: str) -> set[int]:
    w = s.split()
    return {hash(" ".join(w[i:i + N])) for i in range(len(w) - N + 1)}


def load(p: Path) -> list[dict]:
    with gzip.open(p, "rt", encoding="utf-8") as f:
        return [json.loads(l) for l in f if l.strip()]


def sha(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", default="nick-4.8")
    ap.add_argument("--near-threshold", type=float, default=0.5)
    a = ap.parse_args()
    src = TRAINING / "datasets/dist" / a.model
    dst = TRAINING / "datasets/dist" / f"{a.model}-clean-eval"
    dst.mkdir(parents=True, exist_ok=True)
    man = json.loads((src / "manifest.json").read_text())
    train, ev, te = (load(src / f"{s}.000.jsonl.gz") for s in ("train", "eval", "test"))
    tp = {first(r, "user") for r in train}
    ta = {first(r, "assistant") for r in train}
    tg: set[int] = set()
    for p in tp:
        tg |= grams(p)

    def reason(r: dict, extra: set[str] = frozenset()) -> str | None:
        p = first(r, "user")
        if p in tp:
            return "exact_prompt_in_train"
        if first(r, "assistant") in ta:
            return "answer_in_train"
        g = grams(p)
        if g and len(g & tg) / len(g) >= a.near_threshold:
            return "near_duplicate_prompt_in_train"
        if p in extra:
            return "prompt_in_clean_eval"
        return None

    out, report = {}, {}
    kept_eval_prompts: set[str] = set()
    for name, rows in (("eval", ev), ("test", te)):
        reasons, kept = collections.Counter(), []
        removed_by_source = collections.Counter()
        for r in rows:
            why = reason(r, kept_eval_prompts if name == "test" else frozenset())
            if why:
                reasons[why] += 1
                removed_by_source[r["source"]] += 1
            else:
                kept.append(r)
        if name == "eval":
            kept_eval_prompts = {first(r, "user") for r in kept}
        body = "".join(json.dumps(r, ensure_ascii=False) + "\n" for r in kept).encode()
        (dst / f"{name}.jsonl").write_bytes(body)
        out[f"{name}.jsonl"] = {"records": len(kept), "sha256": sha(body)}
        report[name] = {"original": len(rows), "kept": len(kept), "removed": len(rows) - len(kept), "removed_by_reason": dict(reasons),
                        "removed_by_source": dict(removed_by_source.most_common()),
                        "kept_by_source": dict(collections.Counter(r["source"] for r in kept).most_common()),
                        "kept_by_lang": dict(collections.Counter(r["lang"] for r in kept).most_common())}
    dup = collections.Counter(first(r, "user") for r in train)
    report["train_duplicate_opening_prompts"] = {
        "train_records": len(train), "distinct_prompts_repeated": sum(1 for c in dup.values() if c > 1),
        "records_beyond_first_occurrence": sum(c - 1 for c in dup.values() if c > 1),
        "note": "Reported only. The train split is unchanged so the step-200 checkpoint stays resumable (its train SHA-256 stamp must match)."}
    m = {"schema": "approx.clean-eval/v1", "model_id": a.model, "derived_from": man["dataset_version"],
         "source_files_sha256": {f"{s}.000.jsonl.gz": sha((src / f"{s}.000.jsonl.gz").read_bytes()) for s in ("train", "eval", "test")},
         "train_jsonl_sha256_unchanged": man["files"]["train.jsonl"]["sha256"],
         "method": {"normalisation": "NFKC, lower-case, collapse whitespace, strip edge punctuation", "near_ngram": N,
                    "near_threshold": a.near_threshold},
         "files": out, "report": report, "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds")}
    (dst / "manifest.json").write_text(json.dumps(m, indent=1, ensure_ascii=False) + "\n")
    print(json.dumps({k: {kk: v[kk] for kk in ("original", "kept", "removed", "removed_by_reason")} for k, v in report.items() if k in ("eval", "test")}, indent=1))
    print(json.dumps(report["train_duplicate_opening_prompts"]))


if __name__ == "__main__":
    main()
