"""Build training/colab/nick_4_8_resume_t4.ipynb — resume Nick 4.8 (run approx-nick-r1) from its newest checkpoint on a
free Colab T4, with a decontaminated eval set, background training, live monitoring and final verification.
    python training/colab/build_resume_notebook.py
"""
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
cells = []
md = lambda s: cells.append({"cell_type": "markdown", "metadata": {}, "source": s.strip("\n")})
code = lambda s: cells.append({"cell_type": "code", "metadata": {}, "execution_count": None, "outputs": [], "source": s.strip("\n")})

md("""
# Approx AI — Nick 4.8: resume training from checkpoint-200 (free Colab T4)

**Before Run all:** Runtime → Change runtime type → **T4 GPU** → Save. Then Runtime → **Run all**, and allow Google Drive access
when Colab asks (your own Google account; nothing is shared with anyone).

* Resumes run `approx-nick-r1` (Phi-4-mini-instruct @ `cfbefacb…`, QLoRA r16/α32, batch 1 × 16, seq 1536, 3 epochs = 5,286 steps)
  from its newest checkpoint on Drive. Cell 5 **stops** if that checkpoint does not match the dataset, base model or LoRA setup.
* Training data and hyper-parameters are unchanged. Only **evaluation** changes when `USE_CLEAN_EVAL` is on: the eval set
  without the 390 records that overlap train (`datasets/dist/nick-4.8-clean-eval`), with a fixed 200-record sample every 200 steps
  (≈ 6 min instead of ≈ 27 min) and the full clean set at the end.
* A checkpoint is saved every 200 steps; the session pauses cleanly (with a checkpoint) at `TIME_BUDGET_MINUTES`.
  When Colab disconnects, open this notebook again and **Run all** — it continues from the newest checkpoint.
""")
code("""
#@title 1 · Configuration
RUN_ID = "approx-nick-r1"  #@param {type:"string"}
BRANCH = "ccr-b9e70091-57vl48"  #@param {type:"string"}
USE_CLEAN_EVAL = True  #@param {type:"boolean"}
PERIODIC_EVAL_RECORDS = 200  #@param {type:"integer"}
TIME_BUDGET_MINUTES = 600  #@param {type:"integer"}
#@markdown Free Colab sessions end after at most ~12 h; 600 min leaves time to save a checkpoint first.
EXPECT = {"base_model": "microsoft/Phi-4-mini-instruct", "revision": "cfbefacb99257ffa30c83adab238a50856ac3083",
          "max_steps": 5286, "train_batch_size": 1, "lora_r": 16, "lora_alpha": 32,
          "targets": {"qkv_proj", "o_proj", "gate_up_proj", "down_proj"}}
print("run", RUN_ID, "| branch", BRANCH, "| clean eval", USE_CLEAN_EVAL)
""")
code("""
#@title 2 · GPU check (stops here without a GPU)
import subprocess, torch
print(subprocess.run(["nvidia-smi"], capture_output=True, text=True).stdout or "nvidia-smi: not available")
if not torch.cuda.is_available():
    raise SystemExit("NO GPU: Runtime → Change runtime type → T4 GPU, then Run all. Training is NOT running.")
p = torch.cuda.get_device_properties(0)
print(f"GPU: {p.name} · {p.total_memory/1024**3:.1f} GB · torch {torch.__version__} · CUDA {torch.version.cuda}")
""")
code("""
#@title 3 · Mount Google Drive + get the code
import os, sys, shlex, glob, json, time
from google.colab import drive
drive.mount("/content/drive")
ROOT = "/content/drive/MyDrive/ApproxAI"
REPO_DIR = "/content/Approx-Ai"
sh = lambda c: subprocess.run(c, shell=True, check=True)
sh("apt-get -qq install -y git-lfs >/dev/null 2>&1 || true; git lfs install --skip-repo >/dev/null")
if not os.path.isdir(REPO_DIR):
    sh(f"GIT_LFS_SKIP_SMUDGE=1 git clone --depth 1 --branch {shlex.quote(BRANCH)} https://github.com/umer630/Approx-Ai.git {REPO_DIR}")
else:
    sh(f"cd {REPO_DIR} && GIT_LFS_SKIP_SMUDGE=1 git fetch --depth 1 origin {shlex.quote(BRANCH)} && git reset --hard FETCH_HEAD")
TRAINING = f"{REPO_DIR}/training"
print(subprocess.run(["git", "-C", REPO_DIR, "log", "--oneline", "-1"], capture_output=True, text=True).stdout)
""")
code("""
#@title 4 · Restore + SHA-256-verify the dataset, install pinned training libraries
rc = subprocess.run([sys.executable, "-m", "datahub.dist", "restore", "--models", "nick-4.8", "--drive-dir", f"{ROOT}/datasets"], cwd=TRAINING).returncode
if rc != 0:
    raise RuntimeError("Dataset restore/verification failed — nothing was rebuilt. See the message above.")
subprocess.run([sys.executable, "-m", "datahub.dist", "verify", "--models", "nick-4.8"], cwd=TRAINING, check=True)
subprocess.run([sys.executable, "-m", "datahub", "approve", "--models", "nick-4.8"], cwd=TRAINING, check=True)
sh(f"cd {TRAINING} && {sys.executable} -u colab/colab_pipeline.py deps")   # pinned deps + real 4-bit kernel check
""")
code("""
#@title 5 · Checkpoint compatibility (stops on any mismatch — never mixes runs or architectures)
import hashlib
RUN_DIR = f"{ROOT}/pipeline/nick-4.8/runs/{RUN_ID}"
OUT = f"{RUN_DIR}/train_output"
cks = sorted((p for p in glob.glob(f"{OUT}/checkpoint-*") if os.path.exists(f"{p}/trainer_state.json")), key=lambda p: int(p.rsplit("-", 1)[1]))
if not cks:
    raise SystemExit(f"No checkpoint found in {OUT}. Not starting from zero without your decision.")
ck = cks[-1]
st, ac, stamp = (json.load(open(f"{ck}/{f}")) for f in ("trainer_state.json", "adapter_config.json", "approx_run.json"))
man = json.load(open(f"{TRAINING}/datasets/nick-4.8/build/manifest.json"))
want_train = man["files"]["train.jsonl"]["sha256"]
checks = {
    "train data SHA-256 matches the checkpoint": stamp.get("train_sha256") == want_train,
    "base model": stamp.get("base_model") == EXPECT["base_model"],
    "base revision": stamp.get("base_model_revision") == EXPECT["revision"] and EXPECT["revision"] in ac.get("base_model_name_or_path", EXPECT["revision"]),
    "LoRA r / alpha": (ac["r"], ac["lora_alpha"]) == (EXPECT["lora_r"], EXPECT["lora_alpha"]),
    "LoRA target modules": set(ac["target_modules"]) == EXPECT["targets"],
    "schedule: max_steps 5286": st["max_steps"] == EXPECT["max_steps"],
    "batch size 1 (× 16 accumulation)": st["train_batch_size"] == EXPECT["train_batch_size"],
    "adapter weights present": os.path.getsize(f"{ck}/adapter_model.safetensors") > 0,
    "optimizer + scheduler + RNG state present": all(os.path.exists(f"{ck}/{f}") for f in ("optimizer.pt", "scheduler.pt", "rng_state.pth")),
}
for k, v in checks.items():
    print(("OK   " if v else "FAIL ") + k)
evals = [h for h in st["log_history"] if "eval_loss" in h]
print(f"\\nnewest checkpoint: {ck}\\nstep {st['global_step']}/{st['max_steps']} · epoch {st['epoch']:.3f} · last eval loss {evals[-1]['eval_loss'] if evals else '-'}")
if not all(checks.values()):
    raise SystemExit("INCOMPATIBLE CHECKPOINT — training NOT started. Nothing was changed.")
state = json.load(open(f"{ROOT}/pipeline/runs/{RUN_ID}/state.json"))["models"]["nick-4.8"]
print("pipeline state:", state["status"], "· attempts", state["attempts"])
if not (state["status"] in ("paused", "running", "interrupted", "failed") and state.get("attempts", 0) > 0):
    raise SystemExit(f"Pipeline state '{state['status']}' would not resume this run — training NOT started.")
""")
code("""
#@title 6 · Safety: never run two trainers on the same checkpoints
recent = [p for p in glob.glob(f"{OUT}/train_phases.jsonl") if time.time() - os.path.getmtime(p) < 20 * 60]
if recent:
    raise SystemExit("ANOTHER SESSION WROTE TO THIS RUN < 20 MIN AGO — not starting a second trainer. Use cell 8 to watch it.")
print("No other active trainer; ready to resume from", os.path.basename(ck))
""")
code("""
#@title 7 · Start training in the background (resumes from the newest checkpoint)
env = dict(os.environ, PYTHONUNBUFFERED="1")
if USE_CLEAN_EVAL:
    cm = json.load(open(f"{TRAINING}/datasets/dist/nick-4.8-clean-eval/manifest.json"))
    env.update(APPROX_EVAL_FILE=f"{TRAINING}/datasets/dist/nick-4.8-clean-eval/eval.jsonl",
               APPROX_EVAL_SHA256=cm["files"]["eval.jsonl"]["sha256"], APPROX_EVAL_MAX=str(PERIODIC_EVAL_RECORDS))
    print(f"eval: clean set {cm['files']['eval.jsonl']['records']} records (periodic sample {PERIODIC_EVAL_RECORDS})")
cmd = [sys.executable, "-u", "training/run_all.py", "--models", "nick-4.8", "--run-id", RUN_ID, "--skip-restore",
       "--time-budget-minutes", str(TIME_BUDGET_MINUTES), "--work-dir", f"{ROOT}/pipeline", "--models-dir", f"{ROOT}/models"]
LOG = f"/content/run_all_{time.strftime('%Y%m%dT%H%M%S')}.log"
print("$", " ".join(shlex.quote(c) for c in cmd), "\\nlog:", LOG)
PROC = subprocess.Popen(cmd, cwd=REPO_DIR, env=env, stdout=open(LOG, "w"), stderr=subprocess.STDOUT, start_new_session=True)
print("trainer launcher pid", PROC.pid, "— continue with cell 8")
""")
code("""
#@title 8 · Live monitor (step, losses, GPU memory, checkpoints, ETA) — keep this cell running
import threading
def tail():
    with open(LOG) as f:
        while PROC.poll() is None:
            line = f.readline()
            if not line:
                time.sleep(2); continue
            if any(k in line for k in ("BLOCKED", "Error", "error", "REFUSED", "resuming from", "PAUSED", "Traceback", "OutOfMemory")):
                print("LOG:", line.rstrip(), flush=True)
threading.Thread(target=tail, daemon=True).start()
subprocess.run([sys.executable, f"{TRAINING}/colab/monitor_run.py", "--out", OUT, "--pid", str(PROC.pid), "--every", "120"])
print("launcher exit code:", PROC.wait(), {0: "COMPLETED", 3: "PAUSED (checkpoint saved) — Run all again to continue"}.get(PROC.returncode, "see log"))
print(open(LOG).read()[-3000:])
""")
code("""
#@title 9 · After the run completes: verify the adapter, compare with checkpoint-200 on the clean sets
FINAL = f"{OUT}/adapter"
if not os.path.exists(f"{FINAL}/adapter_model.safetensors"):
    raise SystemExit("No final adapter yet (training not finished). Run all again later to continue.")
REP = f"{RUN_DIR}/verification"; os.makedirs(REP, exist_ok=True)
sh(f"cd {TRAINING} && {sys.executable} -u verify_adapter.py --adapter {shlex.quote(FINAL)} | tee {shlex.quote(REP)}/verify.log")
C200 = f"{OUT}/checkpoint-200" if os.path.exists(f"{OUT}/checkpoint-200") else None
for split in ("eval", "test"):
    f = f"{TRAINING}/datasets/dist/nick-4.8-clean-eval/{split}.jsonl"
    for name, ad in (("final", FINAL), ("checkpoint-200", C200)):
        if ad:
            sh(f"cd {TRAINING} && {sys.executable} -u tools/eval_checkpoint.py --adapter {shlex.quote(ad)} --eval {f} --out {REP}/{name}_{split}.json")
print(open(f"{FINAL}/verification.json").read()[:3000] if os.path.exists(f"{FINAL}/verification.json") else "verification.json missing")
""")
nb = {"cells": cells, "metadata": {"accelerator": "GPU", "colab": {"gpuType": "T4", "provenance": []},
                                   "kernelspec": {"display_name": "Python 3", "name": "python3"}, "language_info": {"name": "python"}},
      "nbformat": 4, "nbformat_minor": 0}
(HERE / "nick_4_8_resume_t4.ipynb").write_text(json.dumps(nb, indent=1, ensure_ascii=False) + "\n")
print("wrote", HERE / "nick_4_8_resume_t4.ipynb", len(cells), "cells")
