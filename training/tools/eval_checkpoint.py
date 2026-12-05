"""Score a LoRA checkpoint/adapter on an eval JSONL with the trainer's own loss (assistant tokens only, same chat template
and truncation), so different checkpoints can be compared on the SAME, decontaminated set.

    python training/tools/eval_checkpoint.py --adapter <dir with adapter_model.safetensors> --eval <eval.jsonl> \
        [--base microsoft/Phi-4-mini-instruct --revision cfbefacb99257ffa30c83adab238a50856ac3083] [--max-seq 1536] [--limit N]
Prints and writes JSON: {"eval_loss": mean per-record loss (= HF Trainer eval_loss at batch size 1), "records": n, ...}.
Needs a CUDA GPU (4-bit base, like training). Nothing is estimated: if a record cannot be scored it is counted as skipped.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import time
from pathlib import Path


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--adapter", required=True)
    ap.add_argument("--eval", required=True)
    ap.add_argument("--base", default="microsoft/Phi-4-mini-instruct")
    ap.add_argument("--revision", default="cfbefacb99257ffa30c83adab238a50856ac3083")
    ap.add_argument("--max-seq", type=int, default=1536)
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--out", default=None)
    a = ap.parse_args()

    import torch
    from peft import PeftModel
    from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig
    if not torch.cuda.is_available():
        raise SystemExit("needs a CUDA GPU")
    dtype = torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16
    tok = AutoTokenizer.from_pretrained(a.base, revision=a.revision, use_fast=True)
    base = AutoModelForCausalLM.from_pretrained(a.base, revision=a.revision, torch_dtype=dtype, device_map={"": 0},
                                                quantization_config=BitsAndBytesConfig(load_in_4bit=True, bnb_4bit_quant_type="nf4",
                                                                                       bnb_4bit_use_double_quant=True, bnb_4bit_compute_dtype=dtype))
    model = PeftModel.from_pretrained(base, a.adapter).eval()
    rows = [json.loads(l) for l in Path(a.eval).read_text(encoding="utf-8").splitlines() if l.strip()]
    if a.limit:
        rows = rows[:a.limit]
    losses, skipped, t0 = [], 0, time.time()
    with torch.no_grad():
        for r in rows:
            msgs = r["messages"]
            p = list(tok.apply_chat_template(msgs[:-1], tokenize=True, add_generation_prompt=True))
            ids = list(tok.apply_chat_template(msgs, tokenize=True, add_generation_prompt=False))[:a.max_seq]
            labels = ([-100] * min(len(p), len(ids)) + ids[len(p):])[:len(ids)]
            if not any(x != -100 for x in labels):
                skipped += 1
                continue
            out = model(input_ids=torch.tensor([ids], device=0), labels=torch.tensor([labels], device=0))
            v = float(out.loss)
            if math.isfinite(v):
                losses.append(v)
            else:
                skipped += 1
    res = {"adapter": a.adapter, "eval_file": a.eval, "eval_sha256": hashlib.sha256(Path(a.eval).read_bytes()).hexdigest(),
           "base": a.base, "revision": a.revision, "max_seq": a.max_seq, "records": len(losses), "skipped": skipped,
           "eval_loss": sum(losses) / len(losses) if losses else None, "seconds": round(time.time() - t0, 1),
           "gpu": torch.cuda.get_device_name(0)}
    print(json.dumps(res, indent=1))
    Path(a.out or Path(a.adapter) / "clean_eval.json").write_text(json.dumps(res, indent=1))


if __name__ == "__main__":
    main()
