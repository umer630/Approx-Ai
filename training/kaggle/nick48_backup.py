#!/usr/bin/env python3
"""Nick 4.8: durable private backup of a training checkpoint as a private Kaggle Dataset.

    python nick48_backup.py backup [--slug approx-nick48-train-a] [--step N]   # newest valid checkpoint by default
    python nick48_backup.py verify --step N                                     # re-download and re-check a backup

backup: download every file of checkpoint-N from the notebook's output (read-only: the output is never changed),
check it (ckpt_tools.ckpt_verify + full safetensors read + torch zip archives CRC + optimizer/scheduler/step
consistency), write checkpoint_manifest.json (size + SHA-256 of every file), upload it as a NEW PRIVATE dataset
developerumwr/approx-nick48-ckpt-N, then download the stored copy back and compare every SHA-256.
An existing backup dataset is never overwritten or versioned; backing up the same step twice only re-verifies it.
Credentials: KAGGLE_API_TOKEN (a proxy may inject the real one); nothing secret is printed or stored.
"""
from __future__ import annotations

import argparse
import collections
import hashlib
import io
import json
import os
import pickle
import struct
import sys
import tempfile
import time
import zipfile
from pathlib import Path

import requests

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import kaggle_runner as kr  # noqa: E402
import nick48_kaggle as nk  # noqa: E402
from ckpt_tools import CKPT_MANIFEST, ckpt_seal, ckpt_verify  # noqa: E402

PREFIX = "approx-nick48-ckpt-"


def say(kind: str, **kw) -> None:
    print(kind, json.dumps(kw, default=str), flush=True)


def sha256(p: Path) -> str:
    h = hashlib.sha256()
    with open(p, "rb") as fh:
        for c in iter(lambda: fh.read(1 << 20), b""):
            h.update(c)
    return h.hexdigest()


# ---------------------------------------------------------------- deep, torch-free checks
class _Stub:
    def __init__(self, *a, **k):
        self.a = a

    def __setstate__(self, st):
        self.st = st


class _Unpickler(pickle.Unpickler):
    def find_class(self, mod, name):            # never imports or executes anything from the archive
        return _Stub

    def persistent_load(self, pid):
        return None


def _torch_archive(p: Path):
    z = zipfile.ZipFile(p)
    bad = z.testzip()
    if bad is not None:
        raise ValueError(f"{p.name}: CRC error in {bad}")
    pk = [x for x in z.namelist() if x.endswith("data.pkl")][0]
    return _Unpickler(io.BytesIO(z.read(pk))).load()


def deep_check(d: Path, step: int) -> dict:
    """Everything a resume reads, read in full. Raises on any problem."""
    v = ckpt_verify(str(d))
    if not v["ok"]:
        raise ValueError(f"ckpt_verify: {v['problems']}")
    raw = (d / "adapter_model.safetensors").read_bytes()
    n = struct.unpack("<Q", raw[:8])[0]
    hdr = json.loads(raw[8:8 + n])
    body = raw[8 + n:]
    width = {"F32": 4, "F16": 2, "BF16": 2}
    import numpy as np
    tensors, params, nonfinite, end, ranks = 0, 0, 0, 0, set()
    for k, t in hdr.items():
        if k == "__metadata__":
            continue
        a, b = t["data_offsets"]
        if b - a != int(np.prod(t["shape"])) * width[t["dtype"]]:
            raise ValueError(f"tensor {k} has the wrong byte length")
        buf = body[a:b]
        x = (np.frombuffer(buf, np.float32) if t["dtype"] == "F32" else
             np.frombuffer(buf, np.float16).astype(np.float32) if t["dtype"] == "F16" else
             (np.frombuffer(buf, np.uint16).astype(np.uint32) << 16).view(np.float32))
        nonfinite += int((~np.isfinite(x)).sum())
        params += x.size
        tensors += 1
        end = max(end, b)
        if "lora_A" in k:
            ranks.add(t["shape"][0])
    cfg = json.loads((d / "adapter_config.json").read_text())
    if nonfinite or end != len(body) or ranks != {cfg["r"]}:
        raise ValueError(f"adapter: nonfinite={nonfinite} end_ok={end == len(body)} ranks={ranks} r={cfg['r']}")
    opt = _torch_archive(d / "optimizer.pt")
    sch = _torch_archive(d / "scheduler.pt")
    rng = _torch_archive(d / "rng_state.pth")
    _torch_archive(d / "training_args.bin")
    st = json.loads((d / "trainer_state.json").read_text())
    if len(opt["state"]) != tensors:
        raise ValueError(f"optimizer has state for {len(opt['state'])} tensors, adapter has {tensors}")
    if sch.get("last_epoch") != step or st["global_step"] != step or st["max_steps"] != nk.MAX_STEPS:
        raise ValueError(f"step mismatch: scheduler {sch.get('last_epoch')} trainer {st['global_step']}/{st['max_steps']}")
    if not {"python", "numpy", "cpu"} <= set(rng):
        raise ValueError(f"rng_state keys {sorted(rng)}")
    return {"step": step, "max_steps": st["max_steps"], "tensors": tensors, "params": params, "lora_r": cfg["r"],
            "optimizer_states": len(opt["state"]), "scheduler_step": sch.get("last_epoch"), "rng": sorted(rng)}


# ---------------------------------------------------------------- Kaggle datasets
def dataset_exists(slug: str) -> bool:
    from kagglesdk.datasets.types.dataset_api_service import ApiGetDatasetRequest
    r = ApiGetDatasetRequest()
    r.owner_slug, r.dataset_slug = nk.USER, slug
    try:
        with kr.client() as k:
            k.datasets.dataset_api_client.get_dataset(r)
        return True
    except Exception as e:  # noqa: BLE001
        if any(c in str(e) for c in ("404", "Not Found", "403", "Forbidden")):   # Kaggle answers 403 for a missing slug
            return False
        raise


def upload_blob(k, p: Path) -> str:
    from kagglesdk.blobs.types.blob_api_service import ApiBlobType, ApiStartBlobUploadRequest
    r = ApiStartBlobUploadRequest()
    r.type, r.name, r.content_length = ApiBlobType.DATASET, p.name, p.stat().st_size
    r.content_type, r.last_modified_epoch_seconds = "application/octet-stream", int(p.stat().st_mtime)
    res = k.blobs.blob_api_client.start_blob_upload(r)
    with open(p, "rb") as fh:
        up = requests.put(res.create_url, data=fh, timeout=1800,
                          headers={"Content-Type": "application/octet-stream", "Content-Length": str(p.stat().st_size)})
    up.raise_for_status()
    return res.token


def create_private_dataset(d: Path, slug: str, step: int, source: str) -> None:
    from kagglesdk.datasets.types.dataset_api_service import ApiCreateDatasetRequest, ApiDatasetNewFile
    with kr.client() as k:
        files = []
        for p in sorted(d.iterdir()):
            f = ApiDatasetNewFile()
            f.token = upload_blob(k, p)
            files.append(f)
            say("UPLOADED", file=p.name, bytes=p.stat().st_size)
        r = ApiCreateDatasetRequest()
        r.owner_slug, r.slug, r.is_private = nk.USER, slug, True
        r.title = f"Approx Nick 4.8 checkpoint {step}"
        r.subtitle = f"Private resume backup of {nk.RUN_ID} checkpoint-{step} / {nk.MAX_STEPS}"[:80]
        r.description = (f"Private backup of {source} train_output/checkpoint-{step} (run {nk.RUN_ID}). "
                         f"{CKPT_MANIFEST} lists the size and SHA-256 of every file. Do not make public.")
        r.license_name = "unknown"
        r.files = files
        res = k.datasets.dataset_api_client.create_dataset(r)
        if res.error:
            raise RuntimeError(f"create_dataset: {res.error}")
        say("CREATED", ref=res.ref, private=True)


def wait_ready(slug: str, minutes: int = 20) -> None:
    from kagglesdk.datasets.types.dataset_api_service import ApiGetDatasetStatusRequest
    r = ApiGetDatasetStatusRequest()
    r.owner_slug, r.dataset_slug = nk.USER, slug
    for _ in range(minutes * 4):
        try:
            with kr.client() as k:
                s = str(k.datasets.dataset_api_client.get_dataset_status(r).status).lower()
        except Exception as e:  # noqa: BLE001 - Kaggle answers 403 while a new dataset is still processing
            if "403" not in str(e):
                raise
            s = "processing"
        if "ready" in s:
            return
        if "error" in s:
            raise RuntimeError(f"dataset status {s}")
        time.sleep(15)
    raise TimeoutError("dataset not ready")


def _download_file(slug: str, name: str) -> bytes:
    from kagglesdk.datasets.types.dataset_api_service import ApiDownloadDatasetRequest
    r = ApiDownloadDatasetRequest()
    r.owner_slug, r.dataset_slug, r.file_name = nk.USER, slug, name
    with kr.client() as k:
        resp = k.datasets.dataset_api_client.download_dataset(r)
    resp.raise_for_status()
    return resp.content


def download_dataset(slug: str, dest: Path) -> None:
    """Every file listed in the stored manifest, one by one (the manifest itself first)."""
    dest.mkdir(parents=True, exist_ok=True)
    (dest / CKPT_MANIFEST).write_bytes(_download_file(slug, CKPT_MANIFEST))
    for name in json.loads((dest / CKPT_MANIFEST).read_text())["files"]:
        (dest / name).write_bytes(_download_file(slug, name))


def is_private(slug: str) -> bool:
    from kagglesdk.datasets.types.dataset_api_service import ApiGetDatasetRequest
    r = ApiGetDatasetRequest()
    r.owner_slug, r.dataset_slug = nk.USER, slug
    with kr.client() as k:
        return bool(k.datasets.dataset_api_client.get_dataset(r).is_private)


def verify_backup(step: int) -> dict:
    slug = f"{PREFIX}{step}"
    with tempfile.TemporaryDirectory() as td:
        d = Path(td) / f"checkpoint-{step}"
        download_dataset(slug, d)
        man = json.loads((d / CKPT_MANIFEST).read_text())
        mismatch = [n for n, rec in man["files"].items()
                    if not (d / n).is_file() or (d / n).stat().st_size != rec["bytes"] or sha256(d / n) != rec["sha256"]]
        if mismatch or man["step"] != step:
            raise ValueError(f"backup {slug}: mismatched files {mismatch}")
        info = deep_check(d, step)
    private = is_private(slug)
    if not private:
        raise ValueError(f"backup {slug} is NOT private")
    say("BACKUP_VERIFIED", dataset=f"{nk.USER}/{slug}", private=private, files=len(man["files"]),
        sha256={n: r["sha256"] for n, r in man["files"].items()}, **info)
    return man


def backup(slug: str, step: int | None) -> int:
    import nick48_advance as na
    files = na.retrying(na.output_files, slug)
    cks = [c for c in na.output_checkpoints(files) if c["ok"]]
    if step is not None:
        cks = [c for c in cks if c["step"] == step]
    if not cks:
        say("ALERT", reason=f"no valid checkpoint{'' if step is None else f'-{step}'} in {slug}'s output")
        return 1
    step = cks[0]["step"]
    ds = f"{PREFIX}{step}"
    if dataset_exists(ds):
        say("EXISTS", dataset=f"{nk.USER}/{ds}", detail="never overwritten; re-verifying")
        verify_backup(step)
        return 0
    with tempfile.TemporaryDirectory() as td:
        d = Path(td) / f"checkpoint-{step}"
        d.mkdir()
        for name, url in files.items():
            if f"/checkpoint-{step}/" in name:
                with requests.get(url, timeout=1800, stream=True) as r:
                    r.raise_for_status()
                    with open(d / name.rsplit("/", 1)[1], "wb") as fh:
                        for c in r.iter_content(1 << 20):
                            fh.write(c)
        info = deep_check(d, step)
        man = ckpt_seal(str(d)) if not (d / CKPT_MANIFEST).exists() else json.loads((d / CKPT_MANIFEST).read_text())
        say("CHECKED", source=f"{nk.USER}/{slug}", files=len(man["files"]), **info)
        create_private_dataset(d, ds, step, f"{nk.USER}/{slug}")
        local = {n: r["sha256"] for n, r in man["files"].items()}
    wait_ready(ds)
    stored = verify_backup(step)
    if {n: r["sha256"] for n, r in stored["files"].items()} != local:
        say("ALERT", reason="stored backup differs from the checked source")
        return 1
    return 0


def main() -> None:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("backup")
    b.add_argument("--slug", default=nk.SLUGS[0])
    b.add_argument("--step", type=int)
    v = sub.add_parser("verify")
    v.add_argument("--step", type=int, required=True)
    a = ap.parse_args()
    if not (os.environ.get("KAGGLE_API_TOKEN") or os.environ.get("KAGGLE_KEY")):
        say("ALERT", reason="no Kaggle credential")
        sys.exit(2)
    sys.exit(backup(a.slug, a.step) if a.cmd == "backup" else (verify_backup(a.step) and 0))


if __name__ == "__main__":
    main()
