// Connector tool use inside a conversation. For the connectors the person enabled for THIS chat, Approx:
//   1. discovers the tools (live MCP tools/list for custom servers; built-in read-only tools for OAuth services),
//   2. asks the answering model which tool calls (if any) the message needs — a JSON plan, model-agnostic,
//   3. executes them on the server with the person's own credentials (never exposed to the client),
//   4. reports each step through `emit` (running / completed / failed) and returns the results for the answer.
// Nothing runs for chats without enabled connectors.
import { one, all, run, now } from './db.js';
import { disabledConnectors } from './connectorflags.js';
import { assertMcpAllowed } from './mcpuniverse.js';
import crypto from 'node:crypto';
import { CONNECTORS, connectorDef, BUILTIN_TOOLS, customAuthHeaders, mcpTools, mcpCall, unseal, connectorAccessToken } from './connectors.js';

const MAX_CALLS = 3;
const clip = (v, n = 6000) => { const s = typeof v === 'string' ? v : JSON.stringify(v, null, 1); return s.length > n ? `${s.slice(0, n)}\n…(truncated)` : s; };

/** Tools available to this chat: [{ key, connector, name, description, input_schema, run(args) }] plus problems found. */
export async function chatTools(userId, chatId) {
  const keys = (await all('SELECT connector_key FROM chat_connectors WHERE chat_id = ? AND user_id = ?', chatId, userId)).map((x) => x.connector_key);
  const tools = []; const problems = []; let off = null;
  for (const k of keys) {
    if (k.startsWith('mcp:')) {
      const row = await one('SELECT * FROM custom_connectors WHERE id = ? AND user_id = ?', k.slice(4), userId);
      if (!row) continue;
      try {
        await assertMcpAllowed(row.url, row.registry_name);   // an administrator may have blocked it since it was added
        const hdr = await customAuthHeaders(row);
        const info = await mcpTools(row.url, hdr);
        // MCP servers are third-party code: every tool asks before it runs (write: true → "Needs approval") unless the
        // person chose "Always allow" for that tool. A server's own read-only claim is shown but not trusted.
        for (const t of info.tools.slice(0, 25)) tools.push({ key: k, connector: row.name, name: t.name, description: t.description, input_schema: t.input_schema || null, write: true,
          run: async (args) => { const r = await mcpCall(row.url, hdr, t.name, args); if (r?.isError) throw new Error(clip((r.content || []).map((c) => c.text).join(' '), 300) || 'the tool reported an error'); return r; } });
      } catch (e) { problems.push({ connector: row.name, error: e.message }); }
      continue;
    }
    const def = connectorDef(k);
    const acct = await one("SELECT id FROM connector_accounts WHERE user_id = ? AND connector_id = ?", userId, k);
    if (!def || !acct) continue;
    if ((off ||= await disabledConnectors()).has(k)) { problems.push({ connector: def.name, error: 'This connector has been turned off by an administrator.' }); continue; }
    let token = null;
    try { token = await connectorAccessToken(userId, k); } catch { /* expired / refresh refused */ }   // refreshed when expired
    if (!token) { problems.push({ connector: def.name, error: 'Authorization required: reconnect this service in Settings → Connectors.' }); continue; }
    for (const t of BUILTIN_TOOLS[k] || []) tools.push({ key: k, connector: def.name, name: t.name, description: t.description, input_schema: t.input_schema, write: !!t.write, run: (args) => t.run(def, token, args || {}) });
  }
  // Per-tool permission levels the person set (Settings → Connectors → a connector → Tool permissions).
  const levels = new Map((await all('SELECT connector_key, tool, level FROM tool_permissions WHERE user_id = ?', userId).catch(() => [])).map((x) => [`${x.connector_key}/${x.tool}`, x.level]));
  for (const t of tools) t.level = levels.get(`${t.key}/${t.name}`) || (t.write ? 'ask' : 'always');   // writes need approval unless the person chose otherwise
  return { tools, problems };
}
export const APPROVAL_TTL = 60 * 60 * 1000;

export function planPrompt(text, tools) {
  const list = tools.map((t, i) => `${i + 1}. ${t.connector} → ${t.name}: ${t.description}${t.input_schema ? `\n   arguments schema: ${JSON.stringify(t.input_schema).slice(0, 600)}` : ''}`).join('\n');
  return `You can use these connected tools to answer the user's message:\n${list}\n\n`
    + `User message: """${text.slice(0, 4000)}"""\n\n`
    + `Decide which tool calls (at most ${MAX_CALLS}) are needed to answer it. Reply with ONLY a JSON object, no prose:\n`
    + '{"calls":[{"tool_number":1,"arguments":{}}]}\n'
    + 'Use {"calls":[]} when no tool is needed. Use only the listed tool numbers and arguments that match the schema.';
}
export function parsePlan(out, tools) {
  const m = /\{[\s\S]*\}/.exec(String(out || ''));
  if (!m) return [];
  let j; try { j = JSON.parse(m[0]); } catch { return []; }
  return (Array.isArray(j.calls) ? j.calls : []).slice(0, MAX_CALLS)
    .map((c) => ({ tool: tools[Number(c.tool_number) - 1], args: c.arguments && typeof c.arguments === 'object' && !Array.isArray(c.arguments) ? c.arguments : {} }))
    .filter((c) => c.tool);
}

/**
 * Plan and run tool calls. `ask(prompt)` returns the model's text. Returns { context, calls } where context is the
 * block of real tool results for the answer (empty when nothing ran).
 */
export async function runChatTools({ userId, chatId, text, ask, emit }) {
  const { tools: all0, problems } = await chatTools(userId, chatId);
  const tools = all0.filter((t) => t.level !== 'blocked');   // Blocked tools are never offered to the model and never run
  for (const p of problems) emit('tool', { state: 'failed', connector: p.connector, tool: null, label: `${p.connector}: ${p.error}` });
  if (!tools.length) return { context: problems.length ? `CONNECTOR PROBLEMS (tell the user): ${problems.map((p) => `${p.connector}: ${p.error}`).join('; ')}` : '', calls: [] };
  const calls = await planAndExecute({ tools, text, ask, emit, userId, chatId });
  if (!calls.length && !problems.length) return { context: '', calls };
  const ctxBlock = calls.map((c) => `[${c.connector} → ${c.tool}(${JSON.stringify(c.args)})] ${c.ok ? `RESULT:\n${c.result}` : `FAILED: ${c.error}`}`).join('\n\n');
  return { calls, context: `CONNECTED TOOL RESULTS (real results of tool calls made just now for this message; base your answer on them and say which tool the information came from; if a call failed, say so):\n${ctxBlock}${problems.length ? `\n\nCONNECTOR PROBLEMS: ${problems.map((p) => `${p.connector}: ${p.error}`).join('; ')}` : ''}` };
}
/** Plan (model picks tool calls as JSON) and execute them; emits running / completed / failed. Returns the calls. */
export async function planAndExecute({ tools, text, ask, emit, userId = null, chatId = null }) {
  emit('status', { stage: 'tools', label: `Checking ${[...new Set(tools.map((t) => t.connector))].join(', ')}` });
  const plan = parsePlan(await ask(planPrompt(text, tools)), tools);
  const calls = [];
  for (const c of plan) {
    const id = `${c.tool.key}/${c.tool.name}`;
    if (c.tool.level === 'blocked') continue;
    if (c.tool.level === 'ask') {
      // Needs approval: runs only with an approval the person gave for this tool in this chat (used once, 1 hour).
      const ok = userId ? await one("SELECT id FROM tool_approvals WHERE user_id = ? AND chat_id IS ? AND connector_key = ? AND tool = ? AND status = 'approved' AND created_at > ? ORDER BY decided_at DESC LIMIT 1",
        userId, chatId, c.tool.key, c.tool.name, now() - APPROVAL_TTL) : null;
      if (ok) await run("UPDATE tool_approvals SET status = 'used' WHERE id = ?", ok.id);
      else {
        let approvalId = null;
        if (userId) {
          approvalId = 'tap_' + crypto.randomUUID().replace(/-/g, '').slice(0, 20);
          await run('INSERT INTO tool_approvals (id,user_id,chat_id,connector_key,connector_name,tool,args,status,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
            approvalId, userId, chatId, c.tool.key, c.tool.connector, c.tool.name, JSON.stringify(c.args).slice(0, 4000), 'pending', now());
        }
        calls.push({ connector: c.tool.connector, tool: c.tool.name, args: c.args, ok: false, approval: true, error: 'not run — this tool needs the user\'s approval first; tell the user to approve it and send the message again' });
        emit('tool', { id, state: 'approval_required', approval_id: approvalId, connector: c.tool.connector, tool: c.tool.name, args: c.args, label: `${c.tool.name} needs your approval` });
        continue;
      }
    }
    emit('tool', { id, state: 'running', connector: c.tool.connector, tool: c.tool.name, label: `Running ${c.tool.name} on ${c.tool.connector}` });
    try {
      const result = await c.tool.run(c.args);
      calls.push({ connector: c.tool.connector, tool: c.tool.name, args: c.args, ok: true, result: clip(result) });
      emit('tool', { id, state: 'completed', connector: c.tool.connector, tool: c.tool.name, label: `${c.tool.name} completed` });
    } catch (e) {
      calls.push({ connector: c.tool.connector, tool: c.tool.name, args: c.args, ok: false, error: String(e.message || e).slice(0, 300) });
      emit('tool', { id, state: 'failed', connector: c.tool.connector, tool: c.tool.name, label: `${c.tool.name} failed: ${String(e.message || e).slice(0, 160)}` });
    }
  }
  return calls;
}
/** The tool-results block given to the answering model. */
export function resultsContext(calls) {
  return `CONNECTED TOOL RESULTS (real results of tool calls made just now for this message; base your answer on them and say which tool the information came from; if a call failed, say so):\n${calls.map((c) => `[${c.connector} → ${c.tool}(${JSON.stringify(c.args)})] ${c.ok ? `RESULT:\n${c.result}` : `FAILED: ${c.error}`}`).join('\n\n')}`;
}
/** Tools of one MCP server as chat tools (used by the production self-test with a public server). */
export async function mcpServerTools(name, url, headers = {}) {
  const info = await mcpTools(url, headers);
  return { server: info.server, tools: info.tools.slice(0, 25).map((t) => ({ key: `mcp:${name}`, connector: name, name: t.name, description: t.description, input_schema: t.input_schema || null,
    run: async (args) => { const r = await mcpCall(url, headers, t.name, args); if (r?.isError) throw new Error(clip((r.content || []).map((c) => c.text).join(' '), 300) || 'the tool reported an error'); return r; } })) };
}
export { CONNECTORS };
