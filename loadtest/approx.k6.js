// Approx AI load test (Grafana k6). The run's settings come from the server (CONFIG_FILE, written by runner.mjs):
// target URL, ramping-vus stages, request-rate cap and abort thresholds. Only Approx's own read-only endpoints are
// requested; response bodies are discarded. Virtual users are simulated clients, not people.
import http from 'k6/http';
import { sleep } from 'k6';

const cfg = JSON.parse(open(__ENV.CONFIG_FILE));
const base = cfg.target_url.replace(/\/$/, '');
const weighted = [];
for (const e of cfg.endpoints) for (let i = 0; i < e.weight; i++) weighted.push(e);

export const options = {
  scenarios: {
    main: {
      executor: 'ramping-vus', startVUs: 0, gracefulRampDown: '10s', gracefulStop: '10s',
      stages: cfg.stages.map((s) => ({ duration: `${s.duration_s}s`, target: s.target })),
    },
  },
  rps: cfg.rps_cap,                                   // hard ceiling on requests per second for the whole test
  discardResponseBodies: true,
  userAgent: 'ApproxAI-LoadTest/1 (k6)',
  summaryTrendStats: ['avg', 'p(95)', 'p(99)', 'max'],
  thresholds: {
    // k6's own (whole-test) abort; runner.mjs also aborts on two consecutive bad windows.
    http_req_failed: [{ threshold: `rate<${cfg.thresholds.abort_err_pct / 100}`, abortOnFail: true, delayAbortEval: '30s' }],
    http_req_duration: [{ threshold: `p(95)<${cfg.thresholds.abort_p95_ms}`, abortOnFail: true, delayAbortEval: '30s' }],
  },
};

export default function () {
  const e = weighted[(__VU * 7 + __ITER) % weighted.length];
  http.get(base + e.path, { tags: { name: e.name }, timeout: `${cfg.thresholds.request_timeout_s}s`, headers: { 'x-approx-load-test': cfg.id } });
  sleep(0.5 + Math.random() * 0.5);
}
