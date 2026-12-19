// Shared completion engine used by the web/mobile chat and the public API.
import { personaFor } from './characters.js';
import { one, all, run, now } from './db.js';
import { readPrefs } from './prefs.js';
import { skillContext } from './skills.js';
import { HttpError, forbidden, bad } from './http.js';
import { route, identityPrompt, modeParams, recordModelFailure, fallbackModel, visionModel } from './models.js';
import { catalogModel } from './catalog.js';
import { servingVersion } from './providers/index.js';
import { consumeQuota, recordUsageResult } from './quota.js';
import { streamCompletion } from './providers/index.js';
import { splitHistory, validSummary, budgetWithSummary, summaryBlock, SUMMARY_MAX_CHARS } from './contextsummary.js';


async function settingsOf(userId) { return await one('SELECT * FROM settings WHERE user_id = ?', userId) || {}; }

async function projectContext(userId, projectId, query) {
  if (!projectId) return '';
  const p = await one('SELECT * FROM projects WHERE id = ? AND user_id = ?', projectId, userId);
  if (!p) return '';
  let out = `\n\n# Project: ${p.name}\n${p.description ? 'What the person wants to work on in this project: ' + p.description + '\n' : ''}${p.instructions ? 'Project instructions:\n' + p.instructions + '\n' : ''}`;
  // Linked GitHub repositories are context names only; their contents are not fetched into the prompt here.
  try { const repos = JSON.parse(p.context_repos || '[]'); if (repos.length) out += `Linked GitHub repositories: ${repos.join(', ')}\n`; } catch { /* ignore bad JSON */ }
  // Keyword retrieval over project knowledge files (same-user, same-project only), passage by passage so that the
  // whole document is reachable — not just its first pages. Education sessions get a larger budget.
  const files = await all("SELECT filename, extracted_text FROM files WHERE user_id = ? AND project_id = ? AND extracted_text IS NOT NULL AND scan_status = 'clean'", userId, projectId);
  const passages = selectPassages(files, query, p.purpose === 'education' ? 14000 : 8000);
  for (const [filename, parts] of passages) out += `\n## ${p.purpose === 'education' ? 'Study material' : 'Knowledge file'}: ${filename}\n${parts.join('\n…\n')}\n`;
  return out;
}

/** For tests: the project block a chat in this project gets. */
export const projectContextForTest = (userId, projectId, query) => projectContext(userId, projectId, query);

const PASSAGE = 1500;
/** Splits each file into ~1.5k-character passages and picks the ones that best match the query, in document order.
 *  A broad request ("summarize", "make a test", "teach this chapter") matches little specifically, so the remaining
 *  budget is filled with passages spread evenly over the document: the model sees the whole material, not page 1. */
export function selectPassages(files, query, budget) {
  const terms = new Set(String(query).toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || []);
  const all = [];
  for (const f of files) {
    const t = f.extracted_text;
    for (let i = 0, k = 0; i < t.length; i += PASSAGE, k++) {
      const text = t.slice(i, i + PASSAGE).trim();
      if (!text) continue;
      let score = 0;
      for (const w of text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || []) if (terms.has(w)) score++;
      all.push({ filename: f.filename, k, text, score });
    }
  }
  const maxN = Math.max(1, Math.floor(budget / PASSAGE));
  const chosen = new Set(all.filter((x) => x.score >= 2).sort((a, b) => b.score - a.score).slice(0, Math.ceil(maxN / 2)));
  const rest = all.filter((x) => !chosen.has(x));
  const room = maxN - chosen.size;
  for (let i = 0; i < room && rest.length; i++) chosen.add(rest[Math.floor((i * rest.length) / room)]);
  const byFile = new Map();
  for (const x of all) if (chosen.has(x)) { if (!byFile.has(x.filename)) byFile.set(x.filename, []); byFile.get(x.filename).push(x.text); }
  return byFile;
}

async function attachmentContext(userId, ids) {
  if (!ids?.length) return { text: '', meta: [], images: [] };
  if (!Array.isArray(ids) || ids.length > 10) throw bad('attachments must be an array of up to 10 file ids');
  let text = '';
  const meta = [];
  const images = [];
  for (const id of ids) {
    const f = await one('SELECT id, filename, kind, mime, size, scan_status, extracted_text FROM files WHERE id = ? AND user_id = ?', String(id), userId);
    if (!f) throw bad(`Attachment ${id} not found`, 'attachment_not_found');
    if (f.scan_status !== 'clean') throw forbidden(`Attachment ${f.filename} did not pass the security scan`, 'attachment_blocked');
    meta.push({ id: f.id, filename: f.filename, kind: f.kind, size: f.size });
    if (f.kind === 'image' && IMAGE_MIME.has(f.mime) && images.length < 4) { images.push({ id: f.id, filename: f.filename, mime: f.mime, size: f.size }); continue; }
    if (f.extracted_text) text += `\n\n<attachment name="${f.filename.replace(/"/g, '')}">\n${f.extracted_text.slice(0, 12000)}\n</attachment>`;
    else text += `\n\n[Attachment ${f.filename} (${f.kind}) is attached; its content cannot be read by the current text model backend.]`;
  }
  return { text, meta, images };
}
const IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
/** Image bytes for an image-capable model, as data URLs (≤ 4 MB each; ownership was checked by attachmentContext). */
async function imageParts(userId, images) {
  const storage = await import('./storage.js');
  const parts = [];
  for (const im of images) {
    const f = await one('SELECT storage_key, mime, size FROM files WHERE id = ? AND user_id = ?', im.id, userId);
    if (!f || f.size > 4 * 1024 * 1024) continue;
    const buf = await storage.get('uploads', f.storage_key);
    if (buf) parts.push({ type: 'image_url', image_url: { url: `data:${f.mime};base64,${Buffer.from(buf).toString('base64')}` } });
  }
  return parts;
}

// "Search and reference chats": a few short excerpts from the person's OWN earlier ordinary chats that share words with
// the new message. Never other people's chats, deleted or temporary chats, the current chat, Work sessions or projects.
const STOP = new Set('the a an and or but is are was were be to of in on for with that this it you i me my your what how why when where can could would should do does did please about from have has had not just like will tell give make also than then them they there their'.split(' '));
export function searchTerms(text) {
  const words = String(text || '').toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) || [];
  return [...new Set(words.filter((w) => !STOP.has(w)))].sort((a, b) => b.length - a.length).slice(0, 5);
}
export async function pastChatContext(userId, chatId, text) {
  const terms = searchTerms(text);
  if (!terms.length) return '';
  const like = terms.map(() => 'm.content LIKE ?').join(' OR ');
  const rows = await all(`SELECT c.title, m.content FROM messages m JOIN chats c ON c.id = m.chat_id
    WHERE m.user_id = ? AND c.user_id = ? AND c.deleted_at IS NULL AND COALESCE(c.temporary, 0) = 0 AND c.id <> ? AND m.role = 'user'
      AND c.session_id IS NULL AND c.project_id IS NULL
      AND (${like}) ORDER BY m.created_at DESC LIMIT 3`, userId, userId, chatId || '', ...terms.map((t) => `%${t}%`));
  if (!rows.length) return '';
  return '\n\nRelevant excerpts from the user\'s own earlier chats (use only if they help; do not mention this list unless asked):\n'
    + rows.map((r) => `- [${String(r.title).slice(0, 60)}] ${String(r.content).replace(/\s+/g, ' ').slice(0, 300)}`).join('\n');
}
// Kept out of saved memory when "Include sensitive topics in memory" is off.
export const SENSITIVE = /\b(health|medical|medicine|diagnos\w*|illness|disease|pregnan\w*|therapy|depress\w*|anxiety|religio\w*|faith|church|mosque|temple|politic\w*|sexual\w*|gay|lesbian|ethnic\w*|caste|salary|debt|criminal|arrest\w*)\b/i;
// "Apps with memory" (Settings → Instructions and memory): which parts of Approx may use saved memory. A part listed in
// the person's memory_apps_off preference neither reads memory into the prompt nor saves "remember that …" requests.
export const MEMORY_APPS = [['chat', 'Chat'], ['projects', 'Projects'], ['code', 'Approx Code'], ['agents', 'Agents'], ['voice_rooms', 'Voice rooms'], ['meet', 'Meet agent']];
export function memoryApp({ source, chat }) {
  if (source === 'meeting') return 'meet';
  if (source === 'room') return 'voice_rooms';
  if (source === 'agent' || chat?.agent_id) return 'agents';
  if (chat?.session_id) return 'code';
  if (chat?.project_id) return 'projects';
  if (source === 'chat') return 'chat';
  return null;   // internal helpers (planners, summaries, API) keep the single Memory switch
}
export function memoryAllowed(s, ctx) {
  if (!s.memory_enabled) return false;
  const app = memoryApp(ctx);
  return !app || !(readPrefs(s.prefs).memory_apps_off || []).includes(app);
}
const seesImages = (model) => ((catalogModel(model?.id)?.modalities?.input) || []).includes('image');

export async function buildMessages({ user, model, mode, chat, text, attachText, history: given, systemExtra, images, onSkills, source }) {
  const s = await settingsOf(user.id);
  const memOn = memoryAllowed(s, { source, chat });
  let system = identityPrompt(model, mode);
  if (s.personalization) system += `\n\nUser personalization preferences: ${s.personalization.slice(0, 1500)}`;
  // Selected assistant character (Character Engine): name and tone only, in the person's own chats (not the developer API
  // or an agent's chat, which has its own instructions). FAB keeps its own fixed identity.
  if (model.family !== 'fab' && chat?.id && !chat.agent_id) system += await personaFor(user.id);
  // Preferred reply language (Settings → Profile). "auto" keeps matching the language of each message.
  const lang = (await one('SELECT language FROM profiles WHERE user_id = ?', user.id))?.language;
  const LANG = { en: 'Always reply in English, even when the user writes in Urdu or Roman Urdu.', ur: 'Always reply in Urdu written in Urdu script (اردو).', 'roman-ur': 'Always reply in Roman Urdu (Urdu written with Latin letters).' };
  if (LANG[lang]) system += `\n\nReply language: ${LANG[lang]}`;
  // Memory is never injected into FAB (spec §12: no cross-session memory for FAB).
  if (model.family !== 'fab' && memOn) {
    const mem = await all('SELECT content FROM memories WHERE user_id = ? ORDER BY updated_at DESC LIMIT 30', user.id);
    if (mem.length) system += '\n\nThings the user asked you to remember:\n' + mem.map((m) => `- ${m.content}`).join('\n');
  }
  // Only in an ordinary chat: Work sessions, projects and temporary chats keep their own material separate.
  if (model.family !== 'fab' && memOn && readPrefs(s.prefs).memory_search_chats && text && !systemExtra
      && !chat?.session_id && !chat?.project_id && !chat?.temporary) {
    try { system += await pastChatContext(user.id, chat?.id, text); } catch { /* search is a best-effort extra */ }
  }
  // Skills switched on for this chat (Add to session → Skills): the person's own instruction sets.
  // Automatic skills are matched against the message (progressive loading: index always, full body only when relevant).
  if (chat?.id) {
    const sk = await skillContext(user.id, chat.id, text, { auto: model.family !== 'fab' }).catch(() => null);
    if (sk?.text) system += sk.text;
    if (sk && (sk.loaded.length || sk.enabled.length)) onSkills?.(sk);
  }
  if (chat?.project_id) system += await projectContext(user.id, chat.project_id, text);
  // A thread of a Work / Code / Education session: the session's notes, documents and tasks (never other sessions').
  if (chat?.session_id) { const { sessionContext } = await import('./routes/worksessions.js'); system += await sessionContext(user.id, chat.session_id, text, selectPassages); }

  if (systemExtra) system += `\n\n${systemExtra}`;
  const history = given ? given : chat ? await all("SELECT role, content, created_at FROM messages WHERE chat_id = ? AND user_id = ? AND status = 'complete' ORDER BY created_at", chat.id, user.id) : [];
  const maxContext = modeParams(model.id, mode).context_chars; // efficiency mode sets the context budget
  let split = splitHistory(history, maxContext);
  // Older turns that no longer fit come back as a short summary (contextsummary.js), never silently lost when one exists.
  if (split.dropped.length && chat?.id && !given) {
    const sum = await validSummary(chat.id, user.id).catch(() => null);
    if (sum) {
      split = splitHistory(history, budgetWithSummary(maxContext, Math.min(sum.summary.length, SUMMARY_MAX_CHARS)));
      const firstKept = split.kept[0]?.created_at;
      const gap = split.dropped.some((m) => m.created_at > sum.upto_created_at && (firstKept == null || m.created_at < firstKept));
      system += summaryBlock(sum.summary, gap);
    }
  }
  const trimmed = split.kept.map((m) => ({ role: m.role, content: m.content }));
  // Images go to an image-capable model as real image content (pixels), not as a filename.
  const parts = images?.length && seesImages(model) ? await imageParts(user.id, images) : [];
  const last = parts.length ? [{ type: 'text', text: text + (attachText || '') }, ...parts]
    : text + (attachText || '') + (images?.length ? images.map((im) => `\n\n[Image ${im.filename} is attached; this model cannot see images.]`).join('') : '');
  return [{ role: 'system', content: system }, ...trimmed, { role: 'user', content: last }];
}

const REMEMBER = /^\s*(remember( that)?|yaad rakho( ke)?|یاد رکھو)\s*[:,]?\s*(.{3,500})$/is;

/**
 * Run one completion with full policy enforcement.
 * Returns { route, text, usage, refused, memorySaved }.
 */
export async function complete({ user, chat, text, requestedModel, requestedMode, requestedVersion, attachments, source, requestId, onRoute, onDelta, history, systemExtra, skipMemoryCapture, signal, onSkills }) {
  if (typeof text !== 'string' || !text.trim()) throw bad('content is required');
  if (text.length > 100_000) throw bad('content is too long (max 100,000 characters)');
  const s = await settingsOf(user.id);
  let r = await route(user, { requestedModel, requestedMode: requestedMode ?? s.default_mode, requestedVersion, text, defaultModel: s.default_model || 'nick-4.8' });
  onRoute?.(r);

  // Explicit, consented memory capture: "remember that …"
  let memorySaved = null;
  const mm = REMEMBER.exec(text);
  if (mm && !skipMemoryCapture && r.model.family !== 'fab' && memoryAllowed(s, { source, chat }) && (readPrefs(s.prefs).memory_sensitive || !SENSITIVE.test(mm[4]))) {
    const id = 'mem_' + crypto.randomUUID().slice(0, 18);
    await run('INSERT INTO memories (id,user_id,content,source,created_at,updated_at) VALUES (?,?,?,?,?,?)', id, user.id, mm[4].trim(), 'chat', now(), now());
    memorySaved = { id, content: mm[4].trim() };
  }

  if (!r.safety.allowed) {
    const msg = `I can't help with that. ${r.safety.reason}`;
    onDelta?.(msg);
    return { route: r, text: msg, usage: { prompt_tokens: 0, completion_tokens: 0 }, refused: true, memorySaved };
  }

  const { text: attachText, meta, images } = await attachmentContext(user.id, attachments);
  // An image needs a model that can see it: if the routed model cannot, the healthy image-capable model answers.
  if (images.length && !seesImages(r.model)) {
    const vm = await visionModel(user);
    if (vm) { r = { ...r, model: vm, version: await servingVersion(vm), reason: `image attached — answered by ${vm.name} (image understanding)` }; await onRoute?.(r); }
  }
  const usageId = await consumeQuota(user, { source, modelId: r.model.id, mode: r.mode, requestId, chatId: chat?.id || null });
  const messages = await buildMessages({ user, model: r.model, mode: r.mode, chat, text, attachText, history, systemExtra, images, onSkills, source });
  let out;
  let started = false;
  const tracked = (d) => { started = true; onDelta?.(d); };
  try {
    out = await streamCompletion({ model: r.model, mode: r.mode, version: r.version, messages, onDelta: tracked, signal });
  } catch (e) {
    if (e?.name === 'AbortError' || signal?.aborted) { await recordUsageResult(usageId, { servedModelId: r.model.id, usage: null, status: 'aborted' }); throw e; }
    await recordModelFailure(user.id, r.model.id, e, source);
    // Provider failure (unreachable, 5xx, timeout) BEFORE any text: the next healthy fallback answers now, in this
    // request — the person never waits for a model that is not answering. Errors after text has streamed are reported.
    const providerFailure = !e?.status || e.status >= 500;
    const fb = !started && providerFailure ? await fallbackModel().catch(() => null) : null;
    if (!fb || fb.id === r.model.id) { await recordUsageResult(usageId, { servedModelId: r.model.id, usage: null, status: 'failed' }); throw e; }
    const r2 = { ...r, model: fb, version: await servingVersion(fb), reason: `${r.model.name} did not respond — answered by ${fb.name}` };
    await onRoute?.(r2);
    const messages2 = await buildMessages({ user, model: fb, mode: r.mode, chat, text, attachText, history, systemExtra, images, source });
    try {
      out = await streamCompletion({ model: fb, mode: r.mode, version: r2.version, messages: messages2, onDelta: tracked, signal });
    } catch (e2) {
      if (e2?.name !== 'AbortError') await recordModelFailure(user.id, fb.id, e2, source);
      await recordUsageResult(usageId, { servedModelId: fb.id, usage: null, status: e2?.name === 'AbortError' ? 'aborted' : 'failed' });
      throw e2;
    }
    await recordUsageResult(usageId, { servedModelId: fb.id, usage: out.usage, status: 'ok' });
    return { route: r2, text: out.text, usage: out.usage, refused: false, attachments: meta, memorySaved };
  }
  await recordUsageResult(usageId, { servedModelId: r.model.id, usage: out.usage, status: 'ok' });
  return { route: r, text: out.text, usage: out.usage, refused: false, attachments: meta, memorySaved };
}

export { HttpError };
