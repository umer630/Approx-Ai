// Approx Research pipeline: search the web → open and read the pages (SSRF-guarded) → answer from what was read →
// append a Sources section built by the SERVER from the pages actually read. The model never writes the source list,
// so a citation cannot be invented: every listed URL is a page Approx fetched, with the title/site/date found on it.
import { complete } from './engine.js';
import { safeFetchText, readHtml } from './netguard.js';
import { webSearch } from './websearch.js';
import { HttpError } from './http.js';

const PAGE_CHARS = 4500;
const mdText = (s) => String(s || '').replace(/[[\]]/g, (c) => (c === '[' ? '(' : ')')).replace(/\s+/g, ' ').trim();
const mdUrl = (u) => String(u).replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/\s/g, '%20');

/** Fetch and read the candidate pages in parallel. Returns { read: [...], failed: [...] } in candidate order. */
export async function readPages(candidates, { timeoutMs = 8000, onSource } = {}) {
  const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
  const settled = await Promise.all(candidates.map(async (c) => {
    onSource?.({ state: 'opening', url: c.url, title: c.title || c.url, site: host(c.url) });
    try {
      const page = await safeFetchText(c.url, { timeoutMs, maxBytes: 1_500_000, truncate: true });
      const info = page.contentType.includes('html') ? readHtml(page.body, page.url)
        : { title: c.title || page.url, site_name: new URL(page.url).hostname.replace(/^www\./, ''), published: null, text: page.body };
      if (info.text.length < 200) throw new Error('the page has too little readable text');
      const ok = { ok: true, url: page.url, title: info.title && info.title !== page.url ? info.title : (c.title || page.url), site_name: info.site_name,
        published: info.published || (c.date && /^\d{4}-\d\d-\d\d/.test(c.date) ? String(c.date).slice(0, 10) : null), text: info.text.slice(0, PAGE_CHARS) };
      onSource?.({ state: 'read', url: ok.url, request_url: c.url, title: ok.title, site: ok.site_name });
      return ok;
    } catch (e) {
      const err = String(e.message || e).slice(0, 160);
      onSource?.({ state: 'failed', url: c.url, request_url: c.url, title: c.title || c.url, site: host(c.url), error: err });
      return { ok: false, url: c.url, title: c.title || c.url, error: err };
    }
  }));
  return { read: settled.filter((x) => x.ok), failed: settled.filter((x) => !x.ok).map(({ url, title, error }) => ({ url, title, error })) };
}

/** Remove a source list the model may have written itself; the server appends the real one. */
export function stripModelSources(text) {
  return String(text || '').replace(/\n+(?:#{1,6}\s*|\*\*)?(?:sources|references|bibliography|citations|works cited)(?:\*\*)?:?\s*\n[\s\S]*$/i, '').trim();
}

/** The Sources section: cited pages first (in citation number order), then pages read but not cited, then failures. */
export function sourcesSection(report, read, failed) {
  // Citations: [2], [1, 3], [1][2], [2–4] / [2-4].
  const nums = [];
  for (const m of String(report).matchAll(/\[(\d{1,2}(?:\s*(?:,|–|-|;)\s*\d{1,2})*)\]/g)) {
    for (const part of m[1].split(/\s*[,;]\s*/)) {
      const r = /^(\d+)\s*[–-]\s*(\d+)$/.exec(part);
      if (r) { for (let i = Number(r[1]); i <= Math.min(Number(r[2]), Number(r[1]) + 10); i++) nums.push(i); } else nums.push(Number(part));
    }
  }
  const cited = new Set(nums.filter((n) => n >= 1 && n <= read.length));
  const line = (s) => `- [${s.n}] [${mdText(s.title)}](${mdUrl(s.url)}) — ${mdText(s.site_name)}${s.published ? ` · Published ${s.published}` : ''}`;
  const used = read.filter((s) => cited.has(s.n));
  const other = read.filter((s) => !cited.has(s.n));
  let out = '## Sources\n';
  if (used.length) out += used.map(line).join('\n');
  else out += '*The answer did not cite a specific source by number; these are the pages it was written from:*\n' + read.map(line).join('\n');
  if (used.length && other.length) out += '\n\n**Also read (not cited):**\n' + other.map(line).join('\n');
  if (failed.length) out += '\n\n**Could not be accessed:**\n' + failed.map((f) => `- ${mdUrl(f.url)} — ${mdText(f.error)}`).join('\n');
  return { markdown: out, cited: [...cited].sort((a, b) => a - b) };
}

/**
 * Full research run. `urls` (optional) are user-chosen pages; otherwise the web is searched.
 * Returns { query, report (answer + Sources section), answer, sources, failed, search, model_id, mode }.
 */
export async function runResearch({ user, query, urls = [], model = 'auto', mode = 'high', requestId, deadlineMs = 57_000, onStage, generate, signal, onRoute, onDelta }) {
  const started = Date.now();
  let search = null;
  let candidates = urls.map((url) => ({ url, title: url }));
  if (!candidates.length) {
    onStage?.('searching', { label: 'Searching the web' });
    search = await webSearch(query, { limit: 6 });
    candidates = search.results;
    // The configured web search failed (quota, rate limit, bad key, timeout): say so plainly; other sources were used.
    if (search.configured && !search.configured.ok) onStage?.('searching', { label: `Web search unavailable (${search.configured.error}) — using other sources`, provider_error: search.configured.error });
    onStage?.('found', { label: `Found ${candidates.length} relevant result${candidates.length === 1 ? '' : 's'}`, count: candidates.length });
    if (!candidates.length) {
      throw new HttpError(502, 'search_failed', 'Web search returned no results right now. Try again, rephrase the question, or add source URLs.',
        { tried: search.tried });
    }
  }
  onStage?.('reading', { label: `Opening ${candidates.length} source${candidates.length === 1 ? '' : 's'}` });
  const { read, failed } = await readPages(candidates, { onSource: (x) => onStage?.('source', x) });
  if (!read.length) throw new HttpError(422, 'no_sources', 'None of the pages found could be opened and read, so no answer was written.', { failed });
  read.forEach((s, i) => { s.n = i + 1; });
  const block = read.map((s) => `[${s.n}] ${s.title} — ${s.site_name}${s.published ? ` (published ${s.published})` : ''}\nURL: ${s.url}\n${s.text}`).join('\n\n---\n\n');
  onStage?.('writing', { label: `Synthesizing results from ${read.length} source${read.length === 1 ? '' : 's'}` });
  const remaining = deadlineMs - (Date.now() - started);
  if (remaining < 12_000) throw new HttpError(504, 'research_timeout', 'Reading the sources took too long to also write an answer. Please try again.');
  const timer = AbortSignal.timeout(remaining - 1500);
  const ctl = signal ? AbortSignal.any([timer, signal]) : timer;
  let out;
  try {
    const prompt = `Research question: ${query}\n\nAnswer using ONLY the numbered sources provided. Structure: a short direct answer, then key findings, `
      + 'then limitations (what the sources do not settle). Put the source number in square brackets right after each claim it supports, e.g. [2]. '
      + 'Do not cite a number that is not in the list, do not invent facts, quotes, URLs or dates, and say plainly when the sources disagree or are insufficient. '
      + 'Do NOT write a Sources, References or Bibliography section — it is added automatically.';
    const systemExtra = `RETRIEVED WEB SOURCES (read just now; these are the only allowed evidence):\n\n${block}`;
    if (generate) out = await generate({ prompt, systemExtra, signal: ctl });
    else {
      let text = '';
      const res = await complete({ user, chat: null, source: 'research', requestId, history: [], skipMemoryCapture: true,
        requestedModel: model, requestedMode: mode, signal: ctl, onRoute, onDelta: (d) => { text += d; onDelta?.(d); }, text: prompt, systemExtra });
      out = { ...res, text: res.text ?? text };
    }
  } catch (e) {
    if (signal?.aborted) throw e;
    if (timer.aborted) throw new HttpError(504, 'research_timeout', 'Writing the answer took too long. Please try again.');
    throw e;
  }
  const answer = stripModelSources(out.text);
  const sec = sourcesSection(answer, read, failed);
  onDelta?.(`\n\n${sec.markdown}`);   // the Sources section appears in the live answer too
  return {
    query, answer, report: `${answer}\n\n${sec.markdown}`, cited: sec.cited,
    sources: read.map(({ text, ...s }) => ({ ...s, retrieved_at: new Date().toISOString() })), failed,
    search: search ? { providers_used: search.providers_used, configured: search.configured, tried: search.tried.map(({ provider, ok, count, error }) => ({ ok, count, error, step: provider })) } : null,
    model_id: out.route?.model?.id, mode: out.route?.mode, usage: out.usage, knowledge_type: 'retrieval', elapsed_ms: Date.now() - started,
  };
}
