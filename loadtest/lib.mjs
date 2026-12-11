// Pure analysis of k6's JSON output (one JSON object per line) for the Approx load runner. Everything reported is
// computed from measured k6 points: nothing is estimated or filled in.

/** Error category for one request from its k6 tags. null = success. */
export function category(tags = {}) {
  if (tags.expected_response === 'true') return null;
  const st = Number(tags.status || 0);
  if (!st) return String(tags.error_code || '') === '1050' ? 'timeout' : 'network';
  if (st === 429) return 'rate_limited_429';
  if (st >= 500) return 'server_5xx';
  if (st >= 400) return 'client_4xx';
  return 'network';
}

const pct = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))] : null);
const r1 = (x) => (x == null ? null : Math.round(x * 10) / 10);

/** Streams k6 JSON lines into per-bucket aggregates. Feed lines with add(); read with series() / summary(). */
export class Aggregator {
  constructor({ durationS, stages = [], bucketS = null } = {}) {
    this.bucketS = bucketS || Math.max(5, Math.ceil(durationS / 150));
    this.stages = stages; this.t0 = null; this.b = new Map(); this.ep = new Map(); this.errors = {};
    this.all = []; this.lastT = null; this.maxVus = 0;
  }
  add(line) {
    if (!line || line[0] !== '{') return;
    let o; try { o = JSON.parse(line); } catch { return; }
    if (o.type !== 'Point') return;
    const t = Date.parse(o.data.time); if (!Number.isFinite(t)) return;
    if (this.t0 == null) this.t0 = t;
    this.lastT = Math.max(this.lastT ?? t, t);
    const k = Math.max(0, Math.floor((t - this.t0) / 1000 / this.bucketS));
    const b = this.b.get(k) || { d: [], vus: 0, err: 0, cats: {}, epErr: {}, epD: {} };
    this.b.set(k, b);
    if (o.metric === 'vus') { b.vus = Math.max(b.vus, o.data.value); this.maxVus = Math.max(this.maxVus, o.data.value); return; }
    if (o.metric !== 'http_req_duration') return;
    const tags = o.data.tags || {}; const v = o.data.value; const name = tags.name || 'other';
    b.d.push(v); this.all.push(v);
    const e = this.ep.get(name) || { d: [], err: 0 }; this.ep.set(name, e); e.d.push(v);
    (b.epD[name] ||= []).push(v);
    const c = category(tags);
    if (c) { b.err++; e.err++; b.cats[c] = (b.cats[c] || 0) + 1; b.epErr[name] = (b.epErr[name] || 0) + 1; this.errors[c] = (this.errors[c] || 0) + 1; }
  }
  stageAt(offsetS) {
    let acc = 0;
    for (let i = 0; i < this.stages.length; i++) { acc += this.stages[i].duration_s; if (offsetS < acc) return `${i + 1}/${this.stages.length} · ${this.stages[i].name}`; }
    return this.stages.length ? 'After the last stage (graceful stop)' : null;
  }
  /** Buckets in time order. `complete` = drop the last (still filling) bucket. */
  series({ complete = false } = {}) {
    const keys = [...this.b.keys()].sort((a, b) => a - b); if (complete) keys.pop();
    return keys.map((k) => {
      const b = this.b.get(k); const d = [...b.d].sort((x, y) => x - y); const s = k * this.bucketS;
      return { t: this.t0 + s * 1000, s, vus: b.vus, n: d.length, rps: r1(d.length / this.bucketS), avg: d.length ? r1(d.reduce((a, x) => a + x, 0) / d.length) : null,
        p95: r1(pct(d, 95)), p99: r1(pct(d, 99)), err: d.length ? r1((b.err / d.length) * 100) : 0, stage: this.stageAt(s + this.bucketS / 2),
        _cats: b.cats, _epErr: b.epErr, _epP95: Object.fromEntries(Object.entries(b.epD).map(([n, v]) => [n, pct(v.sort((x, y) => x - y), 95)])) };
    });
  }
  summary() {
    const d = [...this.all].sort((x, y) => x - y); const ser = this.series();
    const durS = this.t0 == null ? 0 : Math.max(1, (this.lastT - this.t0) / 1000);
    const errN = Object.values(this.errors).reduce((a, x) => a + x, 0);
    const endpoints = {};
    for (const [n, e] of this.ep) { const s = [...e.d].sort((x, y) => x - y); endpoints[n] = { n: s.length, err: e.err, avg: r1(s.reduce((a, x) => a + x, 0) / s.length), p95: r1(pct(s, 95)) }; }
    return { requests: d.length, rps_avg: r1(d.length / durS), rps_peak: ser.length ? Math.max(...ser.map((b) => b.rps)) : 0,
      avg_ms: d.length ? r1(d.reduce((a, x) => a + x, 0) / d.length) : null, p95_ms: r1(pct(d, 95)), p99_ms: r1(pct(d, 99)),
      err_pct: d.length ? r1((errN / d.length) * 100) : 0, max_vus: this.maxVus, duration_s: Math.round(durS), endpoints, errors: { ...this.errors } };
  }
}

const breach = (b, th, minN) => b.n >= minN && (b.err > th.abort_err_pct || (b.p95 ?? 0) > th.abort_p95_ms);

/** Two consecutive bad windows (after warm-up, with enough requests) = the system broke here. */
export function findBreakpoint(series, th, { warmupS = 30, minN = 10 } = {}) {
  for (let i = 0; i < series.length; i++) {
    const b = series[i]; if (b.s < warmupS || !breach(b, th, minN)) continue;
    const next = series[i + 1];
    if (next && !breach(next, th, minN)) continue;               // a single bad window is noise
    const ok = series.slice(0, i).filter((x) => !breach(x, th, minN)).map((x) => x.vus);
    const errEp = Object.entries(b._epErr || {}).sort((x, y) => y[1] - x[1])[0];
    const slowEp = Object.entries(b._epP95 || {}).sort((x, y) => (y[1] ?? 0) - (x[1] ?? 0))[0];
    const cat = Object.entries(b._cats || {}).sort((x, y) => y[1] - x[1])[0];
    const byErr = b.err > th.abort_err_pct;
    return { found: true, at: b.t, offset_s: b.s, stage: b.stage, vus: b.vus, endpoint: (byErr ? errEp?.[0] : slowEp?.[0]) || null,
      category: byErr ? cat?.[0] || 'network' : 'latency', err_pct: b.err, p95_ms: b.p95, max_vus_ok: ok.length ? Math.max(...ok) : 0 };
  }
  return { found: false };
}

/** Live check used while k6 runs: abort when the last two complete windows both breach a threshold. */
export function shouldAbort(series, th, opts = {}) {
  const c = series.filter((b) => b.s >= (opts.warmupS ?? 30));
  if (c.length < 2) return null;
  const [a, b] = c.slice(-2);
  if (!breach(a, th, opts.minN ?? 10) || !breach(b, th, opts.minN ?? 10)) return null;
  return b.err > th.abort_err_pct ? `error rate ${b.err}% above the ${th.abort_err_pct}% limit (${b.stage})` : `p95 latency ${b.p95} ms above the ${th.abort_p95_ms} ms limit (${b.stage})`;
}

/** What is sent to the server: buckets without the private helper fields. */
export const publicSeries = (series) => series.map(({ _cats, _epErr, _epP95, ...b }) => b);
