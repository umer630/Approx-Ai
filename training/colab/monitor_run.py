"""Live progress of a Nick 4.8 run, read only from files the trainer really writes (train_phases.jsonl, checkpoints)
plus nvidia-smi. Nothing is estimated except the ETA, which is computed from the measured step times of THIS session.

    python training/colab/monitor_run.py --out <run>/train_output [--pid PID] [--every 60] [--once]
Exits when the trainer process (--pid) has exited, printing its final status.
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import time
from datetime import datetime, timezone
from pathlib import Path


def _t(s: str) -> float:
    return datetime.strptime(s, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc).timestamp()


def snapshot(out: Path) -> dict:
    ph = []
    f = out / "train_phases.jsonl"
    if f.exists():
        for line in f.read_text(encoding="utf-8", errors="replace").splitlines():
            try:
                ph.append(json.loads(line))
            except json.JSONDecodeError:
                pass
    # only this session (after the last resume decision) counts for speed/ETA
    last_start = max((i for i, p in enumerate(ph) if p.get("phase") == "resume_decision"), default=-1)
    sess = ph[last_start + 1:] if last_start >= 0 else ph
    logs = [p for p in sess if p.get("phase") == "log"]
    train = [p for p in logs if "loss" in p and "step" in p]
    evals = [p for p in ph if p.get("phase") == "log" and "eval_loss" in p]
    max_steps = next((p.get("max_steps") for p in reversed(ph) if p.get("max_steps")), None)
    run_info = next((p for p in reversed(ph) if p.get("phase") == "trainer_started"), {})
    max_steps = max_steps or run_info.get("max_steps")
    resume = next((p for p in reversed(ph) if p.get("phase") == "resume_decision"), {})
    ckpts = sorted((int(p.name.split("-")[-1]), p) for p in out.glob("checkpoint-*")
                   if p.name.split("-")[-1].isdigit() and (p / "trainer_state.json").exists())
    if ckpts and not max_steps:
        max_steps = json.loads((ckpts[-1][1] / "trainer_state.json").read_text()).get("max_steps")
    step = train[-1]["step"] if train else (ckpts[-1][0] if ckpts else 0)
    rate = eta_h = None
    if len(train) >= 3:
        # seconds per optimizer step over this session, excluding time spent in evaluation passes
        dt = _t(train[-1]["t"]) - _t(train[0]["t"])
        eval_secs = sum(p.get("eval_runtime", 0) for p in evals if _t(train[0]["t"]) <= _t(p["t"]) <= _t(train[-1]["t"]))
        n = train[-1]["step"] - train[0]["step"]
        if n > 0 and dt > 0:
            rate = (dt - eval_secs) / n
            if max_steps:
                remaining = max_steps - step
                save_every = 200
                evals_left = remaining // save_every
                last_eval = evals[-1].get("eval_runtime") if evals else None
                eta_h = (remaining * rate + evals_left * (last_eval or 0)) / 3600
    gpu = None
    if shutil.which("nvidia-smi"):
        r = subprocess.run(["nvidia-smi", "--query-gpu=name,memory.used,memory.total,utilization.gpu", "--format=csv,noheader"],
                           capture_output=True, text=True)
        gpu = r.stdout.strip() or None
    last = ph[-1] if ph else {}
    peak = next((p.get("peak_gpu_mem_gb") for p in reversed(ph) if p.get("phase") == "step_completed"), None)
    return {"gpu": gpu, "peak_gpu_mem_gb": peak, "step": step, "max_steps": max_steps,
            "train_loss": train[-1]["loss"] if train else None,
            "eval_loss": evals[-1]["eval_loss"] if evals else None, "eval_at_step": evals[-1].get("step") if evals else None,
            "resumed_from": resume.get("checkpoint"), "latest_checkpoint": ckpts[-1][1].name if ckpts else None,
            "checkpoints": [c[1].name for c in ckpts], "sec_per_step": round(rate, 1) if rate else None,
            "eta_hours": round(eta_h, 1) if eta_h is not None else None, "last_phase": last.get("phase"), "last_phase_at": last.get("t"),
            "steps_this_session": (train[-1]["step"] - train[0]["step"] + 1) if train else 0}


def line(s: dict) -> str:
    pct = f"{100 * s['step'] / s['max_steps']:.1f}%" if s["max_steps"] else "?"
    return (f"[{time.strftime('%H:%M:%S')}] step {s['step']}/{s['max_steps']} ({pct}) · train loss {s['train_loss']} · "
            f"eval loss {s['eval_loss']} (step {s['eval_at_step']}) · {s['sec_per_step']} s/step · ETA {s['eta_hours']} h · "
            f"ckpt {s['latest_checkpoint']} · GPU {s['gpu']} (peak {s['peak_gpu_mem_gb']} GB) · last {s['last_phase']}")


def alive(pid: int | None) -> bool:
    if not pid:
        return True
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    st = Path(f"/proc/{pid}/stat")
    return not (st.exists() and st.read_text().split()[2] == "Z")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    ap.add_argument("--pid", type=int, default=0)
    ap.add_argument("--every", type=int, default=60)
    ap.add_argument("--once", action="store_true")
    a = ap.parse_args()
    out = Path(a.out)
    while True:
        s = snapshot(out)
        print(line(s), flush=True)
        if a.once:
            print(json.dumps(s, indent=1))
            return
        if not alive(a.pid):
            status = out / "train_status.json"
            print("trainer process has exited ·", status.read_text() if status.exists() else "no train_status.json", flush=True)
            print(json.dumps(s, indent=1))
            return
        time.sleep(a.every)


if __name__ == "__main__":
    main()
