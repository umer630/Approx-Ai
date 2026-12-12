#!/usr/bin/env python3
"""Publish the Nick 4.8 automation scripts to the owner's private Kaggle dataset developerumwr/approx-nick48-automation.

The 3-hourly Claude scheduled task downloads these exact files from that dataset and refuses to run unless each
SHA-256 matches the value pinned in its prompt. After a fix to the tick tooling, publish a new dataset version here,
then pin the new hashes printed below in the scheduled task.

  check    compare the dataset's current files with this checkout (read-only)
  publish  create a new version of the dataset with these files (any other file already in it is kept), wait until
           Kaggle has processed it, download every file back and verify its SHA-256 against this checkout.

Never touches notebooks, checkpoints or training outputs.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import kaggle_runner as kr  # noqa: E402
import nick48_backup as nb  # noqa: E402
import nick48_kaggle as nk  # noqa: E402

SLUG = "approx-nick48-automation"
FILES = ["ckpt_tools.py", "kaggle_logs.py", "kaggle_runner.py", "nick48_advance.py", "nick48_backup.py", "nick48_kaggle.py"]


def say(kind: str, **kw) -> None:
    print(kind, json.dumps(kw), flush=True)


def sha(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def remote_names() -> list[str]:
    from kagglesdk.datasets.types.dataset_api_service import ApiListDatasetFilesRequest
    r = ApiListDatasetFilesRequest()
    r.owner_slug, r.dataset_slug = nk.USER, SLUG
    with kr.client() as k:
        res = k.datasets.dataset_api_client.list_dataset_files(r)
    return sorted(f.name for f in res.dataset_files)


def compare() -> dict:
    out = {}
    for name in FILES:
        local = sha((HERE / name).read_bytes())
        try:
            remote = sha(nb._download_file(SLUG, name))
        except Exception as e:  # noqa: BLE001
            remote = f"missing ({type(e).__name__})"
        out[name] = {"local": local, "remote": remote, "same": local == remote}
    return out


def publish(note: str) -> int:
    if not nb.is_private(SLUG):
        say("ALERT", reason=f"{nk.USER}/{SLUG} is not private; refusing to publish")
        return 1
    names = remote_names()
    with tempfile.TemporaryDirectory() as td:
        d = Path(td)
        for name in names:                         # keep anything else that is already in the dataset
            if name not in FILES:
                (d / name).write_bytes(nb._download_file(SLUG, name))
                say("KEPT", file=name)
        for name in FILES:
            (d / name).write_bytes((HERE / name).read_bytes())
        from kagglesdk.datasets.types.dataset_api_service import (ApiCreateDatasetVersionRequest,
                                                                   ApiCreateDatasetVersionRequestBody, ApiDatasetNewFile)
        with kr.client() as k:
            files = []
            for p in sorted(d.iterdir()):
                f = ApiDatasetNewFile()
                f.token = nb.upload_blob(k, p)
                files.append(f)
            body = ApiCreateDatasetVersionRequestBody()
            body.version_notes, body.files = note, files
            r = ApiCreateDatasetVersionRequest()
            r.owner_slug, r.dataset_slug, r.body = nk.USER, SLUG, body
            res = k.datasets.dataset_api_client.create_dataset_version(r)
            if res.error:
                say("ALERT", reason=f"create_dataset_version: {res.error}")
                return 1
        say("VERSION_CREATED", ref=res.ref, files=len(files))
    time.sleep(20)
    nb.wait_ready(SLUG)
    for _ in range(20):                            # the download can serve the previous version for a short while
        cmp = compare()
        if all(v["same"] for v in cmp.values()):
            break
        time.sleep(30)
    for name, v in cmp.items():
        say("FILE", name=name, sha256=v["remote"], matches_checkout=v["same"])
    if not all(v["same"] for v in cmp.values()):
        say("ALERT", reason="the published files do not match this checkout yet")
        return 1
    say("PUBLISHED", dataset=f"{nk.USER}/{SLUG}", private=True)
    return 0


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["check", "publish"])
    ap.add_argument("--note", default="Nick 4.8 automation update")
    a = ap.parse_args()
    if a.cmd == "check":
        for name, v in compare().items():
            say("FILE", name=name, local=v["local"], remote=v["remote"], same=v["same"])
        sys.exit(0)
    sys.exit(publish(a.note))


if __name__ == "__main__":
    main()
