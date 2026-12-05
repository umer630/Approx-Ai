"""The decontaminated Nick 4.8 eval/test sets: files match their manifest, no prompt overlaps train, originals untouched."""
import gzip
import hashlib
import json
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC, DST = ROOT / "datasets/dist/nick-4.8", ROOT / "datasets/dist/nick-4.8-clean-eval"
import sys
sys.path.insert(0, str(ROOT / "tools"))
from decontaminate_eval import first  # noqa: E402


class CleanEval(unittest.TestCase):
    def test_clean_sets(self):
        m = json.loads((DST / "manifest.json").read_text())
        for f, info in m["files"].items():
            self.assertEqual(hashlib.sha256((DST / f).read_bytes()).hexdigest(), info["sha256"])
        for f, h in m["source_files_sha256"].items():   # originals unchanged since the clean set was built
            self.assertEqual(hashlib.sha256((SRC / f).read_bytes()).hexdigest(), h)
        train = [json.loads(l) for l in gzip.open(SRC / "train.000.jsonl.gz", "rt")]
        tp, ta = {first(r, "user") for r in train}, {first(r, "assistant") for r in train}
        prompts = {}
        for s in ("eval", "test"):
            rows = [json.loads(l) for l in (DST / f"{s}.jsonl").read_text().splitlines()]
            self.assertEqual(len(rows), m["files"][f"{s}.jsonl"]["records"])
            self.assertFalse({first(r, "user") for r in rows} & tp)
            self.assertFalse({first(r, "assistant") for r in rows} & ta)
            prompts[s] = {first(r, "user") for r in rows}
        self.assertFalse(prompts["eval"] & prompts["test"])


if __name__ == "__main__":
    unittest.main()
