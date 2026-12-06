// Suite connectors (Google Workspace, Microsoft 365): one sign-in, read-only scopes, unique tool names, and every tool
// runs against provider-shaped answers, calling only its provider's hosts with the account's token and never writing.
import test from 'node:test';
import assert from 'node:assert/strict';

const { connectorDef, BUILTIN_TOOLS, CONNECTORS } = await import('../src/connectors.js');
const { serviceDisabled } = await import('../src/connectorkit.js');

const GW = connectorDef('google-workspace'); const MS = connectorDef('microsoft-365-suite');
const ARGS = { query: 'ann', thread_id: 't1', file_id: 'f1', document: 'https://docs.google.com/document/d/DOC12345/edit', spreadsheet: 'SHEET12345', presentation: 'PRES12345',
  from: '2026-01-01T00:00:00Z', to: '2026-01-08T00:00:00Z', message_id: 'AAMkAGI2THVSAAA=', item_id: '01ABCDEF', team_id: '19abcdef-1234', site_id: 'contoso.sharepoint.com,abc,def',
  worksheet: 'Sheet1', page_id: '1-abcdef!12' };
const FIX = [
  [/people:searchContacts/, { results: [{ person: { names: [{ displayName: 'Ann Lee' }], emailAddresses: [{ value: 'ann@example.com' }] } }] }],
  [/connections/, { connections: [{ names: [{ displayName: 'Bo' }] }] }],
  [/\/users\/@me\/lists/, { items: [{ id: 'L1', title: 'My Tasks' }] }],
  [/\/lists\/L1\/tasks/, { items: [{ title: 'Pay rent', status: 'needsAction', due: '2026-01-02T00:00:00Z' }] }],
  [/\/messages\?maxResults/, { messages: [{ id: 'm1' }] }],
  [/\/messages\/m1/, { snippet: 'hi', threadId: 't1', payload: { headers: [{ name: 'Subject', value: 'Hello' }] } }],
  [/\/threads\/t1/, { messages: [] }],
  [/\/export\?/, 'exported text'],
  [/\/drive\/v3\/files\/f1\?fields=id,name,mimeType,size$/, { name: 'Doc', mimeType: 'application/vnd.google-apps.document' }],
  [/\/drive\/v3\/files/, { files: [] }],
  [/documents\/DOC12345/, { title: 'Doc', body: { content: [{ paragraph: { elements: [{ textRun: { content: 'Hello doc\n' } }] } }] } }],
  [/spreadsheets\/SHEET12345\/values/, { range: 'A1:B2', values: [['a', 'b']] }],
  [/spreadsheets\/SHEET12345/, { properties: { title: 'S' }, sheets: [] }],
  [/presentations\/PRES12345/, { title: 'P', slides: [] }],
  [/freeBusy/, { calendars: { primary: { busy: [] } } }],
  [/calendar\/v3/, { items: [] }],
  [/todo\/lists\?/, { value: [{ id: 'TL1', displayName: 'Tasks', wellknownListName: 'defaultList' }] }],
  [/todo\/lists\/TL1\/tasks/, { value: [{ title: 'Call Bo', status: 'notStarted', importance: 'normal' }] }],
  [/planner\/tasks/, { value: [{ id: 'p1', title: 'Ship it', percentComplete: 50 }] }],
  [/onenote\/pages\/[^?]+\/content/, '<html><body><p>Note &amp; text</p></body></html>'],
  [/onenote\/pages/, { value: [{ id: 'n1', title: 'Ideas' }] }],
  [/workbook\/worksheets\('Sheet1'\)/, { address: 'Sheet1!A1:B2', values: [[1, 2], [3, 4]] }],
  [/workbook\/worksheets/, { value: [{ name: 'Sheet1', position: 0, visibility: 'Visible' }] }],
  [/\/me\/contacts/, { value: [{ displayName: 'Ann Lee', emailAddresses: [{ address: 'ann@example.com' }] }] }],
  [/\/items\/01ABCDEF$/, { name: 'a.txt', size: 5, webUrl: 'https://x' }],
  [/\/content$/, 'hello'],
  [/graph\.microsoft\.com/, { value: [] }],
];
const HOSTS = { 'google-workspace': ['gmail.googleapis.com', 'www.googleapis.com', 'docs.googleapis.com', 'sheets.googleapis.com', 'slides.googleapis.com', 'people.googleapis.com', 'tasks.googleapis.com'],
  'microsoft-365-suite': ['graph.microsoft.com'] };

test('suites: one sign-in each, read-only scopes, listed services, unique tool names', () => {
  assert.equal(CONNECTORS.filter((c) => c.suite).length, 2);
  assert.ok(GW.scopes.every((s) => ['openid', 'email'].includes(s) || /\.readonly$/.test(s)), 'Google suite asks only read-only scopes');
  assert.ok(MS.scopes.every((s) => !/Write|Send|ReadWrite/.test(s)), 'Microsoft suite asks only read scopes');
  assert.ok(!MS.scopes.includes('ChannelMessage.Read.All'), 'no admin-consent scope in the suite');
  for (const d of [GW, MS]) {
    const names = BUILTIN_TOOLS[d.id].map((t) => t.name);
    assert.equal(new Set(names).size, names.length, `${d.id} tool names are unique`);
    assert.ok(d.includes.length >= 8 && d.access.length, d.id);
    assert.ok(BUILTIN_TOOLS[d.id].every((t) => !t.write), `${d.id} has no write tools`);
  }
  assert.ok(BUILTIN_TOOLS['google-workspace'].length >= 16 && BUILTIN_TOOLS['microsoft-365-suite'].length >= 23);
});

test('suites: every tool calls only its provider with the account token, reads only, and maps the answer', async () => {
  for (const k of Object.keys(process.env)) if (/^(GOOGLE|MICROSOFT)_OAUTH_.*_URL$/.test(k)) delete process.env[k];
  const realFetch = globalThis.fetch; const seen = [];
  globalThis.fetch = async (url, init = {}) => {
    const s = String(url); seen.push({ url: s, method: init.method || 'GET', headers: init.headers || {} });
    const body = FIX.find(([re]) => re.test(s))?.[1] ?? {};
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: 200, headers: { 'content-type': typeof body === 'string' ? 'text/plain' : 'application/json' } });
  };
  let n = 0;
  try {
    for (const def of [GW, MS]) {
      for (const t of BUILTIN_TOOLS[def.id]) {
        seen.length = 0;
        const args = Object.fromEntries((t.input_schema.required || []).map((p) => [p, ARGS[p]]));
        let out; try { out = await t.run(def, `tok-${def.id}`, args); } catch (e) { assert.fail(`${def.id}/${t.name} threw: ${e.message}`); }
        assert.ok(out != null && seen.length, `${def.id}/${t.name}`);
        for (const s of seen) {
          assert.ok(HOSTS[def.id].includes(new URL(s.url).host), `${def.id}/${t.name} called ${new URL(s.url).host}`);
          const h = Object.fromEntries(Object.entries(s.headers).map(([a, b]) => [a.toLowerCase(), b]));
          assert.equal(h.authorization, `Bearer tok-${def.id}`, `${def.id}/${t.name} auth`);
          assert.ok(s.method === 'GET' || /freeBusy/.test(s.url), `${def.id}/${t.name} only reads`);
        }
        n++;
      }
    }
    const run = (def, name, a) => BUILTIN_TOOLS[def.id].find((t) => t.name === name).run(def, `tok-${def.id}`, a);
    assert.deepEqual((await run(GW, 'contacts_search', { query: 'ann' }))[0].emails, ['ann@example.com']);
    assert.equal((await run(GW, 'tasks_list_tasks', {}))[0].title, 'Pay rent');
    assert.equal((await run(GW, 'docs_read_document', { document: ARGS.document })).text, 'Hello doc\n');
    assert.equal((await run(MS, 'todo_tasks', {}))[0].title, 'Call Bo');
    assert.equal((await run(MS, 'onenote_read_page', { page_id: ARGS.page_id })).text, 'Note & text');
    assert.deepEqual((await run(MS, 'excel_read_range', { item_id: '01ABCDEF', worksheet: 'Sheet1', range: 'A1:B2' })).rows, [[1, 2], [3, 4]]);
    await assert.rejects(run(MS, 'excel_read_range', { item_id: '01ABCDEF', worksheet: 'Sheet1', range: "A1');DROP" }), /valid cell range/);
  } finally { globalThis.fetch = realFetch; }
  assert.equal(n, BUILTIN_TOOLS['google-workspace'].length + BUILTIN_TOOLS['microsoft-365-suite'].length);
});

test('Google API disabled in the Cloud project → a clear "enable this API" message, not "permission denied"', () => {
  const e = serviceDisabled({ error: { code: 403, message: 'Google People API has not been used in project 675179225441 before or it is disabled.', details: [{ reason: 'SERVICE_DISABLED', metadata: { serviceTitle: 'Google People API' } }] } });
  assert.equal(e.code, 'google_api_disabled');
  assert.match(e.message, /Google People API is not enabled in Google Cloud project 675179225441/);
  assert.equal(serviceDisabled({ error: { message: 'Request had insufficient authentication scopes.' } }), null);
});
