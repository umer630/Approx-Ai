"""Nick 4.8 on Kaggle's free GPU, driven entirely through the Kaggle API (no browser): resume run approx-nick-r1,
one Kaggle session after another, each continuing from the newest checkpoint of the previous session.

    python nick48_kaggle.py build   --out session.ipynb [--seed-url-file urls.json]
    python nick48_kaggle.py launch  [--first]          # push the next session (attaches the previous session's output)
    python nick48_kaggle.py progress                   # download the latest session's progress.json + log tail
    python nick48_kaggle.py loop    [--max-sessions N] # launch → wait → check → repeat until 5,286 steps or a blocker

Session-to-session continuation is done by nick48_advance.py (stateless; run by the GitHub Actions workflow
nick48-kaggle-continue and by a Claude scheduled task as fallback). `launch`/`loop` above keep local state and are
only for manual use from one machine.

Credentials: the Kaggle token is injected by this environment's proxy (KAGGLE_API_TOKEN holds only a placeholder).
Kaggle needs a phone-verified account for GPU and Internet; without it Kaggle silently runs the session on CPU — the
session script detects that and stops at once (status "no_gpu"), so no CPU "training" can ever be reported.

Checkpoint transfer: session 1 seeds checkpoint-200 from Google Drive file links (urls.json, only if the owner allowed
link access); later sessions read the previous session's output (/kaggle/input/<slug>/…), never Drive.
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
USER = "developerumwr"
SLUGS = ("approx-nick48-train-a", "approx-nick48-train-b")   # alternate; each session reads the other's output
STATE_FILE = HERE / ".kaggle_progress" / "sessions.json"
RUN_ID = "approx-nick-k1"     # fresh Kaggle run (owner decision 2026-12-05); approx-nick-r1 on Drive is left untouched
BRANCH = "ccr-b9e70091-57vl48"
MAX_STEPS = 5286
SESSION_MINUTES = 600          # upper bound; each launch also fits the remaining weekly GPU quota (see quota_minutes)
RUNNER = [sys.executable, str(HERE / "kaggle_runner.py")]

SESSION = r'''
import os, sys, json, glob, shutil, subprocess, time, hashlib, urllib.request, urllib.error
BRANCH, RUN_ID, MAX_STEPS, MINUTES, FRESH = %(branch)r, %(run_id)r, %(max_steps)d, %(minutes)d, %(fresh)r
SEED = %(seed)s                      # {file name: [url, size]} for checkpoint-200 (session 1 only), or {}
SESSION_NO, ATTEMPT, EXPECT_STEP, SOURCE = %(session_no)d, %(attempt)d, %(expect_step)r, %(source)r
W = "/kaggle/working"; WORK = f"{W}/pipeline"; OUT = f"{WORK}/nick-4.8/runs/{RUN_ID}/train_output"
STATE = f"{WORK}/runs/{RUN_ID}/state.json"; REPO = "/kaggle/tmp/Approx-Ai"; T = f"{REPO}/training"
os.makedirs("/kaggle/tmp", exist_ok=True)
NOW = lambda: time.strftime("%%Y-%%m-%%dT%%H:%%M:%%SZ", time.gmtime())
P = {"started": NOW(), "status": "starting", "session_no": SESSION_NO, "attempt": ATTEMPT, "source": SOURCE, "expect_step": EXPECT_STEP}
def save(**kw):
    P.update(kw); json.dump(P, open(f"{W}/progress.json", "w"), indent=1); print("PROGRESS", json.dumps(kw), flush=True)
def stop(status, why):
    save(status=status, reason=why, ended=NOW()); raise SystemExit(0)
sh = lambda c: subprocess.run(c, shell=True, check=True)

# 0 · real GPU or nothing
import torch
smi = subprocess.run("nvidia-smi --query-gpu=name,memory.total --format=csv,noheader", shell=True, capture_output=True, text=True).stdout.strip()
save(gpu=smi or None, cuda=torch.cuda.is_available())
if not torch.cuda.is_available():
    stop("no_gpu", "Kaggle gave this session no GPU (account not phone-verified, or GPU quota exhausted)")
try:
    urllib.request.urlopen("https://github.com", timeout=20)
except urllib.error.HTTPError:
    pass                                  # a reply of any status means the network works
except Exception as e:
    stop("no_internet", f"no Internet in this session ({type(e).__name__}); Kaggle Internet needs a phone-verified account")

# 1 · code + dataset (SHA-256 verified against the committed lock; nothing is regenerated)
def ensure_git_lfs():
    """git-lfs is needed for the dataset shards. Kaggle's newer images lack it, and apt needs an update first."""
    have = lambda: subprocess.run("git lfs version", shell=True, capture_output=True).returncode == 0
    if not have():
        subprocess.run("apt-get -qq install -y git-lfs >/dev/null 2>&1 || (apt-get -qq update >/dev/null 2>&1 && "
                       "apt-get -qq install -y git-lfs >/dev/null 2>&1)", shell=True)
    if not have():                        # official release binary from GitHub, size-checked by tar itself
        v = "3.6.1"
        subprocess.run(f"cd /tmp && curl -fsSL -o lfs.tgz https://github.com/git-lfs/git-lfs/releases/download/v{v}/"
                       f"git-lfs-linux-amd64-v{v}.tar.gz && tar xzf lfs.tgz && install -m 755 git-lfs-{v}/git-lfs /usr/local/bin/git-lfs",
                       shell=True)
    if not have():
        stop("no_git_lfs", "git-lfs could not be installed in this Kaggle session (apt and the GitHub release both failed)")
    sh("git lfs install --skip-repo >/dev/null")
    save(git_lfs=subprocess.run("git lfs version", shell=True, capture_output=True, text=True).stdout.strip())

ensure_git_lfs()
if not os.path.isdir(REPO):
    sh(f"GIT_LFS_SKIP_SMUDGE=1 git clone -q --depth 1 --branch {BRANCH} https://github.com/umer630/Approx-Ai.git {REPO}")
save(commit=subprocess.run(["git", "-C", REPO, "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip())
sh(f"cd {T} && {sys.executable} -m datahub.dist restore --models nick-4.8 && {sys.executable} -m datahub.dist verify --models nick-4.8")
sh(f"cd {T} && {sys.executable} -m datahub approve --models nick-4.8")

# 2 · checkpoint: the newest *valid* checkpoint of the previous session's output (never step 0 when one exists)
def ckpts(root):
    return ckpt_dirs(root)
prev_all = ckpt_dirs("/kaggle/input")
src, checked = newest_valid("/kaggle/input")
if prev_all:
    save(input_checkpoints=[{"step": r["step"], "ok": r["ok"], "sealed": r["sealed"], "problems": r["problems"]} for r in checked])
    if not src:
        stop("no_valid_checkpoint", "the previous session's output has checkpoints but none passes verification")
    if EXPECT_STEP is not None and ckpt_step(src) != EXPECT_STEP:
        stop("unexpected_checkpoint", f"orchestrator expected checkpoint-{EXPECT_STEP}, newest valid input is {os.path.basename(src)}")
    os.makedirs(OUT, exist_ok=True)
    dst = f"{OUT}/{os.path.basename(src)}"; shutil.copytree(src, dst, dirs_exist_ok=True)
    man = ckpt_seal(dst) if not os.path.exists(f"{src}/{CKPT_MANIFEST}") else json.load(open(f"{dst}/{CKPT_MANIFEST}"))
    rv = ckpt_verify(dst)
    if not rv["ok"]:
        stop("no_valid_checkpoint", f"copy of {os.path.basename(src)} failed verification: {rv['problems']}")
    pst = glob.glob(f"/kaggle/input/**/pipeline/runs/{RUN_ID}/state.json", recursive=True)
    if pst:
        os.makedirs(os.path.dirname(STATE), exist_ok=True); shutil.copy(pst[0], STATE)
    for f in glob.glob(os.path.dirname(src) + "/train_phases.jsonl"):
        shutil.copy(f, OUT)
    save(seeded_from="previous Kaggle session", checkpoint=os.path.basename(src),
         checkpoint_sha256={k: v["sha256"][:16] for k, v in man["files"].items() if k.endswith((".safetensors", ".pt"))})
elif SEED:
    d = f"{OUT}/checkpoint-200"; os.makedirs(d, exist_ok=True)
    os.makedirs(os.path.dirname(STATE), exist_ok=True)
    json.dump({"schema": "approx.pipeline-state/v1", "run_id": RUN_ID, "created_at": "2026-11-17T10:49:01Z",
               "models": {"nick-4.8": {"status": "running", "attempts": 4}}}, open(STATE, "w"), indent=1)
    for name, (url, size) in SEED.items():
        urllib.request.urlretrieve(url, f"{d}/{name}")
        if os.path.getsize(f"{d}/{name}") != size:
            stop("seed_failed", f"{name}: downloaded {os.path.getsize(f'{d}/{name}')} bytes, expected {size} (link not shared?)")
    save(seeded_from="Google Drive checkpoint-200")
elif FRESH and not prev_all:
    if os.path.exists(f"{WORK}/nick-4.8/runs/{RUN_ID}"):
        stop("refused", "run directory already exists in this session but no checkpoint was handed over")
    save(seeded_from="fresh start at step 0 (owner decision; checkpoint-200 could not be transferred privately)")
else:
    stop("no_checkpoint", "no previous session output and no Drive seed — not starting from zero")

# 3 · compatibility gate (stops on any mismatch); a fresh start has no checkpoint yet
if ckpts(WORK):
    ck = ckpts(WORK)[-1]
    st, ac, stamp = (json.load(open(f"{ck}/{f}")) for f in ("trainer_state.json", "adapter_config.json", "approx_run.json"))
    man = json.load(open(f"{T}/datasets/nick-4.8/build/manifest.json"))
    checks = {"train_sha256": stamp.get("train_sha256") == man["files"]["train.jsonl"]["sha256"],
              "base": stamp.get("base_model") == "microsoft/Phi-4-mini-instruct" and stamp.get("base_model_revision") == "cfbefacb99257ffa30c83adab238a50856ac3083",
              "lora": (ac["r"], ac["lora_alpha"], sorted(ac["target_modules"])) == (16, 32, sorted(["qkv_proj", "o_proj", "gate_up_proj", "down_proj"])),
              "schedule": st["max_steps"] == MAX_STEPS and st["train_batch_size"] == 1,
              "state_files": all(os.path.exists(f"{ck}/{f}") for f in ("optimizer.pt", "scheduler.pt", "rng_state.pth", "adapter_model.safetensors"))}
    save(resume_from=os.path.basename(ck), resume_step=st["global_step"], compat=checks)
    if not all(checks.values()):
        stop("incompatible_checkpoint", json.dumps(checks))

# 4 · pinned libraries + a real 4-bit kernel on this GPU
sh(f"{sys.executable} -m pip install -q -r {T}/requirements-kaggle.txt")
sh(f"""{sys.executable} -c "import torch, bitsandbytes as bnb; l=bnb.nn.Linear4bit(64,64,bias=False,compute_dtype=torch.float16,quant_type='nf4').cuda(); assert torch.isfinite(l(torch.randn(2,64,dtype=torch.float16,device='cuda'))).all(); print('NF4 OK')" """)

# 5 · train (same pipeline as Colab; clean eval = evaluation only), progress mirrored to progress.json
cm = json.load(open(f"{T}/datasets/dist/nick-4.8-clean-eval/manifest.json"))
env = dict(os.environ, PYTHONUNBUFFERED="1", HF_HOME="/kaggle/tmp/hf", CUDA_VISIBLE_DEVICES="0",   # one T4: same batch as the config
           APPROX_EVAL_FILE=f"{T}/datasets/dist/nick-4.8-clean-eval/eval.jsonl", APPROX_EVAL_SHA256=cm["files"]["eval.jsonl"]["sha256"], APPROX_EVAL_MAX="200")
cmd = [sys.executable, "-u", "training/run_all.py", "--models", "nick-4.8", "--run-id", RUN_ID, "--skip-restore",
       "--time-budget-minutes", str(MINUTES), "--work-dir", WORK, "--models-dir", f"{W}/models"]
save(status="training", command=" ".join(cmd))
log = open(f"{W}/train_session.log", "w")
p = subprocess.Popen(cmd, cwd=REPO, env=env, stdout=log, stderr=subprocess.STDOUT)
sys.path.insert(0, f"{T}/colab"); import monitor_run
sealed = {}
def seal_settled(final=False):
    for d in ckpt_dirs(WORK):
        n = ckpt_step(d)
        if n in sealed or not (final or ckpt_settled(d)):
            continue
        try:
            if not os.path.exists(f"{d}/{CKPT_MANIFEST}"):
                ckpt_seal(d)
            r = ckpt_verify(d)
            sealed[n] = {"ok": r["ok"], "problems": r["problems"], "at": NOW()}
            save(checkpoint_verified={"step": n, **sealed[n]})
        except FileNotFoundError:
            pass                                   # rotated away by save_total_limit while hashing
while p.poll() is None:
    time.sleep(120)
    try:
        seal_settled()
        save(**{"live": monitor_run.snapshot(__import__("pathlib").Path(OUT))})
    except Exception as e:
        save(monitor_error=str(e))
rc = p.wait()
seal_settled(final=True)
snap = monitor_run.snapshot(__import__("pathlib").Path(OUT))
# keep only the newest VALID checkpoint in the output (the next session resumes from it); the adapter dir is kept
keep, results = newest_valid(WORK)
for d in ckpt_dirs(WORK):
    if d != keep:
        shutil.rmtree(d, ignore_errors=True)
handover = {"step": ckpt_step(keep), "manifest": json.load(open(f"{keep}/{CKPT_MANIFEST}"))} if keep else None
tail = open(f"{W}/train_session.log").read()[-6000:]
status = {0: "completed", 3: "paused"}.get(rc, "failed")
if status == "paused" and not keep:
    status = "failed"                        # a pause must hand over a valid checkpoint
save(status=status, exit_code=rc, live=snap, log_tail=tail, ended=NOW(),
     handover_step=handover and handover["step"],
     handover_files={k: v for k, v in (handover or {"manifest": {"files": {}}})["manifest"]["files"].items()},
     rejected_checkpoints=[{"step": r["step"], "problems": r["problems"]} for r in results if not r["ok"]],
     final_adapter=os.path.exists(f"{OUT}/adapter/adapter_model.safetensors"))
shutil.rmtree(f"{WORK}/nick-4.8/runs/{RUN_ID}/dataset", ignore_errors=True)   # restored from the repo each session
'''


def quota_minutes() -> int:
    """Minutes of training that fit the remaining weekly Kaggle GPU quota (45 min kept for setup, model download, save)."""
    from kagglesdk import KaggleClient, KaggleEnv
    from kagglesdk.kernels.types.kernels_api_service import ApiGetAcceleratorQuotaStatisticsRequest
    with KaggleClient(env=KaggleEnv.PROD, api_token=os.environ.get("KAGGLE_API_TOKEN", "proxy-injected")) as k:
        q = k.kernels.kernels_api_client.get_accelerator_quota_statistics(ApiGetAcceleratorQuotaStatisticsRequest()).gpu_quota
    left = (q.total_time_allowed - q.time_used - q.time_reserved).total_seconds() / 60
    return int(min(SESSION_MINUTES, left - 45))


def build(out: Path, seed: dict, minutes: int = SESSION_MINUTES, fresh: bool = False, session_no: int = 1,
          attempt: int = 1, expect_step: int | None = None, source: str | None = None) -> None:
    tools = (HERE / "ckpt_tools.py").read_text()          # checkpoint seal/verify, embedded verbatim
    src = tools + "\n" + SESSION % {"branch": BRANCH, "run_id": RUN_ID, "max_steps": MAX_STEPS, "minutes": minutes,
                                    "seed": json.dumps(seed), "fresh": fresh, "session_no": session_no,
                                    "attempt": attempt, "expect_step": expect_step, "source": source}
    compile(src, "session", "exec")
    nb = {"cells": [{"cell_type": "code", "metadata": {}, "execution_count": None, "outputs": [], "source": src}],
          "metadata": {"kernelspec": {"display_name": "Python 3", "language": "python", "name": "python3"}, "language_info": {"name": "python"}},
          "nbformat": 4, "nbformat_minor": 5}
    out.write_text(json.dumps(nb))


def _state() -> dict:
    return json.loads(STATE_FILE.read_text()) if STATE_FILE.exists() else {"sessions": []}


def launch(first: bool, seed: dict, fresh: bool = False) -> str:
    """Push the next session. Returns its slug. A session that trained (paused) hands over through its output."""
    st = _state()
    last = next((s for s in reversed(st["sessions"]) if s.get("handover")), None)
    slug = SLUGS[0] if not last or last["slug"] == SLUGS[1] else SLUGS[1]
    with tempfile.TemporaryDirectory() as td:
        nb = Path(td) / "s.ipynb"
        minutes = quota_minutes()
        if minutes < 60:
            raise SystemExit(f"only {minutes + 45} min of weekly GPU quota left — waiting for the weekly refresh")
        build(nb, seed if (first or not last) else {}, minutes, fresh=fresh and not last)
        cmd = RUNNER + ["push", "--notebook", str(nb), "--slug", f"{USER}/{slug}", "--title", slug, "--gpu", "--internet",
                        "--timeout", str(12 * 3600)]
        if last:
            cmd += ["--kernel-source", f"{USER}/{last['slug']}"]   # its output → /kaggle/input/<slug>/
        subprocess.run(cmd, check=True)
    st["sessions"].append({"slug": slug, "pushed_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                           "reads_from": last["slug"] if last else ("drive-seed" if seed else None)})
    STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
    STATE_FILE.write_text(json.dumps(st, indent=1))
    return slug


def progress(dest: Path, slug: str | None = None) -> dict:
    slug = slug or (_state()["sessions"] or [{"slug": SLUGS[0]}])[-1]["slug"]
    (dest / "progress.json").unlink(missing_ok=True)
    subprocess.run(RUNNER + ["output", "--slug", f"{USER}/{slug}", "--dest", str(dest), "--pattern", r"^(progress\.json|train_session\.log)$"],
                   check=False, capture_output=True)
    f = dest / "progress.json"
    p = json.loads(f.read_text()) if f.exists() else {}
    if p:
        st = _state()
        if st["sessions"] and st["sessions"][-1]["slug"] == slug:
            st["sessions"][-1].update(status=p.get("status"), handover=p.get("status") in ("paused", "completed"))
            STATE_FILE.write_text(json.dumps(st, indent=1))
    return p


def loop(max_sessions: int, seed: dict, dest: Path) -> int:
    for i in range(max_sessions):
        slug = launch(False, seed)
        subprocess.run(RUNNER + ["wait", "--slug", f"{USER}/{slug}", "--poll", "300", "--max-hours", "12.5"])
        p = progress(dest, slug)
        print(time.strftime("%H:%M:%S"), json.dumps({k: p.get(k) for k in ("status", "reason", "gpu", "resume_step", "exit_code")}),
              json.dumps((p.get("live") or {}), default=str)[:600], flush=True)
        if p.get("status") != "paused":
            return 0 if p.get("status") == "completed" else 1
    return 0


def main() -> None:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    sp = {n: sub.add_parser(n) for n in ("build", "launch", "progress", "loop")}
    sp["build"].add_argument("--out", required=True)
    for n in ("build", "launch", "loop"):
        sp[n].add_argument("--seed-url-file")
    sp["launch"].add_argument("--first", action="store_true")
    sp["launch"].add_argument("--fresh", action="store_true", help="no checkpoint to hand over: start the run at step 0")
    sp["loop"].add_argument("--max-sessions", type=int, default=8)
    for n in ("progress", "loop"):
        sp[n].add_argument("--dest", default=str(HERE / ".kaggle_progress"))
    a = ap.parse_args()
    seed = json.loads(Path(a.seed_url_file).read_text()) if getattr(a, "seed_url_file", None) else {}
    if a.cmd == "build":
        build(Path(a.out), seed)
    elif a.cmd == "launch":
        launch(a.first, seed, fresh=a.fresh)
    elif a.cmd == "progress":
        print(json.dumps(progress(Path(a.dest)), indent=1, default=str))
    else:
        sys.exit(loop(a.max_sessions, seed, Path(a.dest)))


if __name__ == "__main__":
    main()
