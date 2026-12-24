// Inference providers. Each model family maps to an OpenAI-compatible chat-completions endpoint
// (e.g. vLLM / TGI serving Qwen2.5-3B-Instruct + the Nick LoRA adapter, or any compatible
// authorized hosted endpoint). Configured ONLY via environment variables:
//
//   APPROX_MODEL_<FAMILY>_URL   e.g. APPROX_MODEL_NICK_URL=http://inference:8000/v1
//   APPROX_MODEL_<FAMILY>_KEY   optional bearer key (server-side only — never shipped to clients)
//   APPROX_MODEL_<FAMILY>_NAME  upstream model name (e.g. nick-4.8-lora)
//   APPROX_MODEL_DEFAULT_*      fallback for families without their own config
//
// If nothing is configured the provider reports `unavailable` — it never fabricates answers.
// The dev simulator (APPROX_DEV_PROVIDER=1) exists only for local development and automated
// tests, and every reply it produces is explicitly labelled as simulated.
import { greetingStream, neutralizeGreeting } from '../greetingguard.js';
import { config } from '../config.js';
import { lifecycleOf, lifecycleCached, gateServed, LABELS, autoActivate } from '../lifecycle.js';
import { HttpError } from '../http.js';
import { modeParams } from '../catalog.js';
import { getActive, activeProblem, resolveServingVersion, VERSION_RE } from '../registry.js';
import { catalogModel } from '../catalog.js';
import { ollamaRun, lalaHealthCached, lastLalaHealth } from './ollama.js';
import { reportNick } from '../transform.js';

/** Lala 3.5 (and any future Ollama-served model): served by the Approx Ollama gateway, not an OpenAI-style upstream. */
export const isOllamaModel = (model) => catalogModel(model?.id)?.provider === 'ollama';
export const LALA_VERSION = '3.5';

// "Managed" upstream = the Approx inference server, which serves ONLY registry-activated adapter versions
// and is addressed as <model-id>@<version>. Setting APPROX_MODEL_<FAMILY>_NAME marks the upstream as an
// external endpoint with its own model name (e.g. vLLM with a manually configured LoRA): unmanaged.
/** Gaga 1.5: internal emergency fallback on a hosted, OpenAI-compatible API. The key lives only in the server
 *  environment (GAGA_API_KEY, or GEMINI_API_KEY); the vendor is never named in any user-facing response. */
export const isGagaModel = (model) => model?.id === 'gaga-1.5';
function gagaUpstream() {
  const key = (process.env.GAGA_API_KEY || process.env.GEMINI_API_KEY || '').trim();
  if (!key) return null;
  return { url: (process.env.GAGA_API_URL || 'https://generativelanguage.googleapis.com/v1beta/openai').replace(/\/$/, ''), key,
    provider: 'external', name: process.env.GAGA_MODEL || 'gemini-flash-lite-latest', managed: false };
}

export function upstreamFor(model, version = null) {
  if (isOllamaModel(model)) return null;
  if (isGagaModel(model)) return gagaUpstream();
  // Per-model server (APPROX_MODEL_FAB_500X_URL) → per-family server (APPROX_MODEL_FAB_URL) → default.
  const M = String(model.id || '').toUpperCase().replace(/[^A-Z0-9]+/g, '_');
  const F = String(model.family || model.id || '').toUpperCase();
  const e = process.env;
  const pick = (suffix) => (M && e[`APPROX_MODEL_${M}_URL`] ? e[`APPROX_MODEL_${M}_${suffix}`] : e[`APPROX_MODEL_${F}_URL`] ? e[`APPROX_MODEL_${F}_${suffix}`] : e[`APPROX_MODEL_DEFAULT_${suffix}`]);
  const url = pick('URL');
  if (!url) return null;
  const explicit = pick('NAME') || '';
  // OpenAI (or any OpenAI-compatible API) as an external upstream: the key stays server-side. For api.openai.com the
  // per-model/family key falls back to OPENAI_API_KEY, so one secret can serve several Approx models.
  const isOpenAI = /^https:\/\/api\.openai\.com(\/|$)/.test(url);
  return {
    url: url.replace(/\/$/, ''),
    key: pick('KEY') || (isOpenAI ? e.OPENAI_API_KEY || '' : ''),
    provider: isOpenAI ? 'openai' : explicit ? 'external' : 'approx-inference',
    name: explicit || (version ? `${model.id}@${version}` : model.id),
    managed: !explicit,
  };
}

/** unavailable | dev-simulator | configured (external upstream) | active | no_active_version */
export function backendStatus(model) {
  if (isOllamaModel(model)) return lastLalaHealth()?.ok ? 'active' : 'unavailable';   // no simulator stand-in for Lala
  const up = upstreamFor(model);
  if (!up) return config.devProvider ? 'dev-simulator' : 'unavailable';
  if (!up.managed) return 'configured';
  if (config.registry.source === 'inference') {
    // Last known answer from the inference server (refreshed by upstreamHealth / servingVersion).
    const hit = healthCache.get(up.url)?.value;
    if (!hit) return lifecycleCached(model.id) && lifecycleCached(model.id).state !== 'ACTIVE' ? 'no_active_version' : 'configured';
    if (!hit.reachable) return 'unavailable';
    return gateServed(model.id, hit.serving?.[model.id] ?? null) ? 'active' : 'no_active_version';
  }
  return getActive(model.id) ? 'active' : 'no_active_version';
}

/**
 * The version that requests for this model are served with, or null.
 * local: this backend's registry (active.json). inference: what the managed inference server reports serving —
 * it only serves verified, validated releases and refuses adapters that fail its SHA-256 pin.
 */
export async function servingVersion(model, requested) {
  if (isOllamaModel(model)) return (await lalaHealthCached()).ok ? LALA_VERSION : null;
  const up = upstreamFor(model);
  if (config.registry.source !== 'inference' || !up || !up.managed) return resolveServingVersion(model.id, requested);
  const h = await upstreamHealth(model);
  await lifecycleOf(model.id);
  // Only the lifecycle-verified ACTIVE version may serve (a model that is merely loaded on the GPU host is not enough).
  const active = gateServed(model.id, h.reachable ? (h.serving?.[model.id] ?? null) : null);
  if (requested === undefined || requested === null || requested === '') return active;
  if (typeof requested !== 'string' || !VERSION_RE.test(requested)) throw new HttpError(400, 'invalid_version', 'version must look like 1.0.0');
  if (active !== requested) {
    throw new HttpError(409, 'model_version_not_active', `${model.id}@${requested} is not the version the inference server is serving`, { active_version: active });
  }
  return requested;
}

export function providerStatus(family) {
  const m = { family, id: family };
  if (upstreamFor(m)) return 'configured';
  if (config.devProvider) return 'dev-simulator';
  return 'unavailable';
}

const healthCache = new Map();
/** Reachability of a model's inference upstream (GET <base>/health, cached 10 s). Never throws. */
export async function upstreamHealth(model) {
  if (isOllamaModel(model)) { const h = await lalaHealthCached(); return { configured: true, managed: false, provider: 'ollama', reachable: !!h.ok, status: h.detail }; }
  const up = upstreamFor(model);
  if (!up) return { configured: false };
  const hit = healthCache.get(up.url);
  if (hit && Date.now() - hit.at < 10_000) return hit.value;
  let value;
  try {
    // Approx inference server: GET /health (serving versions). External OpenAI-compatible APIs (OpenAI, vLLM…) have no
    // /health: GET <base>/models with the server-side key answers 200 when the endpoint and the key work.
    const probe = up.managed ? `${up.url.replace(/\/v1$/, '')}/health` : `${up.url}/models`;
    const r = await fetch(probe, { signal: AbortSignal.timeout(up.managed ? 2500 : 5000), headers: up.key ? { Authorization: `Bearer ${up.key}` } : {} });
    const body = await r.json().catch(() => null);
    value = { configured: true, managed: up.managed, provider: up.provider, reachable: r.ok, status: body?.status ?? (r.ok ? 'ok' : `http_${r.status}`), serving: body?.serving ?? null, gpu: body?.gpu ?? null };
    // A VERIFIED model whose server now serves exactly that version + adapter is promoted through the full deployment
    // check (health, version, SHA-256, production release, real generation) — never activated without it.
    if (r.ok && up.managed && config.registry.source === 'inference') await autoActivate(model.id, body?.details?.[model.id], { url: up.url, key: up.key });
  } catch (e) {
    value = { configured: true, managed: up.managed, reachable: false, error: e.name };
  }
  healthCache.set(up.url, { at: Date.now(), value });
  return value;
}

/**
 * Stream a completion. Calls onDelta(text) for each chunk; resolves to { text, usage }.
 * messages: [{role, content}]
 */
export async function streamCompletion(args0) {
  // Every model output passes the neutral-greeting guard (permanent product requirement; see greetingguard.js).
  const guard = greetingStream(args0.onDelta);
  const out = await rawCompletion({ ...args0, onDelta: args0.onDelta && ((d) => guard.push(d)) });
  guard.end();
  return out && typeof out.text === 'string' ? { ...out, text: neutralizeGreeting(out.text) } : out;
}

async function rawCompletion(args) {
  const { model, mode, messages, onDelta, signal } = args;
  if (isOllamaModel(model)) return ollamaRun({ op: 'chat', messages, params: modeParams(model.id, mode) || {}, onDelta, signal });
  if (model.id !== 'nick-4.8') return upstreamCompletion(args);
  // Nick 4.8: every provider-side outcome feeds the fallback state machine (failure thresholds, recovery).
  try { const out = await upstreamCompletion(args); await reportNick(true).catch(() => {}); return out; }
  catch (e) { if (!(e?.status === 499 || signal?.aborted)) await reportNick(false, e).catch(() => {}); throw e; }
}

async function upstreamCompletion({ model, mode, version = null, messages, onDelta, signal }) {
  const up = upstreamFor(model, version);
  const params = modeParams(model.id, mode);
  if (!up) {
    if (config.devProvider) return simulate({ model, mode, version, messages, onDelta });
    throw new HttpError(503, 'model_backend_unavailable',
      `${model.name} inference backend is not configured on this server. An operator must set APPROX_MODEL_${model.family.toUpperCase()}_URL.`);
  }
  if (up.managed && !version) {
    if (config.registry.source === 'inference') {
      const h = healthCache.get(up.url)?.value;
      const lc = lifecycleCached(model.id);
      throw new HttpError(503, 'model_version_not_active', h && !h.reachable
        ? `${model.name} is offline: its inference server is unreachable.`
        : lc && lc.state !== 'ACTIVE'
          ? `${model.name} is not available yet (${LABELS[lc.state] || lc.state}).`
          : `${model.name} is not being served: the inference server reports no verified version for it.`);
    }
    const problem = activeProblem(model.id);
    throw new HttpError(503, 'model_version_not_active', problem
      ? `${model.name} is offline: ${problem}.`
      : `${model.name} has no validated version activated yet. A superadmin must activate a verified release.`);
  }
  // Time limits: the model must START answering within APPROX_FIRST_TOKEN_TIMEOUT_MS (default 25 s) and finish within
  // APPROX_MODEL_TOTAL_TIMEOUT_MS (default 55 s on serverless — Vercel stops a function at 60 s and would otherwise kill
  // the request silently, losing the answer — 180 s on a long-running server). A timeout is a real error, so the router
  // can answer with the next healthy fallback instead of leaving the user waiting.
  const firstMs = Number(process.env.APPROX_FIRST_TOKEN_TIMEOUT_MS) || 25_000;
  const totalMs = Number(process.env.APPROX_MODEL_TOTAL_TIMEOUT_MS) || (config.serverless ? 55_000 : 180_000);
  const first = new AbortController();
  const firstTimer = setTimeout(() => first.abort(), firstMs);
  const total = AbortSignal.timeout(totalMs);
  const combined = AbortSignal.any([first.signal, total, ...(signal ? [signal] : [])]);
  const timeoutError = () => new HttpError(504, 'model_backend_timeout', first.signal.aborted && !gotFirst
    ? `${model.name} did not start answering within ${Math.round(firstMs / 1000)} s` : `${model.name} did not finish within ${Math.round(totalMs / 1000)} s`);
  let gotFirst = false;
  let r;
  try {
    r = await fetch(`${up.url}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(up.key ? { Authorization: `Bearer ${up.key}` } : {}) },
      // Gaga 1.5's hosted API rejects frequency_penalty (HTTP 400): it is left out for that model only.
      body: JSON.stringify({ model: up.name, messages, stream: true, max_tokens: params.max_tokens, temperature: params.temperature,
        top_p: params.top_p, ...(isGagaModel(model) ? {} : { frequency_penalty: params.frequency_penalty }) }),
      signal: combined,
    });
  } catch (e) {
    clearTimeout(firstTimer);
    if (signal?.aborted) throw e;                                    // the person stopped it
    if (first.signal.aborted || total.aborted) throw timeoutError();
    throw new HttpError(502, 'model_backend_error', `Could not reach the ${model.name} backend`);
  }
  if (!r.ok || !r.body) { clearTimeout(firstTimer); throw new HttpError(502, 'model_backend_error', `${model.name} backend returned HTTP ${r.status}`); }

  let text = '';
  let usage = null;
  const decoder = new TextDecoder();
  let buf = '';
  try {
  for await (const chunk of r.body) {
    buf += decoder.decode(chunk, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') continue;
      try {
        const j = JSON.parse(data);
        const d = j.choices?.[0]?.delta?.content;
        if (d) { if (!gotFirst) { gotFirst = true; clearTimeout(firstTimer); } text += d; onDelta?.(d); }
        if (j.usage) usage = j.usage;
      } catch { /* ignore keep-alives */ }
    }
  }
  } catch (e) {
    if (signal?.aborted) throw e;
    if (first.signal.aborted || total.aborted) { const te = timeoutError(); te.partial = text; throw te; }
    throw e;
  } finally { clearTimeout(firstTimer); }
  return { text, usage: usage || { prompt_tokens: 0, completion_tokens: 0, reported: false } };   // reported:false → shown as "Usage unavailable"
}

async function simulate({ model, mode, version, messages, onDelta }) {
  const last = [...messages].reverse().find((m) => m.role === 'user')?.content || '';
  if (messages[0]?.content.includes('STORYBOARD_JSON_PROTOCOL')) {
    const json = JSON.stringify({ title: '[Development simulator] Example storyboard — not generated by a real model.',
      scenes: [{ scene: 1, summary: last.slice(0, 120), duration_s: 5, shots: [{ shot: 1, description: 'Simulated wide establishing shot', camera: 'static' }] }] });
    onDelta?.(json);
    return { text: json, usage: { prompt_tokens: 0, completion_tokens: 0, simulated: true } };
  }
  if (messages[0]?.content.includes('FAB500X_AGENT_PROTOCOL')) {
    // Deterministic, clearly labelled simulator proposal (tests / no-GPU development only).
    const del = /\bdelete\s+([\w./-]+)/i.exec(last)?.[1];
    const json = JSON.stringify({ summary: '[Development simulator] Example FAB 500X proposal — not generated by a real model.',
      plan: ['Inspect the project files', 'Write NOTES.md describing the instruction'],
      changes: [{ op: 'write', path: 'NOTES.md', content: `# Simulated agent note\n\nInstruction: ${last.slice(0, 200)}\n` }, ...(del ? [{ op: 'delete', path: del }] : [])],
      commands: ['npm test'], explanation: 'Simulator output: no model ran.' });
    onDelta?.(json);
    return { text: json, usage: { prompt_tokens: 0, completion_tokens: 0, simulated: true } };
  }
  if (messages[0]?.content.includes('SOCIAL_JSON_PROTOCOL')) {
    // Clearly labelled simulator drafts (tests / development only): one per platform named in the instructions.
    const sys = messages[0].content;
    const platforms = ['x', 'linkedin', 'instagram', 'facebook', 'tiktok'].filter((p) => new RegExp(`^- ${p}:`, 'm').test(sys));
    const json = JSON.stringify({ posts: platforms.map((platform) => ({ platform, variant: 1, text: `[Development simulator] Draft for ${platform}: ${last.split('\n')[0].slice(0, 80)}`,
      hashtags: ['#Approx'], ...(platform === 'instagram' ? { alt_text: 'Simulator alt text' } : {}) })) });
    onDelta?.(json);
    return { text: json, usage: { prompt_tokens: 0, completion_tokens: 0, simulated: true } };
  }
  if (messages[0]?.content.includes('TASKPLAN_JSON_PROTOCOL')) {
    const json = JSON.stringify({ tasks: [{ title: '[Simulator] Research the requirements', detail: last.slice(0, 120) }, { title: '[Simulator] Draft the deliverable', detail: 'Simulator output: no model ran.' }] });
    onDelta?.(json);
    return { text: json, usage: { prompt_tokens: 0, completion_tokens: 0, simulated: true } };
  }
  if (messages[0]?.content.includes('REFLECT_JSON_PROTOCOL')) {
    const n = (last.match(/^\d+\. /gm) || []).length;
    const json = JSON.stringify({ headline: '[Development simulator] Example reflection — not written by a real model',
      paragraphs: [`Simulator output: ${n} conversations were listed.`, 'Simulator output: no model ran, so nothing here describes the person.'],
      themes: [{ title: 'Simulator theme', summary: 'Simulator output: no model ran.' }] });
    onDelta?.(json);
    return { text: json, usage: { prompt_tokens: 0, completion_tokens: 0, simulated: true } };
  }
  if (messages[0]?.content.includes('FLASHCARDS_JSON_PROTOCOL')) {
    const json = JSON.stringify({ title: '[Development simulator] Example flashcards — not generated by a real model',
      cards: [{ front: 'Simulator term 1', back: 'Simulator definition 1' }, { front: 'Simulator term 2', back: 'Simulator definition 2' }] });
    onDelta?.(json);
    return { text: json, usage: { prompt_tokens: 0, completion_tokens: 0, simulated: true } };
  }
  if (messages[0]?.content.includes('STUDYPLAN_JSON_PROTOCOL')) {
    const json = JSON.stringify({ title: '[Development simulator] Example study plan', days: [{ day: 1, title: 'Simulator: read section 1', goals: ['Summarise it'] },
      { day: 2, title: 'Simulator: practise questions', goals: ['Do 5 questions'] }, { day: 3, title: 'Simulator: revise', goals: ['Quiz yourself'] }] });
    onDelta?.(json);
    return { text: json, usage: { prompt_tokens: 0, completion_tokens: 0, simulated: true } };
  }
  if (messages[0]?.content.includes('QUESTIONPAPER_JSON_PROTOCOL')) {
    const json = JSON.stringify({ title: '[Development simulator] Example question paper — not generated by a real model', instructions: ['Simulator output: no model ran.'],
      sections: [{ name: 'Section A: Short answers', questions: [{ question: 'Simulator question 1', marks: 5, answer: 'Simulator answer 1' }, { question: 'Simulator question 2', marks: 5, answer: 'Simulator answer 2' }] },
        { name: 'Section B: Long answer', questions: [{ question: 'Simulator question 3', marks: 10, answer: 'Simulator answer 3' }] }] });
    onDelta?.(json);
    return { text: json, usage: { prompt_tokens: 0, completion_tokens: 0, simulated: true } };
  }
  if (messages[0]?.content.includes('LESSONPLAN_JSON_PROTOCOL')) {
    const json = JSON.stringify({ title: '[Development simulator] Example lesson plan', objectives: ['Simulator objective'], materials: ['Simulator material'],
      steps: [{ minutes: 10, activity: 'Simulator: introduce the topic' }, { minutes: 20, activity: 'Simulator: guided practice' }, { minutes: 10, activity: 'Simulator: wrap up' }],
      check: ['Simulator check question'], homework: 'Simulator homework' });
    onDelta?.(json);
    return { text: json, usage: { prompt_tokens: 0, completion_tokens: 0, simulated: true } };
  }
  if (messages[0]?.content.includes('QUIZ_JSON_PROTOCOL')) {
    const json = JSON.stringify({ title: '[Development simulator] Example quiz — not generated by a real model', questions: [
      { question: 'Simulator question 1', options: ['A', 'B', 'C', 'D'], answer: 1, explanation: 'Simulator output: no model ran.' },
      { question: 'Simulator question 2', options: ['A', 'B', 'C', 'D'], answer: 2, explanation: 'Simulator output: no model ran.' },
      { question: 'Simulator question 3', options: ['A', 'B', 'C', 'D'], answer: 0, explanation: 'Simulator output: no model ran.' }] });
    onDelta?.(json);
    return { text: json, usage: { prompt_tokens: 0, completion_tokens: 0, simulated: true } };
  }
  if (messages[0]?.content.includes('FABBOX_JSON_PROTOCOL')) {
    const json = JSON.stringify({ summary: '[Development simulator] Example proposal — not generated by a real model.', changes: [{ op: 'write', path: 'NOTES.md', content: `# Simulated agent note\n\nInstruction: ${last.slice(0, 200)}\n` }] });
    onDelta?.(json);
    return { text: json, usage: { prompt_tokens: 0, completion_tokens: 0, simulated: true } };
  }
  // Interactive question cards (tests / development only): a clearly labelled simulator question when the message asks for one.
  if (messages[0]?.content.includes('ASK_QUESTION_PROTOCOL') && /\b(ask me|clarify)\b/i.test(last)) {
    const multi = /\b(several|multiple)\b/i.test(last);
    const q = { question: multi ? '[Simulator] Which areas should I cover?' : '[Simulator] What would you like me to focus on?',
      options: ['Design and UI', 'Backend development', 'Performance and optimization', 'Security and testing'], multi, optional: true };
    const text = `**[Development simulator — not a real model response]** I need one decision first.\n\n<approx-question>${JSON.stringify(q)}</approx-question>`;
    for (const p of text.match(/.{1,24}/gs) || []) { onDelta?.(p); await new Promise((r) => setTimeout(r, 5)); }
    return { text, usage: { prompt_tokens: Math.ceil(JSON.stringify(messages).length / 4), completion_tokens: Math.ceil(text.length / 4), simulated: true } };
  }
  const reply = `**[Development simulator — not a real model response]**\n\n` +
    `Model slot: ${model.name}${version ? ` (registry version ${version})` : ''} · Mode: ${mode} (max ${modeParams(model.id, mode).max_tokens} tokens)\n\n` +
    `The Approx AI pipeline (auth → quota → Master Router → context assembly → provider → streaming → history) ran successfully, ` +
    `but no inference backend is configured, so this text is generated by the simulator.\n\n` +
    `Your message (${last.length} chars) began with: "${last.slice(0, 80).replace(/\s+/g, ' ')}"`;
  const parts = reply.match(/.{1,24}/gs) || [];
  for (const p of parts) { onDelta?.(p); await new Promise((r) => setTimeout(r, 5)); }
  return { text: reply, usage: { prompt_tokens: Math.ceil(JSON.stringify(messages).length / 4), completion_tokens: Math.ceil(reply.length / 4), simulated: true } };
}
