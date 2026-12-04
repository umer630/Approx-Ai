# Approx media worker — free image and video generation on a GPU you control

Approx makes images and videos through one of these back ends (the first one available is used):

| Order | Back end | Image | Video | Cost | What you add |
|---|---|---|---|---|---|
| 1 | Hosted image service: Cloudflare Workers AI | ✅ | — | Free daily allowance (10,000 "neurons"/day on the Workers Free plan; resets 00:00 UTC). No card needed for the free plan. | Vercel: `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` |
| 2 | **Approx media worker** (this folder) on Kaggle / Colab / your PC | ✅ | ✅ | Free (Kaggle gives a weekly GPU quota; Colab's free T4 is available when Google has capacity) | An admin API key with scope `media:worker` — nothing in Vercel |
| 3 | The server's existing model key (image/video models) | ✅ | ✅ | **Needs billing** on that account: on a free key the image quota is 0 and no video model is listed | — |

Hosted free text-to-**video** APIs do not exist in a usable form: the Hugging Face free monthly credit was withdrawn
(October 2026), and the hosted video models elsewhere are paid. Free video therefore means running an open model yourself — the worker.

## How the worker connects (no tunnel, no open port)
The worker only makes outgoing HTTPS requests: it asks Approx for the next job, reports progress, uploads the file in
2 MB parts and asks Approx to verify it (size, SHA-256 and real file type). People see the real progress in the chat.
If no worker has called in during the last 2 minutes, Approx does not send it jobs and says so.

## 1. Create the worker key (once)
Sign in to Approx as an administrator → Settings → Developer → API keys → New key → scope **media:worker**.
Copy the key once; it is shown only then. Never paste it into a chat or commit it.

## 2a. Run on Kaggle (free GPU quota)
1. kaggle.com → Create → New Notebook. Settings: **Accelerator: GPU T4 x2** (or P100), **Internet: on**.
2. Add-ons → Secrets → add `APPROX_WORKER_KEY` with the key (Kaggle keeps it out of the notebook).
3. Run:
```python
!pip -q install "diffusers==0.33.1" "transformers==4.46.3" "accelerate==1.1.1" "peft==0.13.2" "imageio==2.36.1" "imageio-ffmpeg==0.5.1" "huggingface-hub==0.30.2" "safetensors" "sentencepiece" "ftfy"
!wget -q https://raw.githubusercontent.com/umer630/Approx-Ai/main/workers/media/approx_media_worker.py
import os
from kaggle_secrets import UserSecretsClient
os.environ["APPROX_WORKER_KEY"] = UserSecretsClient().get_secret("APPROX_WORKER_KEY")
os.environ["APPROX_URL"] = "https://approx-ai.vercel.app"
!python approx_media_worker.py --profile gpu --idle-exit 3600
```
(`--idle-exit 3600` stops after an hour without jobs so the weekly quota is not wasted.)

## 2b. Run on Google Colab (free T4 when available)
Runtime → Change runtime type → T4 GPU. Store the key under 🔑 Secrets as `APPROX_WORKER_KEY`, then use the same cell
with `from google.colab import userdata; os.environ["APPROX_WORKER_KEY"] = userdata.get("APPROX_WORKER_KEY")`.

## 2c. Your own PC with an NVIDIA GPU (≥ 8 GB VRAM for video)
```bash
python -m venv .venv && . .venv/bin/activate
pip install torch --index-url https://download.pytorch.org/whl/cu124
pip install -r workers/media/requirements.txt
export APPROX_URL=https://approx-ai.vercel.app APPROX_WORKER_KEY=...   # never commit it
python workers/media/approx_media_worker.py --profile gpu
```

## Models and licences
| Profile | Image | Video | Hardware |
|---|---|---|---|
| `gpu` | SDXL base 1.0 + SDXL-Lightning 4-step (CreativeML Open RAIL++-M) — 1024², ~5–10 s on a T4 | Wan2.1 T2V 1.3B (Apache-2.0) — 832×480, 33 frames (~2 s), ~8 GB VRAM; several minutes on a T4 | NVIDIA GPU |
| `cpu` | SD 1.5 (epiCRealism, CreativeML Open RAIL-M) — 512² | AnimateDiff-Lightning 4-step on the same base — 256², 16 frames | any CPU; slow, for testing |

The Open RAIL licences allow commercial use with use-based restrictions (no unlawful, harmful or deceptive use);
read them before offering the service publicly.

## Measured (2026-12-04, `cpu` profile, 4 CPU cores, no GPU)
| Run | Result |
|---|---|
| `--selftest image` | real 512×512 PNG, 20 steps, 299 s including the first model load |
| `--selftest video` | real 256×256 MP4 (H.264, 16 frames, 2 s), 153 s |
| Worker against a local Approx server, through the chat API | image job: queued → claimed → progress 2…99 % → uploaded → verified → shown in the chat (≈ 100 s); video job the same (≈ 80 s); `/api/status` then reports both as available via the worker |

The `gpu` profile (SDXL-Lightning, Wan 2.1) was **not** run here — this machine has no GPU. Its first run downloads
several GB of model weights on Kaggle/Colab before the first job finishes.

## Test without a server
```bash
python approx_media_worker.py --profile cpu --selftest image --out test.png
python approx_media_worker.py --profile cpu --selftest video --out test.mp4
```
