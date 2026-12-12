"""Stateless continuation of the Nick 4.8 Kaggle run — one "tick" decides and does the next safe action.

    python training/kaggle/nick48_advance.py tick [--dry-run] [--min-idle-minutes N] [--log-seconds S]

Everything is read from Kaggle on every tick (no local state file), so any scheduler can run it: a GitHub Actions
cron (independent of Claude), a Claude scheduled task, or a person. Two schedulers running it cannot double-launch:
a launch is skipped when the target notebook already ran after the finished one, or when a session is running.

Decision table (the newest-run notebook of SLUGS is "latest"):
  RUNNING / QUEUED       → read the live log, report step / loss / GPU and VERIFY the session: GPU present, resumed from
                           the expected checkpoint, and step advancing; a stale log (no progress for 40 min) is an alert.
  finished, "completed"  → report; never launch again. Final evaluation/testing is a separate step; Ready is never set here.
  finished, otherwise    → find the newest valid checkpoint in its output (else in the other notebook's output), check
                           its trainer_state.json, then launch the other notebook with that output attached and
                           EXPECT_STEP = that step (the session refuses any other checkpoint and never starts at step 0
                           when one exists). Retries a failed session at most MAX_ATTEMPTS times, never retries
                           checkpoint/compatibility refusals, and waits for the weekly GPU quota when it is low.

Exit codes: 0 ok / nothing to do · 1 alert (stalled, blocked, needs a person) · 2 configuration error.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import tempfile
import threading
import time
from datetime import datetime, timezone
from pathlib import Path

import requests

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import kaggle_runner as kr  # noqa: E402
import nick48_kaggle as nk  # noqa: E402
from ckpt_tools import CKPT_REQUIRED  # noqa: E402
from kagglesdk.kernels.types.kernels_api_service import (ApiGetKernelSessionLogsStreamRequest,  # noqa: E402
                                                         ApiListKernelSessionOutputRequest, ApiListKernelsRequest)
from kagglesdk.kernels.types.kernels_enums import KernelsListViewType  # noqa: E402

MAX_ATTEMPTS = 3
NO_RETRY = {"incompatible_checkpoint", "unexpected_checkpoint", "no_valid_checkpoint", "refused", "seed_failed"}
ACTIVE = {"RUNNING", "QUEUED", "NEW", "CANCEL_REQUESTED"}
STALL_MINUTES = 40
CKPT_RX = re.compile(r"(?:^|/)train_output/checkpoint-(\d+)/([^/]+)$")


def retrying(fn, *args, tries: int = 4, wait: int = 45):
    """Kaggle answers bursts with 429 and occasionally 5xx: back off and retry instead of failing the tick."""
    for i in range(tries):
        try:
            return fn(*args)
        except requests.HTTPError as e:
            code = e.response.status_code if e.response is not None else 0
            if code != 429 and code < 500 or i == tries - 1:
                raise
            time.sleep(wait * (i + 1))


def say(kind: str, **kw) -> None:
    print(f"{kind} " + json.dumps(kw, default=str), flush=True)


def now() -> datetime:
    return datetime.now(timezone.utc)


def parse_ts(s: str | None) -> datetime | None:
    if not s:
        return None
    return datetime.fromisoformat(s.replace("Z", "+00:00"))


def last_runs() -> dict[str, datetime]:
    with kr.client() as k:
        r = ApiListKernelsRequest()
        r.group = KernelsListViewType.PROFILE
        r.page_size = 50
        r.search = "approx-nick48-train"
        res = k.kernels.kernels_api_client.list_kernels(r)
    out = {}
    for x in res.kernels:
        # The SDK has returned both "owner/slug" and a bare "slug" in `ref`; accept either (and fall back to `slug`).
        ref = str(getattr(x, "ref", "") or "")
        slug = ref.rsplit("/", 1)[-1] or str(getattr(x, "slug", "") or "")
        if slug in nk.SLUGS and x.last_run_time:
            t = x.last_run_time
            out[slug] = t if isinstance(t, datetime) else parse_ts(str(t))
            if out[slug].tzinfo is None:
                out[slug] = out[slug].replace(tzinfo=timezone.utc)
    return out


def output_files(slug: str) -> dict[str, str]:
    """file name → download URL of the notebook's latest finished version."""
    files, token = {}, None
    with kr.client() as k:
        while True:
            r = ApiListKernelSessionOutputRequest()
            r.user_name, r.kernel_slug = nk.USER, slug
            r.page_size = 200
            if token:
                r.page_token = token
            res = k.kernels.kernels_api_client.list_kernel_session_output(r)
            files.update({f.file_name: f.url for f in res.files})
            token = res.next_page_token
            if not token:
                return files


def log_tail(slug: str, n: int = 40, seconds: int = 45) -> None:
    """A failed session: print the end of Kaggle's own session log, so the cause is visible in the tick output."""
    lines, err = [], []

    def reader():
        try:
            with kr.client() as k:
                r = ApiGetKernelSessionLogsStreamRequest()
                r.user_name, r.kernel_slug = nk.USER, slug
                r.wait_for_logs_url_seconds = 30
                dl = k.kernels.kernels_api_client.get_kernel_session_logs_stream(r)
                resp = getattr(dl, "response", None) or getattr(dl, "_response", None) or dl
                for line in resp.iter_lines(decode_unicode=True):
                    if line:
                        lines.append(line)
        except Exception as e:  # noqa: BLE001
            err.append(f"{type(e).__name__}: {e}"[:200])

    t = threading.Thread(target=reader, daemon=True)
    t.start()
    t.join(seconds)
    text = []
    for line in list(lines):
        try:
            ev = json.loads(line[line.index("{"):]) if line.startswith("data:") else None
            text.append(str(ev.get("data", "")) if isinstance(ev, dict) else line)
        except Exception:  # noqa: BLE001
            text.append(line)
    tail = [x for x in "\n".join(text).splitlines() if x.strip()][-n:]
    print("LOG_TAIL_BEGIN", slug, f"lines={len(text)}", f"stream_error={err[0] if err else None}", flush=True)
    for x in tail:
        print("  | " + x[:400], flush=True)
    print("LOG_TAIL_END", flush=True)


def fetch_json(url: str):
    r = requests.get(url, timeout=120)
    r.raise_for_status()
    return r.json()


def output_checkpoints(files: dict[str, str]) -> list[dict]:
    """Complete checkpoints in an output listing, newest first, each verified by its trainer_state.json."""
    by_step: dict[int, dict[str, str]] = {}
    for name, url in files.items():
        m = CKPT_RX.search(name)
        if m:
            by_step.setdefault(int(m.group(1)), {})[m.group(2)] = url
    found = []
    for step in sorted(by_step, reverse=True):
        names = by_step[step]
        missing = [f for f in CKPT_REQUIRED if f not in names]
        rec = {"step": step, "sealed": "checkpoint_manifest.json" in names, "missing": missing, "ok": False}
        if not missing:
            try:
                st = fetch_json(names["trainer_state.json"])
                rec["ok"] = st.get("global_step") == step and st.get("max_steps") == nk.MAX_STEPS
                rec["trainer_state"] = {"global_step": st.get("global_step"), "max_steps": st.get("max_steps")}
            except Exception as e:  # noqa: BLE001
                rec["error"] = f"{type(e).__name__}: {e}"[:200]
        found.append(rec)
    return found


def live_log(slug: str, seconds: int) -> dict:
    """Merge every PROGRESS record of the running session's log (the stream replays the log, then follows it)."""
    merged, lines, err = {}, [], []

    def reader():
        try:
            with kr.client() as k:
                r = ApiGetKernelSessionLogsStreamRequest()
                r.user_name, r.kernel_slug = nk.USER, slug
                r.wait_for_logs_url_seconds = 30
                dl = k.kernels.kernels_api_client.get_kernel_session_logs_stream(r)
                resp = getattr(dl, "response", None) or getattr(dl, "_response", None) or dl
                for line in resp.iter_lines(decode_unicode=True):
                    if line and "PROGRESS" in line:
                        lines.append(line)
        except Exception as e:  # noqa: BLE001 - stream resets are normal; whatever was read is used
            err.append(f"{type(e).__name__}: {e}"[:200])

    t = threading.Thread(target=reader, daemon=True)
    t.start()
    t.join(seconds)
    for line in list(lines):
        try:
            ev = json.loads(line[line.index("{"):]) if line.startswith("data:") else None
            text = ev["data"] if ev else line
            merged.update(json.loads(text[text.index("PROGRESS") + 9:].strip()))
        except Exception:  # noqa: BLE001
            continue
    return {"progress": merged, "records": len(lines), "stream_error": err[0] if err else None}


def watch(slug: str, started: datetime | None, seconds: int) -> int:
    lv = live_log(slug, seconds)
    p, live = lv["progress"], lv["progress"].get("live") or {}
    gpu = (live.get("gpu") or p.get("gpu") or "")
    resume = p.get("resume_step") or 0
    step = live.get("step")
    last_at = parse_ts(live.get("last_phase_at"))
    report = {"slug": slug, "session_no": p.get("session_no"), "status": p.get("status"), "gpu": gpu.split("\n")[0] or None,
              "resume_from": p.get("resume_from"), "resume_step": resume, "expect_step": p.get("expect_step"),
              "compat": p.get("compat"), "step": step, "max_steps": live.get("max_steps"),
              "train_loss": live.get("train_loss"), "eval_loss": live.get("eval_loss"), "eval_at_step": live.get("eval_at_step"),
              "last_progress_at": live.get("last_phase_at"), "sec_per_step": live.get("sec_per_step"),
              "checkpoints": live.get("checkpoints"), "last_checkpoint_verified": p.get("checkpoint_verified"),
              "log_records": lv["records"], "stream_error": lv["stream_error"]}
    say("LIVE", **report)
    if p.get("status") in NO_RETRY or p.get("status") in ("no_gpu", "no_internet", "no_checkpoint"):
        say("ALERT", reason=f"session is stopping: {p.get('status')}: {p.get('reason')}")
        return 1
    if step is not None and "T4" in gpu and step > resume:
        if p.get("expect_step") is not None and p.get("resume_step") != p.get("expect_step"):
            say("ALERT", reason=f"resumed at {p.get('resume_step')} but checkpoint-{p.get('expect_step')} was handed over")
            return 1
        stale = last_at and (now() - last_at).total_seconds() > STALL_MINUTES * 60
        if stale:
            say("ALERT", reason=f"RUNNING but no training progress since {live.get('last_phase_at')}")
            return 1
        say("VERIFIED", detail=f"real GPU training: step {step} > resume step {resume} on {gpu.split(',')[0]}")
        return 0
    age = (now() - started).total_seconds() / 60 if started else 0
    if age > 75:
        say("ALERT", reason=f"session started {age:.0f} min ago but no training step is visible in the live log yet")
        return 1
    say("SETUP", detail=f"session started {age:.0f} min ago; setup/model download in progress, no step yet")
    return 0


def quota() -> tuple[int, str | None]:
    from kagglesdk import KaggleClient, KaggleEnv  # noqa: F401
    from kagglesdk.kernels.types.kernels_api_service import ApiGetAcceleratorQuotaStatisticsRequest
    with kr.client() as k:
        q = k.kernels.kernels_api_client.get_accelerator_quota_statistics(ApiGetAcceleratorQuotaStatisticsRequest()).gpu_quota
    left = (q.total_time_allowed - q.time_used - q.time_reserved).total_seconds() / 60
    refresh = getattr(q, "next_refresh_time", None) or getattr(q, "refresh_time", None)
    return int(min(nk.SESSION_MINUTES, left - 45)), str(refresh) if refresh else None


def tick(dry_run: bool, min_idle: int, log_seconds: int) -> int:
    runs = retrying(last_runs)
    if not runs:
        say("ALERT", reason="no Nick 4.8 Kaggle notebook found for this account")
        return 1
    latest = max(runs, key=runs.get)
    other = nk.SLUGS[1] if latest == nk.SLUGS[0] else nk.SLUGS[0]
    st = retrying(kr.status, f"{nk.USER}/{latest}")
    say("STATE", latest=latest, last_run=runs[latest], kaggle_status=st["status"], failure=st["failure_message"] or None)
    if st["status"] in ACTIVE:
        return watch(latest, runs[latest], log_seconds)

    files = retrying(output_files, latest)
    if str(st["status"]).upper() in ("ERROR", "FAILED", "CANCEL_ACKNOWLEDGED"):
        log_tail(latest)
    if "progress.json" not in files:          # output not published yet, or lost: never treat that as "no checkpoint"
        age_h = (now() - runs[latest]).total_seconds() / 3600
        if age_h > 15:                        # started > 15 h ago (12 h session limit + 3 h for Kaggle to publish)
            say("ALERT", reason=f"{latest} finished ({st['status']}) but its output has no progress.json — not launching")
            return 1
        say("WAIT", detail=f"{latest} finished ({st['status']}); its output is not published yet")
        return 0
    prog = fetch_json(files["progress.json"])
    status = prog.get("status") or "unknown"
    live = prog.get("live") or {}
    say("FINISHED", slug=latest, status=status, reason=prog.get("reason"), exit_code=prog.get("exit_code"),
        session_no=prog.get("session_no"), resume_step=prog.get("resume_step"), last_step=live.get("step"),
        train_loss=live.get("train_loss"), eval_loss=live.get("eval_loss"), handover_step=prog.get("handover_step"),
        rejected=prog.get("rejected_checkpoints"), ended=prog.get("ended"))
    if status == "completed":
        say("COMPLETED", detail="all steps done; final evaluation/testing is next. Nick 4.8 is NOT marked Ready by this tool.",
            final_adapter=prog.get("final_adapter"))
        return 0
    if status in NO_RETRY:
        say("ALERT", reason=f"{status}: {prog.get('reason')} — not retried automatically")
        return 1
    ended = parse_ts(prog.get("ended"))
    if min_idle and ended and (now() - ended).total_seconds() < min_idle * 60:
        say("WAIT", detail=f"session ended {ended:%H:%M}Z; leaving the handover to the primary scheduler for {min_idle} min")
        return 0

    # newest valid checkpoint: this session's output first, then the other notebook's (if it is not running)
    source, cks = latest, output_checkpoints(files)
    valid = [c for c in cks if c["ok"]]
    if not valid and other in runs:
        ost = retrying(kr.status, f"{nk.USER}/{other}")
        if ost["status"] in ACTIVE:
            say("ALERT", reason=f"{other} is {ost['status']} while {latest} is the newest run — not launching")
            return 1
        source, ocks = other, output_checkpoints(retrying(output_files, other))
        cks += ocks
        valid = [c for c in ocks if c["ok"]]
    say("CHECKPOINTS", source=source, found=[{k: c.get(k) for k in ("step", "ok", "sealed", "missing", "error")} for c in cks])

    progressed = status == "paused" and valid and valid[0]["step"] > (prog.get("resume_step") or 0)
    attempt = 1 if progressed else int(prog.get("attempt") or 1) + 1
    if attempt > MAX_ATTEMPTS:
        say("ALERT", reason=f"{MAX_ATTEMPTS} sessions in a row made no progress (last: {status}: {prog.get('reason')}) — stopped")
        return 1
    if any(not c["ok"] for c in cks) and not valid:
        say("ALERT", reason="checkpoints exist but none is valid — refusing to start from step 0")
        return 1
    # step 0 only when no checkpoint exists anywhere AND the finished session never had one to resume from
    fresh = not cks and not prog.get("resume_step") and not prog.get("checkpoint") and not prog.get("handover_step")
    if not valid and not fresh:
        say("ALERT", reason="the last session had a checkpoint but no valid one is in any output — refusing to start from step 0")
        return 1
    expect = valid[0]["step"] if valid else None
    target = other if source == latest else latest

    minutes, refresh = retrying(quota)
    if minutes < 60:
        say("WAIT", detail=f"weekly GPU quota too low ({minutes + 45} min left); next refresh {refresh}")
        return 0
    runs2 = retrying(last_runs)                     # another scheduler may have launched meanwhile
    if runs2.get(target) and runs2[target] > runs[latest]:
        say("SKIP", detail=f"{target} was already launched at {runs2[target]:%H:%M}Z by another scheduler")
        return 0
    plan = {"target": target, "attach": f"{nk.USER}/{source}" if valid else None, "expect_step": expect, "fresh": fresh,
            "session_no": int(prog.get("session_no") or 1) + 1, "attempt": attempt, "minutes": minutes}
    say("PLAN", **plan)
    if dry_run:
        if expect is not None:
            import nick48_backup as nb
            say("BACKUP", step=expect, exists=nb.dataset_exists(f"{nb.PREFIX}{expect}"),
                detail="a real run backs it up (private Kaggle dataset, SHA-256 verified) before launching")
        say("DRY_RUN", detail="nothing pushed")
        return 0
    if expect is not None:            # durable private copy of the handed-over checkpoint first; no launch without it
        import nick48_backup as nb
        try:
            rc = nb.backup(source, expect)
        except Exception as e:  # noqa: BLE001
            rc, why = 1, f"{type(e).__name__}: {e}"[:300]
        else:
            why = "backup returned an error"
        if rc != 0:
            say("ALERT", reason=f"checkpoint-{expect} could not be backed up and verified ({why}) — not launching; "
                                f"the next run retries")
            return 1
    with tempfile.TemporaryDirectory() as td:
        nb = Path(td) / "s.ipynb"
        nk.build(nb, {}, minutes, fresh=fresh, session_no=plan["session_no"], attempt=attempt, expect_step=expect,
                 source=plan["attach"])
        a = argparse.Namespace(notebook=str(nb), slug=f"{nk.USER}/{target}", title=target, gpu=True, internet=True,
                               timeout=12 * 3600, kernel_source=[plan["attach"]] if plan["attach"] else [])
        kr.push(a)
    for _ in range(20):                     # confirm Kaggle accepted and started it; training is verified on later ticks
        time.sleep(30)
        s2 = retrying(kr.status, f"{nk.USER}/{target}")
        if s2["status"] in ACTIVE or s2["status"] in kr.TERMINAL:
            break
    say("LAUNCHED", slug=target, kaggle_status=s2["status"], failure=s2["failure_message"] or None)
    return 0 if s2["status"] in ACTIVE else 1


def main() -> None:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    t = sub.add_parser("tick")
    t.add_argument("--dry-run", action="store_true", help="decide and report, push nothing")
    t.add_argument("--min-idle-minutes", type=int, default=0,
                   help="fallback schedulers: only hand over when the finished session ended at least this long ago")
    t.add_argument("--log-seconds", type=int, default=150, help="how long to read the live log of a running session")
    a = ap.parse_args()
    if not (os.environ.get("KAGGLE_API_TOKEN") or (os.environ.get("KAGGLE_USERNAME") and os.environ.get("KAGGLE_KEY"))):
        say("ALERT", reason="no Kaggle credential: set the KAGGLE_API_TOKEN secret (or KAGGLE_USERNAME + KAGGLE_KEY)")
        sys.exit(2)
    sys.exit(tick(a.dry_run, a.min_idle_minutes, a.log_seconds))


if __name__ == "__main__":
    main()
