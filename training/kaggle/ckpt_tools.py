"""Checkpoint sealing and verification for Nick 4.8 Kaggle sessions (standard library only).

This file is embedded verbatim into every Kaggle session script (nick48_kaggle.build) and is unit-tested locally
(training/tests/test_kaggle_continuation.py). A checkpoint is *valid* only when:
  * every file a bit-exact resume needs exists and is non-empty,
  * trainer_state.json parses and its global_step equals the directory's step number,
  * adapter_model.safetensors has a well-formed header,
  * if a checkpoint_manifest.json is present (written by seal()), every file's size and SHA-256 still match it.
"""
import glob
import hashlib
import json
import os
import struct
import time

CKPT_REQUIRED = ("adapter_model.safetensors", "adapter_config.json", "trainer_state.json", "optimizer.pt",
                 "scheduler.pt", "rng_state.pth")
CKPT_MANIFEST = "checkpoint_manifest.json"


def ckpt_step(path):
    return int(os.path.basename(path.rstrip("/")).rsplit("-", 1)[1])


def ckpt_dirs(root):
    """checkpoint-N directories under any train_output/ below root, oldest first."""
    found = [p for p in glob.glob(f"{root}/**/train_output/checkpoint-*", recursive=True)
             if os.path.isdir(p) and os.path.basename(p).split("-", 1)[1].isdigit()]
    return sorted(found, key=ckpt_step)


def _sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def ckpt_settled(path, quiet_seconds=90):
    """True when the trainer has finished writing: required files present and nothing modified recently."""
    if not all(os.path.exists(f"{path}/{f}") for f in CKPT_REQUIRED):
        return False
    newest = max(os.path.getmtime(f) for f in glob.glob(f"{path}/*"))
    return time.time() - newest >= quiet_seconds


def ckpt_verify(path):
    """Structural + manifest check. Returns {"step", "ok", "problems", "sealed"}."""
    problems = []
    try:
        step = ckpt_step(path)
    except (IndexError, ValueError):
        return {"step": None, "ok": False, "problems": ["not a checkpoint-N directory"], "sealed": False}
    for f in CKPT_REQUIRED:
        p = f"{path}/{f}"
        if not os.path.isfile(p) or os.path.getsize(p) == 0:
            problems.append(f"missing or empty {f}")
    try:
        st = json.load(open(f"{path}/trainer_state.json"))
        if st.get("global_step") != step:
            problems.append(f"trainer_state global_step {st.get('global_step')} != directory step {step}")
    except Exception as e:  # noqa: BLE001 - any parse failure invalidates the checkpoint
        problems.append(f"trainer_state.json unreadable ({type(e).__name__})")
    try:
        p = f"{path}/adapter_model.safetensors"
        with open(p, "rb") as fh:
            n = struct.unpack("<Q", fh.read(8))[0]
            if n <= 0 or n > os.path.getsize(p) - 8:
                raise ValueError("header length out of range")
            header = json.loads(fh.read(n))
            if not any(k != "__metadata__" for k in header):
                raise ValueError("no tensors")
    except Exception as e:  # noqa: BLE001
        problems.append(f"adapter_model.safetensors header invalid ({type(e).__name__}: {e})")
    sealed = os.path.isfile(f"{path}/{CKPT_MANIFEST}")
    if sealed:
        try:
            man = json.load(open(f"{path}/{CKPT_MANIFEST}"))
            if man.get("step") != step:
                problems.append(f"manifest step {man.get('step')} != {step}")
            for name, rec in man["files"].items():
                p = f"{path}/{name}"
                if not os.path.isfile(p):
                    problems.append(f"manifest file missing: {name}")
                elif os.path.getsize(p) != rec["bytes"] or _sha256(p) != rec["sha256"]:
                    problems.append(f"checksum mismatch: {name}")
        except Exception as e:  # noqa: BLE001
            problems.append(f"manifest unreadable ({type(e).__name__})")
    return {"step": step, "ok": not problems, "problems": problems, "sealed": sealed}


def ckpt_seal(path):
    """Write checkpoint_manifest.json (size + SHA-256 of every file) and return it. Re-sealing is idempotent."""
    files = {}
    for p in sorted(glob.glob(f"{path}/*")):
        name = os.path.basename(p)
        if os.path.isfile(p) and name != CKPT_MANIFEST:
            files[name] = {"bytes": os.path.getsize(p), "sha256": _sha256(p)}
    man = {"step": ckpt_step(path), "sealed_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "files": files}
    tmp = f"{path}/{CKPT_MANIFEST}.tmp"
    with open(tmp, "w") as fh:
        json.dump(man, fh, indent=1)
    os.replace(tmp, f"{path}/{CKPT_MANIFEST}")
    return man


def newest_valid(root):
    """(newest valid checkpoint path or None, [verification results newest first])."""
    results = []
    for d in reversed(ckpt_dirs(root)):
        r = ckpt_verify(d)
        r["path"] = d
        results.append(r)
        if r["ok"]:
            return d, results
    return None, results
