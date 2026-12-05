"""Read a running Kaggle notebook's live log (Server-Sent Events) for a while and print the lines that match a pattern.
    python kaggle_logs.py --slug USER/slug [--seconds 60] [--pattern PROGRESS]"""
import argparse, json, os, re, time
from kagglesdk import KaggleClient, KaggleEnv
from kagglesdk.kernels.types.kernels_api_service import ApiGetKernelSessionLogsStreamRequest

ap = argparse.ArgumentParser()
ap.add_argument("--slug", required=True)
ap.add_argument("--seconds", type=int, default=60)
ap.add_argument("--pattern", default="PROGRESS|Error|Traceback|BLOCKED|REFUSED|resuming|PAUSED|APPROX_PHASE")
a = ap.parse_args()
user, slug = a.slug.split("/", 1)
rx = re.compile(a.pattern)
with KaggleClient(env=KaggleEnv.PROD, api_token=os.environ.get("KAGGLE_API_TOKEN", "proxy-injected")) as k:
    r = ApiGetKernelSessionLogsStreamRequest(); r.user_name, r.kernel_slug = user, slug; r.wait_for_logs_url_seconds = 30
    dl = k.kernels.kernels_api_client.get_kernel_session_logs_stream(r)
    resp = getattr(dl, "response", None) or getattr(dl, "_response", None) or dl
    t0 = time.time()
    it = resp.iter_lines(decode_unicode=True) if hasattr(resp, "iter_lines") else iter(str(resp).splitlines())
    for line in it:
        if line and rx.search(line):
            print(line[:600], flush=True)
        if time.time() - t0 > a.seconds:
            break
