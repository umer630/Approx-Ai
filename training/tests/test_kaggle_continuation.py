"""Nick 4.8 Kaggle continuation: checkpoint seal/verify, the session script's checkpoint selection, and every
decision of the stateless tick (no network: the Kaggle API is replaced by fakes)."""
import json
import os
import struct
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

K = Path(__file__).resolve().parents[1] / "kaggle"
sys.path.insert(0, str(K))
os.environ.setdefault("KAGGLE_API_TOKEN", "test-placeholder")
import ckpt_tools as ct  # noqa: E402
import nick48_advance as adv  # noqa: E402
import nick48_kaggle as nk  # noqa: E402


def make_ckpt(root: Path, step: int, max_steps: int = 5286) -> Path:
    d = root / "pipeline" / "nick-4.8" / "runs" / "approx-nick-k1" / "train_output" / f"checkpoint-{step}"
    d.mkdir(parents=True)
    header = json.dumps({"w": {"dtype": "F16", "shape": [2], "data_offsets": [0, 4]}}).encode()
    (d / "adapter_model.safetensors").write_bytes(struct.pack("<Q", len(header)) + header + b"\0" * 4)
    (d / "adapter_config.json").write_text(json.dumps({"r": 16}))
    (d / "trainer_state.json").write_text(json.dumps({"global_step": step, "max_steps": max_steps}))
    for f in ("optimizer.pt", "scheduler.pt", "rng_state.pth"):
        (d / f).write_bytes(os.urandom(64))
    return d


# ---------- ckpt_tools ----------
def test_valid_checkpoint_seals_and_verifies(tmp_path):
    d = make_ckpt(tmp_path, 200)
    assert ct.ckpt_verify(str(d)) == {"step": 200, "ok": True, "problems": [], "sealed": False}
    man = ct.ckpt_seal(str(d))
    assert man["step"] == 200 and set(man["files"]) == set(ct.CKPT_REQUIRED)
    assert ct.ckpt_verify(str(d))["ok"] and ct.ckpt_verify(str(d))["sealed"]


@pytest.mark.parametrize("damage, expect", [
    (lambda d: (d / "optimizer.pt").unlink(), "missing or empty optimizer.pt"),
    (lambda d: (d / "trainer_state.json").write_text(json.dumps({"global_step": 199})), "global_step 199"),
    (lambda d: (d / "adapter_model.safetensors").write_bytes(b"\xff" * 16), "safetensors header invalid"),
    (lambda d: (d / "trainer_state.json").write_text("{"), "unreadable"),
])
def test_damaged_checkpoint_is_rejected(tmp_path, damage, expect):
    d = make_ckpt(tmp_path, 200)
    damage(d)
    r = ct.ckpt_verify(str(d))
    assert not r["ok"] and any(expect in p for p in r["problems"])


def test_manifest_detects_silent_corruption(tmp_path):
    d = make_ckpt(tmp_path, 400)
    ct.ckpt_seal(str(d))
    (d / "scheduler.pt").write_bytes(os.urandom(64))          # same size, different bytes
    r = ct.ckpt_verify(str(d))
    assert not r["ok"] and r["problems"] == ["checksum mismatch: scheduler.pt"]


def test_newest_valid_skips_a_broken_newest(tmp_path):
    make_ckpt(tmp_path, 200)
    bad = make_ckpt(tmp_path, 400)
    (bad / "rng_state.pth").unlink()
    path, results = ct.newest_valid(str(tmp_path))
    assert path.endswith("checkpoint-200") and [r["step"] for r in results] == [400, 200]


def test_settled_waits_for_quiet_files(tmp_path):
    d = make_ckpt(tmp_path, 200)
    assert not ct.ckpt_settled(str(d), quiet_seconds=60)
    old = datetime.now().timestamp() - 120
    for f in d.iterdir():
        os.utime(f, (old, old))
    assert ct.ckpt_settled(str(d), quiet_seconds=60)


# ---------- session script, step 2 (checkpoint selection) run against real files ----------
def run_step2(tmp_path, inputs, expect_step=None, fresh=False):
    nb = tmp_path / "s.ipynb"
    nk.build(nb, {}, 600, fresh=fresh, session_no=2, expect_step=expect_step, source="u/a")
    src = json.loads(nb.read_text())["cells"][0]["source"]
    tools, session = src.split("\nimport os, sys, json, glob, shutil", 1)
    step2 = session[session.index("# 2 · checkpoint"):session.index("# 3 · compatibility gate")]
    work, inp = tmp_path / "work", tmp_path / "input"
    for step, damage in inputs:
        d = make_ckpt(inp / "prev", step)
        if damage:
            (d / "optimizer.pt").unlink()
    saved = {}

    class Stop(Exception):
        pass

    def stop(status, why):
        saved.update(status=status, reason=why)
        raise Stop

    g = {}
    exec(tools, g)                                             # noqa: S102 - the embedded tool code under test
    g.update(save=lambda **kw: saved.update(kw), stop=stop, RUN_ID="approx-nick-k1", EXPECT_STEP=expect_step,
             FRESH=fresh, SEED={}, WORK=str(work), OUT=f"{work}/nick-4.8/runs/approx-nick-k1/train_output",
             STATE=f"{work}/runs/approx-nick-k1/state.json")
    code = step2.replace('"/kaggle/input"', repr(str(inp))).replace("f\"/kaggle/input/", f"f\"{inp}/")
    try:
        exec("import os, json, glob, shutil\n" + code, g)      # noqa: S102
    except Stop:
        pass
    return saved, work


def test_session_resumes_from_newest_valid_and_seals_the_copy(tmp_path):
    saved, work = run_step2(tmp_path, [(200, False), (470, False)], expect_step=470)
    assert saved["checkpoint"] == "checkpoint-470" and "status" not in saved
    copy = work / "nick-4.8/runs/approx-nick-k1/train_output/checkpoint-470"
    assert ct.ckpt_verify(str(copy)) == {"step": 470, "ok": True, "problems": [], "sealed": True}


def test_session_refuses_a_different_checkpoint_than_handed_over(tmp_path):
    saved, _ = run_step2(tmp_path, [(200, False), (470, True)], expect_step=470)
    assert saved["status"] == "unexpected_checkpoint"


def test_session_never_starts_at_zero_when_a_checkpoint_exists(tmp_path):
    saved, _ = run_step2(tmp_path, [(200, True)], fresh=True)
    assert saved["status"] == "no_valid_checkpoint"


def test_session_without_input_and_without_fresh_stops(tmp_path):
    saved, _ = run_step2(tmp_path, [])
    assert saved["status"] == "no_checkpoint"


# ---------- stateless tick ----------
T0 = datetime(2026, 12, 5, 8, 27, tzinfo=timezone.utc)


class FakeKaggle:
    def __init__(self, runs, status, outputs, quota=600, backup_rc=0):
        self.runs, self.status, self.outputs, self.quota_min, self.pushed = runs, status, outputs, quota, []
        self.backup_rc, self.backups = backup_rc, []

    def install(self, mp):
        mp.setattr(adv, "last_runs", lambda: dict(self.runs))
        mp.setattr(adv.kr, "status", lambda slug: {"status": self.status[slug.split("/")[1]], "failure_message": ""})
        mp.setattr(adv, "output_files", lambda slug: self.outputs[slug]["files"])
        mp.setattr(adv, "fetch_json", self.fetch)
        mp.setattr(adv, "quota", lambda: (self.quota_min, "2026-12-12"))
        mp.setattr(adv.time, "sleep", lambda s: None)
        mp.setattr(adv.kr, "push", self.push)
        mp.setattr(adv.nk, "build", lambda nb, seed, minutes, **kw: self.pushed.append(dict(kw, minutes=minutes)))
        import nick48_backup
        mp.setattr(nick48_backup, "backup", self.backup)

    def backup(self, slug, step):
        self.backups.append((slug, step))
        if isinstance(self.backup_rc, Exception):
            raise self.backup_rc
        return self.backup_rc

    def fetch(self, url):
        return json.loads(url[len("json:"):])

    def push(self, a):
        self.pushed[-1].update(slug=a.slug, sources=a.kernel_source)
        self.runs[a.slug.split("/")[1]] = T0 + timedelta(hours=11)
        self.status[a.slug.split("/")[1]] = "RUNNING"


def out(progress=None, ckpts=(), broken=()):
    files = {}
    if progress is not None:
        files["progress.json"] = "json:" + json.dumps(progress)
    for step in ckpts:
        for f in ct.CKPT_REQUIRED:
            if step in broken and f == "optimizer.pt":
                continue
            files[f"pipeline/nick-4.8/runs/approx-nick-k1/train_output/checkpoint-{step}/{f}"] = (
                "json:" + json.dumps({"global_step": step, "max_steps": 5286}) if f == "trainer_state.json" else "url")
    return {"files": files}


A, B = nk.SLUGS
PAUSED = {"status": "paused", "resume_step": None, "ended": "2026-12-05T18:40:00Z", "live": {"step": 470}}


def test_paused_session_hands_over_to_the_other_notebook(monkeypatch):
    fk = FakeKaggle({A: T0}, {A: "COMPLETE"}, {A: out(PAUSED, [470])})
    fk.install(monkeypatch)
    assert adv.tick(False, 0, 1) == 0
    p = fk.pushed[0]
    assert p["slug"] == f"{nk.USER}/{B}" and p["sources"] == [f"{nk.USER}/{A}"]
    assert (p["expect_step"], p["fresh"], p["session_no"], p["attempt"]) == (470, False, 2, 1)


def test_failed_session_without_checkpoint_reuses_the_other_output(monkeypatch):
    fk = FakeKaggle({A: T0, B: T0 + timedelta(hours=11)}, {A: "COMPLETE", B: "ERROR"},
                    {A: out(PAUSED, [470]), B: out({"status": "failed", "resume_step": 470, "session_no": 2})})
    fk.install(monkeypatch)
    assert adv.tick(False, 0, 1) == 0
    p = fk.pushed[0]
    assert p["slug"] == f"{nk.USER}/{B}" and p["sources"] == [f"{nk.USER}/{A}"] and p["expect_step"] == 470
    assert p["attempt"] == 2 and p["fresh"] is False


def test_no_checkpoint_anywhere_restarts_at_step_zero(monkeypatch):
    fk = FakeKaggle({A: T0}, {A: "ERROR"}, {A: out({"status": "failed"})})
    fk.install(monkeypatch)
    assert adv.tick(False, 0, 1) == 0
    assert fk.pushed[0]["fresh"] is True and fk.pushed[0]["sources"] == []


def test_invalid_checkpoints_never_lead_to_step_zero(monkeypatch):
    fk = FakeKaggle({A: T0}, {A: "COMPLETE"}, {A: out(PAUSED, [470], broken=[470])})
    fk.install(monkeypatch)
    assert adv.tick(False, 0, 1) == 1 and fk.pushed == []


@pytest.mark.parametrize("prog, code", [
    ({"status": "completed", "final_adapter": True}, 0),
    ({"status": "incompatible_checkpoint", "reason": "lora"}, 1),
    ({"status": "failed", "attempt": 3, "resume_step": 470}, 1),
])
def test_terminal_cases_never_launch(monkeypatch, prog, code):
    fk = FakeKaggle({A: T0}, {A: "COMPLETE"}, {A: out(prog, [470])})
    fk.install(monkeypatch)
    assert adv.tick(False, 0, 1) == code and fk.pushed == []


def test_low_quota_waits(monkeypatch):
    fk = FakeKaggle({A: T0}, {A: "COMPLETE"}, {A: out(PAUSED, [470])}, quota=30)
    fk.install(monkeypatch)
    assert adv.tick(False, 0, 1) == 0 and fk.pushed == []


def test_second_scheduler_does_not_double_launch(monkeypatch):
    fk = FakeKaggle({A: T0}, {A: "COMPLETE"}, {A: out(PAUSED, [470])})
    fk.install(monkeypatch)
    calls = iter([{A: T0}, {A: T0, B: T0 + timedelta(hours=11)}])
    monkeypatch.setattr(adv, "last_runs", lambda: next(calls))
    assert adv.tick(False, 0, 1) == 0 and fk.pushed == []


def test_fallback_scheduler_leaves_a_fresh_handover_to_the_primary(monkeypatch):
    fk = FakeKaggle({A: T0}, {A: "COMPLETE"}, {A: out(dict(PAUSED, ended=adv.now().strftime("%Y-%m-%dT%H:%M:%SZ")), [470])})
    fk.install(monkeypatch)
    assert adv.tick(False, 120, 1) == 0 and fk.pushed == []


def test_dry_run_pushes_nothing(monkeypatch):
    fk = FakeKaggle({A: T0}, {A: "COMPLETE"}, {A: out(PAUSED, [470])})
    fk.install(monkeypatch)
    assert adv.tick(True, 0, 1) == 0 and fk.pushed == []


def test_missing_output_waits_then_alerts_but_never_restarts(monkeypatch):
    fk = FakeKaggle({A: adv.now() - timedelta(hours=11)}, {A: "COMPLETE"}, {A: {"files": {}}})
    fk.install(monkeypatch)
    assert adv.tick(False, 0, 1) == 0 and fk.pushed == []
    fk.runs[A] = adv.now() - timedelta(hours=16)
    assert adv.tick(False, 0, 1) == 1 and fk.pushed == []


def test_lost_checkpoint_after_progress_is_not_a_fresh_start(monkeypatch):
    fk = FakeKaggle({A: T0}, {A: "ERROR"}, {A: out({"status": "failed", "resume_step": 470})})
    fk.install(monkeypatch)
    assert adv.tick(False, 0, 1) == 1 and fk.pushed == []


def test_rate_limit_is_retried(monkeypatch):
    import requests
    monkeypatch.setattr(adv.time, "sleep", lambda s: None)
    calls = []

    def flaky():
        calls.append(1)
        if len(calls) < 3:
            r = requests.Response(); r.status_code = 429
            raise requests.HTTPError(response=r)
        return "ok"
    assert adv.retrying(flaky) == "ok" and len(calls) == 3


def test_checkpoint_is_backed_up_before_launch(monkeypatch):
    fk = FakeKaggle({A: T0}, {A: "COMPLETE"}, {A: out(PAUSED, [470])})
    fk.install(monkeypatch)
    assert adv.tick(False, 0, 1) == 0
    assert fk.backups == [(A, 470)] and len(fk.pushed) == 1


@pytest.mark.parametrize("rc", [1, RuntimeError("upload refused")])
def test_no_launch_without_a_verified_backup(monkeypatch, rc):
    fk = FakeKaggle({A: T0}, {A: "COMPLETE"}, {A: out(PAUSED, [470])}, backup_rc=rc)
    fk.install(monkeypatch)
    assert adv.tick(False, 0, 1) == 1
    assert fk.backups == [(A, 470)] and fk.pushed == []
