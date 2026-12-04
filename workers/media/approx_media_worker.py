#!/usr/bin/env python3
"""Approx media worker — makes real images and videos with open-source models on a GPU you control, for Approx AI.

It PULLS jobs from your Approx server over HTTPS (no public address, port or tunnel is needed), reports progress,
uploads the finished file in 2 MB parts and lets the server verify it (size, SHA-256, file type). It never invents a
result: if a model fails, the job is reported as failed with the reason.

Free places to run it: a Kaggle notebook (free GPU quota each week), Google Colab (free T4 when available), or any PC
with an NVIDIA GPU. The CPU profile works without a GPU but is slow (minutes per small image/clip) — it exists for
testing the whole path.

Authentication: an Approx API key with the 'media:worker' scope, created by an administrator in Approx
(Settings → Developer → API keys). Pass it in the APPROX_WORKER_KEY environment variable — never in code or a notebook
cell that you share.

  APPROX_URL=https://approx-ai.vercel.app APPROX_WORKER_KEY=... python approx_media_worker.py --profile gpu
  python approx_media_worker.py --profile cpu --selftest image --out test.png      # no server: one local generation

Models (all downloaded from Hugging Face on first use; licences allow commercial use with their usage restrictions):
  gpu  image: stabilityai/stable-diffusion-xl-base-1.0 + ByteDance/SDXL-Lightning 4-step (CreativeML Open RAIL++-M)
       video: Wan-AI/Wan2.1-T2V-1.3B-Diffusers (Apache-2.0), ~8 GB VRAM, 480p
  cpu  image: emilianJR/epiCRealism (SD 1.5, CreativeML Open RAIL-M), small sizes
       video: the same base + ByteDance/AnimateDiff-Lightning 4-step motion adapter (CreativeML Open RAIL-M)
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import platform
import socket
import sys
import tempfile
import time
import traceback
import urllib.error
import urllib.request

PROFILES = {
    "gpu": {
        "image": {"pipeline": "sdxl-lightning", "base": "stabilityai/stable-diffusion-xl-base-1.0", "lora": ("ByteDance/SDXL-Lightning", "sdxl_lightning_4step_lora.safetensors"),
                  "steps": 4, "size": (1024, 1024)},
        "video": {"pipeline": "wan", "model": "Wan-AI/Wan2.1-T2V-1.3B-Diffusers", "steps": 30, "frames": 33, "fps": 16, "size": (832, 480)},
    },
    "cpu": {
        "image": {"pipeline": "sd15", "base": "emilianJR/epiCRealism", "steps": 20, "size": (512, 512)},
        "video": {"pipeline": "animatediff-lightning", "base": "emilianJR/epiCRealism", "adapter": ("ByteDance/AnimateDiff-Lightning", "animatediff_lightning_4step_diffusers.safetensors"),
                  "steps": 4, "frames": 16, "fps": 8, "size": (256, 256)},
    },
}
NEGATIVE = "low quality, blurry, distorted, deformed, watermark, text, logo, extra limbs"


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


class Approx:
    """Minimal client for the Approx media worker API (standard library only)."""

    def __init__(self, url: str, key: str, worker: dict, kinds: list[str], models: dict):
        self.url, self.key, self.worker, self.kinds, self.models = url.rstrip("/"), key, worker, kinds, models

    def _req(self, method, path, body=None, raw: bytes | None = None, ctype="application/json", timeout=60):
        data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
        req = urllib.request.Request(self.url + path, data=data, method=method, headers={
            "Authorization": f"Bearer {self.key}", "Content-Type": ctype, "X-Approx-Worker": self.worker["id"], "User-Agent": "approx-media-worker/1"})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return json.loads(r.read() or b"{}")
        except urllib.error.HTTPError as e:
            detail = e.read().decode("utf-8", "replace")[:500]
            raise RuntimeError(f"HTTP {e.code} on {path}: {detail}") from None

    def _base(self, extra=None):
        return {"worker": self.worker, "kinds": self.kinds, "models": self.models, **(extra or {})}

    def claim(self):
        return self._req("POST", "/api/v1/media-worker/claim", self._base()).get("job")

    def progress(self, job_id, pct, stage):
        try:
            return self._req("POST", f"/api/v1/media-worker/jobs/{job_id}/progress", self._base({"progress": pct, "stage": stage})).get("cancelled", False)
        except Exception as e:  # progress is best effort; the result upload is what counts
            log("progress report failed:", e)
            return False

    def upload(self, job_id, data: bytes, mime: str, chunk: int, model: str):
        parts = [data[i:i + chunk] for i in range(0, len(data), chunk)]
        for n, part in enumerate(parts):
            for attempt in range(4):
                try:
                    self._req("PUT", f"/api/v1/media-worker/jobs/{job_id}/parts/{n}", raw=part, ctype="application/octet-stream", timeout=120)
                    break
                except Exception as e:
                    if attempt == 3:
                        raise
                    log(f"part {n} upload failed ({e}); retrying"); time.sleep(2 ** attempt)
        return self._req("POST", f"/api/v1/media-worker/jobs/{job_id}/complete", self._base({
            "parts": len(parts), "size": len(data), "sha256": hashlib.sha256(data).hexdigest(), "mime": mime, "model": model}))

    def fail(self, job_id, error: str, retryable=False):
        try:
            self._req("POST", f"/api/v1/media-worker/jobs/{job_id}/fail", self._base({"error": error[:300], "retryable": retryable}))
        except Exception as e:
            log("could not report the failure:", e)


class Models:
    """Loads each pipeline once, on first use, and keeps it in memory."""

    def __init__(self, profile: str, device: str):
        import torch
        self.torch, self.profile, self.cfg, self.device = torch, profile, PROFILES[profile], device
        self.dtype = torch.float16 if device == "cuda" else torch.float32
        self.pipes = {}

    def describe(self):
        c = self.cfg
        return {"image": c["image"].get("base"), "video": c["video"].get("model") or c["video"].get("base")}

    def _image_pipe(self):
        if "image" in self.pipes:
            return self.pipes["image"]
        c, torch = self.cfg["image"], self.torch
        if c["pipeline"] == "sdxl-lightning":
            from diffusers import EulerDiscreteScheduler, StableDiffusionXLPipeline
            from huggingface_hub import hf_hub_download
            pipe = StableDiffusionXLPipeline.from_pretrained(c["base"], torch_dtype=self.dtype, variant="fp16" if self.device == "cuda" else None)
            pipe.load_lora_weights(hf_hub_download(*c["lora"])); pipe.fuse_lora()
            pipe.scheduler = EulerDiscreteScheduler.from_config(pipe.scheduler.config, timestep_spacing="trailing")
            self.guidance = 0.0
        else:
            from diffusers import StableDiffusionPipeline
            pipe = StableDiffusionPipeline.from_pretrained(c["base"], torch_dtype=self.dtype, safety_checker=None, requires_safety_checker=False)
            self.guidance = 7.0
        pipe = pipe.to(self.device)
        pipe.set_progress_bar_config(disable=True)
        self.pipes["image"] = pipe
        return pipe

    def _video_pipe(self):
        if "video" in self.pipes:
            return self.pipes["video"]
        c, torch = self.cfg["video"], self.torch
        if c["pipeline"] == "wan":
            from diffusers import AutoencoderKLWan, WanPipeline
            vae = AutoencoderKLWan.from_pretrained(c["model"], subfolder="vae", torch_dtype=torch.float32)
            pipe = WanPipeline.from_pretrained(c["model"], vae=vae, torch_dtype=self.dtype)
            if self.device == "cuda":
                pipe.enable_model_cpu_offload()   # fits a 15 GB T4 together with the text encoder
            else:
                pipe = pipe.to(self.device)
            self.vguidance = 5.0
        else:
            from diffusers import AnimateDiffPipeline, EulerDiscreteScheduler, MotionAdapter
            from huggingface_hub import hf_hub_download
            from safetensors.torch import load_file
            adapter = MotionAdapter().to(self.device, self.dtype)
            adapter.load_state_dict(load_file(hf_hub_download(*c["adapter"]), device=self.device))
            pipe = AnimateDiffPipeline.from_pretrained(c["base"], motion_adapter=adapter, torch_dtype=self.dtype, safety_checker=None).to(self.device)
            pipe.scheduler = EulerDiscreteScheduler.from_config(pipe.scheduler.config, timestep_spacing="trailing", beta_schedule="linear")
            self.vguidance = 1.0
        pipe.set_progress_bar_config(disable=True)
        self.pipes["video"] = pipe
        return pipe

    def _size(self, c, aspect):
        w, h = c["size"]
        if aspect in ("9:16",) and w > h:
            w, h = h, w
        if aspect == "1:1":
            w = h = min(w, h)
        return w, h

    def image(self, prompt, aspect, on_progress):
        c = self.cfg["image"]
        on_progress(2, "loading"); pipe = self._image_pipe()
        w, h = self._size(c, aspect or "1:1")
        steps = c["steps"]
        cb = lambda p, i, t, kw: (on_progress(5 + int(90 * (i + 1) / steps), "generating"), kw)[1]
        out = pipe(prompt=prompt, negative_prompt=NEGATIVE if self.guidance > 1 else None, num_inference_steps=steps, guidance_scale=self.guidance,
                   width=w, height=h, callback_on_step_end=cb).images[0]
        on_progress(96, "encoding")
        buf = io.BytesIO(); out.save(buf, format="PNG")
        return buf.getvalue(), "image/png", f"{c.get('base')} {w}x{h} {steps} steps"

    def video(self, prompt, aspect, on_progress):
        from diffusers.utils import export_to_video
        c = self.cfg["video"]
        on_progress(2, "loading"); pipe = self._video_pipe()
        w, h = self._size(c, aspect or "16:9")
        steps = c["steps"]
        cb = lambda p, i, t, kw: (on_progress(5 + int(85 * (i + 1) / steps), "generating"), kw)[1]
        kw = dict(prompt=prompt, negative_prompt=NEGATIVE if self.vguidance > 1 else None, num_inference_steps=steps, guidance_scale=self.vguidance,
                  num_frames=c["frames"], width=w, height=h, callback_on_step_end=cb)
        frames = pipe(**kw).frames[0]
        on_progress(92, "encoding")
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "out.mp4")
            export_to_video(frames, path, fps=c["fps"])
            data = open(path, "rb").read()
        return data, "video/mp4", f"{c.get('model') or c.get('base')} {w}x{h} {c['frames']} frames {steps} steps"


def gpu_info():
    try:
        import torch
        if torch.cuda.is_available():
            p = torch.cuda.get_device_properties(0)
            return {"name": p.name, "vram_gb": round(p.total_memory / 2**30, 1), "cuda": torch.version.cuda}
    except Exception:
        pass
    return {"name": "none (CPU)"}


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--profile", choices=list(PROFILES), default=None, help="gpu (default when CUDA is available) or cpu")
    ap.add_argument("--kinds", default=os.environ.get("APPROX_WORKER_KINDS", "image,video"), help="what this worker makes: image,video")
    ap.add_argument("--once", action="store_true", help="handle at most one job, then exit")
    ap.add_argument("--idle-exit", type=int, default=0, help="exit after this many seconds without a job (0 = never)")
    ap.add_argument("--selftest", choices=["image", "video"], help="generate one item locally without a server")
    ap.add_argument("--prompt", default="A small green leaf on a white table, soft morning light")
    ap.add_argument("--out", default=None)
    a = ap.parse_args()

    import torch
    device = "cuda" if torch.cuda.is_available() else "cpu"
    profile = a.profile or ("gpu" if device == "cuda" else "cpu")
    if profile == "gpu" and device != "cuda":
        sys.exit("The gpu profile needs an NVIDIA GPU (none found). Use --profile cpu to test without a GPU.")
    models = Models(profile, device)
    log(f"profile={profile} device={device} gpu={gpu_info()}")

    if a.selftest:
        t0 = time.time()
        fn = models.image if a.selftest == "image" else models.video
        data, mime, desc = fn(a.prompt, None, lambda p, s: log(f"{s} {p}%"))
        out = a.out or ("selftest.png" if a.selftest == "image" else "selftest.mp4")
        open(out, "wb").write(data)
        log(f"wrote {out}: {len(data)} bytes {mime} sha256={hashlib.sha256(data).hexdigest()} in {time.time() - t0:.0f}s ({desc})")
        return

    url, key = os.environ.get("APPROX_URL", "").strip(), os.environ.get("APPROX_WORKER_KEY", "").strip()
    if not url or not key:
        sys.exit("Set APPROX_URL and APPROX_WORKER_KEY (an Approx API key with the media:worker scope).")
    kinds = [k for k in a.kinds.split(",") if k in ("image", "video")]
    worker = {"id": os.environ.get("APPROX_WORKER_ID") or f"media-{socket.gethostname()}"[:80], "name": f"Approx media worker ({profile})",
              "gpu": gpu_info(), "runtime": {"python": platform.python_version(), "torch": torch.__version__, "profile": profile}}
    api = Approx(url, key, worker, kinds, models.describe())
    log(f"worker {worker['id']} polling {url} for {kinds}")
    idle_since, delay = time.time(), 5
    while True:
        try:
            job = api.claim()
        except Exception as e:
            log("claim failed:", e); time.sleep(min(60, delay)); delay = min(60, delay * 2); continue
        delay = 5
        if not job:
            if a.idle_exit and time.time() - idle_since > a.idle_exit:
                log("idle limit reached; exiting"); return
            time.sleep(5); continue
        idle_since = time.time()
        jid = job["id"]
        log(f"job {jid}: {job['kind']} — {job['prompt'][:80]!r}")
        last = {"t": 0}

        def on_progress(pct, stage):
            if time.time() - last["t"] > 3 or pct >= 90:
                last["t"] = time.time()
                if api.progress(jid, pct, stage):
                    raise KeyboardInterrupt("cancelled")
        try:
            fn = models.image if job["kind"] == "image" else models.video
            data, mime, desc = fn(job["prompt"], job.get("aspect"), on_progress)
            on_progress(97, "uploading")
            r = api.upload(jid, data, mime, int(job.get("chunk_bytes") or 2 * 1024 * 1024), desc)
            log(f"job {jid} done: {len(data)} bytes → file {r.get('file_id')}")
        except KeyboardInterrupt as e:
            if str(e) == "cancelled":
                log(f"job {jid} was cancelled on the server")
            else:
                api.fail(jid, "The media worker was stopped.", retryable=True); raise
        except Exception as e:
            oom = "out of memory" in str(e).lower()
            log(f"job {jid} failed: {e}"); traceback.print_exc()
            api.fail(jid, "The GPU ran out of memory for this request." if oom else f"The media worker could not create this: {type(e).__name__}: {str(e)[:200]}", retryable=oom)
        if a.once:
            return


if __name__ == "__main__":
    main()
