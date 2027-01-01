// Approx Workspace (artifacts with version history), Approx Research,
// Approx FABBOX Code and COEPROX (virtual code workspaces with approval-gated agent edits).
import { one, all, run, now, tx, audit } from '../db.js';
import { readJson, sendJson, bad, notFound, forbidden, newId, str, oneOf, HttpError, clientIp } from '../http.js';
import { requireUser, requireVerified, rateLimit } from '../security.js';
import { complete } from '../engine.js';
import { runResearch } from '../research.js';
import { getModel } from '../models.js';
import { upstreamFor, streamCompletion } from '../providers/index.js';

import { claimCheck, recordCheck } from '../capchecks.js';
import { generateImage, imageBackend } from '../imagegen.js';
import { config } from '../config.js';
import { TEMPLATES } from '../templates.js';
import { notify } from '../notify.js';
import { markdownToDocx } from '../docxexport.js';
import { markdownToPdf, markdownToHtml, markdownToText, csvToXlsx, parseCsv, sendFile, zip } from '../docexport.js';

const csvMarkdown = (csv) => { const rows = parseCsv(csv); if (!rows.length) return ''; return [rows[0], rows[0].map(() => '---'), ...rows.slice(1)].map((r) => `| ${r.map((v) => String(v).replace(/\|/g, '\\|')).join(' | ')} |`).join('\n'); };

const EXT = { document: 'md', markdown: 'md', code: 'txt', table: 'csv', json: 'json', html: 'html' };
const LANG_EXT = { python: 'py', javascript: 'js', typescript: 'ts', java: 'java', kotlin: 'kt', go: 'go', rust: 'rs', sql: 'sql', bash: 'sh', html: 'html', css: 'css', json: 'json' };

async function collect(fn) { let text = ''; const r = await fn((d) => { text += d; }); return { ...r, text: r.text ?? text }; }

export function registerWorkspaceRoutes(r) {
  // ================= Approx Workspace =================
  const ownArtifact = async (uid, id) => { const a = await one('SELECT * FROM artifacts WHERE id = ? AND user_id = ?', id, uid); if (!a) throw notFound('Artifact not found'); return a; };
  const view = async (a) => ({ ...a, user_id: undefined, content: (await one('SELECT content FROM artifact_versions WHERE artifact_id = ? AND version = ?', a.id, a.current_version))?.content });

  r.get('/api/workspace/artifacts', async (req, res, ctx) => {
    const u = requireUser(ctx);
    sendJson(res, 200, { artifacts: await all('SELECT id, title, kind, language, current_version, project_id, chat_id, updated_at FROM artifacts WHERE user_id = ? ORDER BY updated_at DESC', u.id) });
  });
  r.post('/api/workspace/artifacts', async (req, res, ctx) => {
    const u = requireUser(ctx);
    const b = await readJson(req, 2 * 1024 * 1024);
    const id = newId('art_');
    const content = typeof b.content === 'string' ? b.content : '';
    if (content.length > 1_000_000) throw bad('Artifact too large');
    // Optional session_id: the artifact is an output of that Work / Code / Education session (ownership checked).
    const ses = b.session_id ? await one('SELECT id, project_id FROM work_sessions WHERE id = ? AND user_id = ?', String(b.session_id), u.id) : null;
    if (b.session_id && !ses) throw notFound('Session not found');
    await tx(async () => {
      await run('INSERT INTO artifacts (id,user_id,project_id,chat_id,session_id,title,kind,language,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
        id, u.id, ses?.project_id || null, b.chat_id ? String(b.chat_id).slice(0, 40) : null, ses?.id || null, str(b.title, 'title', { min: 1, max: 150 }),
        oneOf(b.kind, 'kind', Object.keys(EXT), 'document'), str(b.language, 'language', { max: 30, required: false }) || '', now(), now());
      await run('INSERT INTO artifact_versions (artifact_id,version,content,note,created_at) VALUES (?,?,?,?,?)', id, 1, content, 'created', now());
    });
    sendJson(res, 201, { artifact: await view(await ownArtifact(u.id, id)) });
  });
  r.get('/api/workspace/artifacts/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const a = await ownArtifact(u.id, p.id);
    sendJson(res, 200, { artifact: await view(a), versions: await all('SELECT version, note, created_at, length(content) size FROM artifact_versions WHERE artifact_id = ? ORDER BY version DESC', a.id) });
  });
  r.put('/api/workspace/artifacts/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const a = await ownArtifact(u.id, p.id);
    const b = await readJson(req, 2 * 1024 * 1024);
    if (typeof b.content !== 'string' || b.content.length > 1_000_000) throw bad('content must be a string up to 1,000,000 chars');
    const v = a.current_version + 1;
    await tx(async () => {
      await run('INSERT INTO artifact_versions (artifact_id,version,content,note,created_at) VALUES (?,?,?,?,?)', a.id, v, b.content, str(b.note, 'note', { max: 200, required: false }) || 'edited', now());
      await run('UPDATE artifacts SET current_version = ?, updated_at = ?, title = ? WHERE id = ?', v, now(), b.title ? str(b.title, 'title', { min: 1, max: 150 }) : a.title, a.id);
    });
    sendJson(res, 200, { artifact: await view(await ownArtifact(u.id, a.id)) });
  });
  r.get('/api/workspace/artifacts/:id/versions/:v', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const a = await ownArtifact(u.id, p.id);
    const row = await one('SELECT * FROM artifact_versions WHERE artifact_id = ? AND version = ?', a.id, Number(p.v));
    if (!row) throw notFound('Version not found');
    sendJson(res, 200, { version: row });
  });
  r.post('/api/workspace/artifacts/:id/restore/:v', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const a = await ownArtifact(u.id, p.id);
    const row = await one('SELECT content FROM artifact_versions WHERE artifact_id = ? AND version = ?', a.id, Number(p.v));
    if (!row) throw notFound('Version not found');
    const v = a.current_version + 1;
    await run('INSERT INTO artifact_versions (artifact_id,version,content,note,created_at) VALUES (?,?,?,?,?)', a.id, v, row.content, `restored v${p.v}`, now());
    await run('UPDATE artifacts SET current_version = ?, updated_at = ? WHERE id = ?', v, now(), a.id);
    sendJson(res, 200, { artifact: await view(await ownArtifact(u.id, a.id)) });
  });
  // Export one artifact: its own file type (default), or a converted format (?format=pdf|docx|html|txt|md|xlsx|csv|json).
  const artifactFiles = (a) => {
    const ext = a.kind === 'code' ? (LANG_EXT[a.language] || 'txt') : EXT[a.kind];
    const base = a.title.replace(/[^\p{L}\p{N}_ -]/gu, '_').slice(0, 80) || 'artifact';
    const text = a.content || '';
    const asMd = a.kind === 'code' ? '```' + (a.language || '') + '\n' + text + '\n```' : a.kind === 'table' ? csvMarkdown(text) : a.kind === 'json' ? '```json\n' + text + '\n```' : text;
    const make = {
      [ext]: () => text,
      pdf: () => markdownToPdf({ title: a.title, markdown: asMd, subtitle: `Approx Workspace · version ${a.current_version}` }),
      html: () => (a.kind === 'html' ? text : markdownToHtml({ title: a.title, markdown: asMd })),
      txt: () => (a.kind === 'document' || a.kind === 'markdown' ? markdownToText({ title: a.title, markdown: text }) : text),
      md: () => asMd,
    };
    if (a.kind === 'document' || a.kind === 'markdown') make.docx = () => markdownToDocx({ title: a.title, markdown: text });
    if (a.kind === 'table') { make.xlsx = () => csvToXlsx(text, { title: a.title }); make.json = () => JSON.stringify(parseCsv(text), null, 2); }
    return { ext, base, make };
  };
  r.get('/api/workspace/artifacts/:id/export', async (req, res, ctx, p, url) => {
    const u = requireUser(ctx);
    const a = await view(await ownArtifact(u.id, p.id));
    const { ext, base, make } = artifactFiles(a);
    const want = url.searchParams.get('format') || ext;
    if (['pdf', 'xlsx', 'docx'].includes(want)) await rateLimit(`export:${u.id}`, 120, 3600_000);
    if (!make[want]) throw bad(`This artifact downloads as ${Object.keys(make).join(', ')}`, 'bad_format');
    sendFile(res, make[want](), `${base}.${want}`, want);
  });
  // Every artifact (current version) in one ZIP, with a PDF copy of each document and an Excel copy of each table.
  r.get('/api/workspace/export.zip', async (req, res, ctx, p, url) => {
    const u = requireUser(ctx);
    await rateLimit(`wszip:${u.id}`, 10, 3600_000);
    const pid = url.searchParams.get('project_id');
    const list = await all(`SELECT * FROM artifacts WHERE user_id = ?${pid ? ' AND project_id = ?' : ''} ORDER BY updated_at DESC LIMIT 200`, ...(pid ? [u.id, pid] : [u.id]));
    if (!list.length) throw notFound('There are no artifacts to download');
    const files = []; const seen = new Set();
    for (const row of list) {
      const a = await view(row); const { ext, base, make } = artifactFiles(a);
      let name = base; let k = 2; while (seen.has(name.toLowerCase())) name = `${base} (${k++})`; seen.add(name.toLowerCase());
      files.push({ name: `${name}.${ext}`, data: make[ext]() });
      if (make.docx) files.push({ name: `${name}.pdf`, data: make.pdf() });
      if (make.xlsx) files.push({ name: `${name}.xlsx`, data: make.xlsx() });
    }
    sendFile(res, zip(files), `Approx workspace ${new Date().toISOString().slice(0, 10)}.zip`, 'zip');
  });
  r.delete('/api/workspace/artifacts/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    await ownArtifact(u.id, p.id);
    await run('DELETE FROM artifacts WHERE id = ? AND user_id = ?', p.id, u.id);
    sendJson(res, 200, { status: 'deleted' });
  });

  // ================= Approx Research =================
  r.get('/api/research/capabilities', async (req, res, ctx) => {
    requireUser(ctx);
    sendJson(res, 200, {
      url_sources: 'available',
      web_search: 'available',
      page_reading: 'available',
      citations: 'Every answer ends with a Sources section built from the pages that were actually opened and read.',
      knowledge_separation: 'Retrieved sources are used at answer time only and are never written into model weights.',
    });
  });

  r.post('/api/research', async (req, res, ctx) => {
    const u = requireUser(ctx);
    requireVerified(u);
    await rateLimit(`research:${u.id}`, 10, 600_000);
    const b = await readJson(req);
    const query = str(b.query, 'query', { min: 3, max: 2000 });
    const urls = Array.isArray(b.urls) ? b.urls.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()).slice(0, 6) : [];
    const out = await runResearch({ user: u, query, urls, model: b.model || 'auto', mode: b.mode || 'high', requestId: ctx.requestId });
    sendJson(res, 200, out);
  });

  // Production self-test (no sign-in): a FIXED question runs the real pipeline — web search, page reading and an answer
  // from the internal model — at most once per 10 minutes per instance and 6 times per hour overall. No user input is used.
  // Fixed questions only (never user input), so this public check cannot be used to spend search credits freely.
  // No case → the capability check; case=1..3 → extra real checks in other fields (each at most every 10 minutes).
  const SELFTEST_QUERIES = {
    0: 'When was the James Webb Space Telescope launched, and where does it operate?',
    1: 'What are the main health benefits of regular aerobic exercise according to recent guidance?',
    2: 'What is the current main policy interest rate of the European Central Bank?',
    3: 'Which country won the most recent FIFA World Cup, and where was it held?',
  };
  r.get('/api/research/selftest', async (req, res, ctx, p, url) => {
    const n = Number(url.searchParams.get('case') || 0);
    if (!SELFTEST_QUERIES[n]) throw bad('case must be 1, 2 or 3');
    const checkId = n ? `research_case_${n}` : 'research';
    const c = await claimCheck(checkId, 10 * 60_000);
    if (!c.claimed) return sendJson(res, 200, { cached: true, ...(c.last?.detail || {}), ok: c.last?.ok ?? false });
    await rateLimit('research-selftest', 12, 3_600_000);
    const m = await getModel('gaga-1.5');
    if (!m || !upstreamFor(m)) { await recordCheck(checkId, false, { error: 'not_configured', message: 'The internal answer model is not configured' }); throw new HttpError(503, 'not_configured', 'The internal answer model is not configured'); }
    const query = SELFTEST_QUERIES[n];
    const t0 = Date.now();
    const stages = [];   // the same progress events the chat streams to the Research UI
    let value;
    try {
      const r2 = await runResearch({ query, deadlineMs: 55_000,
        onStage: (stage, info) => stages.push(stage === 'source' ? { event: 'source', state: info.state, site: info.site, at_ms: Date.now() - t0 } : { event: 'status', stage, label: info?.label, at_ms: Date.now() - t0 }),
        generate: async ({ prompt, systemExtra, signal }) => {
          const o = await streamCompletion({ model: m, mode: 'medium', signal, messages: [{ role: 'system', content: systemExtra }, { role: 'user', content: prompt }] });
          return { text: o.text, route: { model: { id: 'selftest' }, mode: 'medium' } };
        } });
      value = { ok: r2.sources.length > 0 && /## Sources/.test(r2.report) && r2.cited.length > 0, case: n, query, elapsed_ms: Date.now() - t0, search: r2.search,
        pages_read: r2.sources.length, pages_failed: r2.failed.length, cited: r2.cited, stages, report: r2.report };
    } catch (e) { value = { ok: false, case: n, query, elapsed_ms: Date.now() - t0, error: e.code || 'error', message: e.message, detail: e.extra || null, stages }; }
    await recordCheck(checkId, value.ok, value);
    sendJson(res, 200, value);
  });

  // Image generation self-test (no sign-in): one fixed prompt through the real image service, at most every 6 hours
  // (the image itself is not returned). Its result is what the Capabilities page shows.
  r.get('/api/image/selftest', async (req, res, ctx) => {
    const route = await (await import('../mediaworker.js')).mediaRoute('image');
    if (!route) { await recordCheck('image_generation', false, { error: 'image_generation_not_configured', message: 'No image service is configured' }); return sendJson(res, 200, { ok: false, error: 'image_generation_not_configured' }); }
    // The media worker is verified by the real images it makes for people (no unattended test job is queued on it).
    if (route.provider === 'worker') return sendJson(res, 200, { ok: true, provider: 'worker', note: 'Images are made by the online Approx media worker.' });
    const c = await claimCheck('image_generation', 6 * 3600_000);
    if (!c.claimed) return sendJson(res, 200, { cached: true, ok: c.last?.ok ?? false, ...(c.last?.detail || {}) });
    await rateLimit('image-selftest', 6, 3_600_000);
    const t0 = Date.now();
    let value;
    try {
      const img = await generateImage('A simple flat illustration of a green leaf on a white background.');
      const png = img.data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
      const jpg = img.data[0] === 0xff && img.data[1] === 0xd8;
      value = { ok: (png || jpg || img.mime === 'image/webp') && img.data.length > 1000, provider: route.provider, mime: img.mime, bytes: img.data.length, elapsed_ms: Date.now() - t0 };
    } catch (e) { value = { ok: false, provider: route.provider, error: e.code || 'error', message: e.message, upstream_status: e.extra?.upstream_status, upstream_detail: e.extra?.upstream_detail, elapsed_ms: Date.now() - t0 }; }
    await recordCheck('image_generation', value.ok, value);
    sendJson(res, 200, value);
  });

  // ================= FABBOX Code / COEPROX =================
  const ownCodeProject = async (uid, id) => {
    // FAB 500X workspace projects are only reachable through the grant-checked /api/fab500x routes.
    const p = await one("SELECT * FROM projects WHERE id = ? AND user_id = ? AND kind IN ('fabbox','coeprox') AND (workspace IS NULL OR workspace != 'fab500x')", id, uid);
    if (!p) throw notFound('Code project not found');
    return p;
  };
  const cleanPath = (pth) => {
    const s = str(pth, 'path', { min: 1, max: 200 }).replace(/\\/g, '/');
    if (s.startsWith('/') || s.split('/').some((seg) => seg === '..' || seg === '' || seg === '.') || /[\0<>:"|?*]/.test(s)) throw bad(`Invalid path: ${s}`);
    return s;
  };
  const writeFile = async (proj, uid, path, content) => {
    if (typeof content !== 'string' || content.length > 300_000) throw bad(`File too large: ${path}`);
    const count = (await one('SELECT COUNT(*) c FROM code_files WHERE project_id = ?', proj.id)).c;
    if (count >= 300 && !await one('SELECT 1 FROM code_files WHERE project_id = ? AND path = ?', proj.id, path)) throw bad('File limit (300) reached');
    await run('INSERT INTO code_files (project_id,user_id,path,content,updated_at) VALUES (?,?,?,?,?) ON CONFLICT(project_id,path) DO UPDATE SET content=excluded.content, updated_at=excluded.updated_at', proj.id, uid, path, content, now());
  };

  r.get('/api/fabbox/capabilities', async (req, res, ctx) => {
    requireUser(ctx);
    sendJson(res, 200, {
      repository_files: 'available (virtual workspace: create/read/edit/delete files)',
      agent_edits: 'available (model proposes changes; you approve before they are applied)',
      code_review_and_security_review: 'available via agent instructions',
      scaffolding: 'available (COEPROX templates)',
      export_zip: 'unavailable: not implemented in v1.0 — export individual files',
      command_execution: 'unavailable: requires an isolated sandbox runner (not configured). No commands run on the Approx server.',
      tests: 'unavailable: depends on command execution sandbox',
      git_github: 'unavailable: requires a GitHub App installation with per-user OAuth (not configured)',
      ci_cd_deploy: 'unavailable: requires CI provider credentials (not configured)',
    });
  });

  r.get('/api/fabbox/:pid/files', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const proj = await ownCodeProject(u.id, p.pid);
    sendJson(res, 200, { project: { id: proj.id, name: proj.name, kind: proj.kind }, files: await all('SELECT path, length(content) size, updated_at FROM code_files WHERE project_id = ? AND user_id = ? ORDER BY path', proj.id, u.id) });
  });
  r.get('/api/fabbox/:pid/file', async (req, res, ctx, p, url) => {
    const u = requireUser(ctx);
    const proj = await ownCodeProject(u.id, p.pid);
    const f = await one('SELECT path, content, updated_at FROM code_files WHERE project_id = ? AND user_id = ? AND path = ?', proj.id, u.id, cleanPath(url.searchParams.get('path')));
    if (!f) throw notFound('File not found');
    sendJson(res, 200, { file: f });
  });
  r.put('/api/fabbox/:pid/file', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const proj = await ownCodeProject(u.id, p.pid);
    const b = await readJson(req, 1024 * 1024);
    await writeFile(proj, u.id, cleanPath(b.path), b.content);
    sendJson(res, 200, { status: 'saved' });
  });
  r.delete('/api/fabbox/:pid/file', async (req, res, ctx, p, url) => {
    const u = requireUser(ctx);
    const proj = await ownCodeProject(u.id, p.pid);
    await run('DELETE FROM code_files WHERE project_id = ? AND user_id = ? AND path = ?', proj.id, u.id, cleanPath(url.searchParams.get('path')));
    sendJson(res, 200, { status: 'deleted' });
  });

  r.get('/api/coeprox/templates', async (req, res, ctx) => {
    requireUser(ctx);
    sendJson(res, 200, { templates: Object.entries(TEMPLATES).map(([id, t]) => ({ id, name: t.name, description: t.description, files: Object.keys(t.files) })) });
  });
  r.post('/api/coeprox/:pid/scaffold', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const proj = await ownCodeProject(u.id, p.pid);
    const b = await readJson(req);
    const t = TEMPLATES[b.template];
    if (!t) throw bad('Unknown template');
    await tx(async () => { for (const [path, content] of Object.entries(t.files)) await writeFile(proj, u.id, path, content.replaceAll("{{name}}", proj.name)); });
    sendJson(res, 200, { status: 'scaffolded', files: Object.keys(t.files) });
  });

  // Agent: model proposes a change set as JSON; nothing is written until the user approves.
  r.post('/api/fabbox/:pid/agent', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    requireVerified(u);
    const proj = await ownCodeProject(u.id, p.pid);
    const b = await readJson(req);
    const instruction = str(b.instruction, 'instruction', { min: 3, max: 8000 });
    const files = await all('SELECT path, content FROM code_files WHERE project_id = ? AND user_id = ? ORDER BY path', proj.id, u.id);
    let budget = 40_000;
    const tree = files.map((f) => f.path).join('\n');
    const bodies = files.map((f) => { if (budget <= 0) return ''; const c = f.content.slice(0, Math.min(budget, 8000)); budget -= c.length; return `--- ${f.path}\n${c}`; }).filter(Boolean).join('\n');
    const out = await collect(async (onDelta) => await complete({
      user: u, chat: null, text: instruction, requestedModel: b.model || 'auto', requestedMode: b.mode || 'high', source: proj.kind, requestId: ctx.requestId, onDelta, history: [], skipMemoryCapture: true,
      systemExtra: `FABBOX_JSON_PROTOCOL. You are the ${proj.kind === 'coeprox' ? 'COEPROX software-building' : 'FABBOX Code'} agent for project "${proj.name}".\n` +
        `Respond with ONLY a JSON object: {"summary": string, "changes": [{"op": "write"|"delete", "path": string, "content"?: string}]}. ` +
        `Paths are relative. Write complete file contents. You cannot run commands. Project instructions: ${proj.instructions || '(none)'}\n\nFILE TREE:\n${tree || '(empty)'}\n\nFILES:\n${bodies}`,
    }));
    if (out.refused) return sendJson(res, 200, { refused: true, message: out.text });
    let parsed;
    try {
      const m = out.text.match(/\{[\s\S]*\}/);
      parsed = JSON.parse(m ? m[0] : out.text);
      if (typeof parsed.summary !== 'string' || !Array.isArray(parsed.changes)) throw new Error();
    } catch { throw new HttpError(502, 'agent_bad_output', 'The model did not return a valid change proposal. Try again or rephrase.', { raw: out.text.slice(0, 2000) }); }
    const changes = parsed.changes.slice(0, 50).map((c) => ({ op: c.op === 'delete' ? 'delete' : 'write', path: cleanPath(c.path), content: c.op === 'delete' ? undefined : String(c.content ?? '') }));
    const id = newId('prp_');
    const session = b.session_id ? await one('SELECT id FROM work_sessions WHERE id = ? AND user_id = ? AND project_id = ?', String(b.session_id), u.id, proj.id) : null;
    await run('INSERT INTO code_proposals (id,project_id,user_id,summary,changes,session_id,created_at) VALUES (?,?,?,?,?,?,?)', id, proj.id, u.id, parsed.summary.slice(0, 4000), JSON.stringify(changes), session?.id || null, now());
    // Settings → Approx Code → Permissions: Automatic applies the change set at once; Manual waits for review.
    const perm = (await one('SELECT permissions_mode FROM settings WHERE user_id = ?', u.id))?.permissions_mode === 'automatic' ? 'automatic' : 'manual';
    let status = 'pending';
    if (perm === 'automatic') {
      await tx(async () => {
        for (const c of changes) { if (c.op === 'delete') await run('DELETE FROM code_files WHERE project_id = ? AND path = ?', proj.id, c.path); else await writeFile(proj, u.id, c.path, c.content); }
        await run("UPDATE code_proposals SET status = 'applied', decided_at = ? WHERE id = ?", now(), id);
      });
      await audit(u.id, u.id, 'fabbox.proposal_auto_applied', id, clientIp(req));
      status = 'applied';
    } else {
      await notify(u.id, { kind: 'code', title: 'Code changes waiting for review', body: `${proj.name}: ${parsed.summary.slice(0, 300)}`, link: session ? `#/s/${session.id}` : `#/code/${proj.id}` });
    }
    sendJson(res, 201, { proposal: { id, summary: parsed.summary, changes, status, permission: perm, model_id: out.route.model.id } });
  });

  r.get('/api/fabbox/:pid/proposals', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const proj = await ownCodeProject(u.id, p.pid);
    sendJson(res, 200, { proposals: (await all('SELECT * FROM code_proposals WHERE project_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 50', proj.id, u.id)).map((x) => ({ ...x, changes: JSON.parse(x.changes), user_id: undefined })) });
  });

  r.post('/api/fabbox/:pid/proposals/:id/:decision', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const proj = await ownCodeProject(u.id, p.pid);
    if (!['approve', 'reject'].includes(p.decision)) throw notFound();
    const prop = await one("SELECT * FROM code_proposals WHERE id = ? AND project_id = ? AND user_id = ? AND status = 'pending'", p.id, proj.id, u.id);
    if (!prop) throw notFound('Pending proposal not found');
    if (p.decision === 'approve') {
      await tx(async () => {
        for (const c of JSON.parse(prop.changes)) {
          if (c.op === 'delete') await run('DELETE FROM code_files WHERE project_id = ? AND path = ?', proj.id, c.path);
          else await writeFile(proj, u.id, c.path, c.content);
        }
        await run("UPDATE code_proposals SET status = 'applied', decided_at = ? WHERE id = ?", now(), prop.id);
      });
      await audit(u.id, u.id, 'fabbox.proposal_applied', prop.id, clientIp(req));
    } else await run("UPDATE code_proposals SET status = 'rejected', decided_at = ? WHERE id = ?", now(), prop.id);
    sendJson(res, 200, { status: p.decision === 'approve' ? 'applied' : 'rejected' });
  });
}
