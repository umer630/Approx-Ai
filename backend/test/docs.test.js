// Approx Doc: documents, folders, versions, favorites, sharing, archive/restore, search, download, save-from-chat and
// the document assistant. Every check uses two real accounts so isolation is tested, not assumed.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { req, makeUser, parseSse, close, db } from './helpers.js';
after(close);

const A = await makeUser(); const B = await makeUser(); const C = await makeUser();
const as = (u) => ({ token: u.token });

test('folders: nested, own only, no cycles, delete only when empty', async () => {
  const top = (await req('POST', '/api/doc-folders', { ...as(A), body: { name: 'Clients' } })).data.folder;
  const sub = (await req('POST', '/api/doc-folders', { ...as(A), body: { name: 'Acme', parent_id: top.id } }));
  assert.equal(sub.status, 201);
  assert.equal((await req('PATCH', `/api/doc-folders/${top.id}`, { ...as(A), body: { parent_id: sub.data.folder.id } })).status, 400, 'no folder inside itself');
  assert.equal((await req('POST', '/api/doc-folders', { ...as(B), body: { name: 'x', parent_id: top.id } })).status, 400, 'B cannot nest under A');
  assert.equal((await req('GET', '/api/doc-folders', as(B))).data.folders.length, 0);
  const d = (await req('POST', '/api/docs', { ...as(A), body: { title: 'In folder', folder_id: sub.data.folder.id } })).data.doc;
  assert.equal((await req('DELETE', `/api/doc-folders/${sub.data.folder.id}`, as(A))).status, 409, 'not empty');
  await req('PATCH', `/api/docs/${d.id}`, { ...as(A), body: { folder_id: null } });
  assert.equal((await req('DELETE', `/api/doc-folders/${sub.data.folder.id}`, as(A))).status, 200);
});

test('documents: create, edit with versions, conflict detection, restore keeps history', async () => {
  const d = (await req('POST', '/api/docs', { ...as(A), body: { title: 'Plan', content: 'v1 text', category: 'business' } })).data.doc;
  assert.equal(d.version, 1);
  const e = await req('PATCH', `/api/docs/${d.id}`, { ...as(A), body: { content: 'v2 text', base_version: 1 } });
  assert.equal(e.status, 200); assert.equal(e.data.doc.version, 2);
  const stale = await req('PATCH', `/api/docs/${d.id}`, { ...as(A), body: { content: 'stale', base_version: 1 } });
  assert.equal(stale.status, 409); assert.equal(stale.data.error.code, 'version_conflict');
  const vs = (await req('GET', `/api/docs/${d.id}/versions`, as(A))).data;
  assert.deepEqual(vs.versions.map((v) => v.version), [2, 1]);
  assert.equal((await req('GET', `/api/docs/${d.id}/versions/1`, as(A))).data.version.content, 'v1 text');
  assert.equal((await req('POST', `/api/docs/${d.id}/versions/1/restore`, as(A))).data.version, 3);
  const now = (await req('GET', `/api/docs/${d.id}`, as(A))).data.doc;
  assert.equal(now.content, 'v1 text'); assert.equal(now.version, 3);
  assert.equal((await req('GET', `/api/docs/${d.id}/versions`, as(A))).data.versions.length, 3, 'history is kept');
});

test('isolation: another account cannot read, edit, list, version, download or delete', async () => {
  const d = (await req('POST', '/api/docs', { ...as(A), body: { title: 'Private', content: 'secret of A' } })).data.doc;
  for (const [m, p, body] of [['GET', `/api/docs/${d.id}`], ['PATCH', `/api/docs/${d.id}`, { content: 'x' }], ['GET', `/api/docs/${d.id}/versions`], ['GET', `/api/docs/${d.id}/download`],
    ['DELETE', `/api/docs/${d.id}`], ['POST', `/api/docs/${d.id}/favorite`, {}], ['GET', `/api/docs/${d.id}/shares`], ['POST', `/api/docs/${d.id}/shares`, { email: C.email }]]) {
    assert.equal((await req(m, p, { ...as(B), body })).status, 404, `${m} ${p}`);
  }
  for (const section of ['all', 'recent', 'shared', 'favorites', 'archived']) {
    assert.ok(!JSON.stringify((await req('GET', `/api/docs?section=${section}&q=secret`, as(B))).data).includes('secret of A'), section);
  }
  const ai = await req('POST', '/api/docs/ai', { ...as(B), body: { action: 'summarize', document_ids: [d.id] } });
  assert.equal(ai.status, 404, 'the assistant cannot be pointed at someone else\'s document');
  assert.equal((await req('GET', `/api/docs/${d.id}`)).status, 401, 'signed-out gets nothing');
});

test('sharing: view vs edit, owner-only actions, revocation removes access', async () => {
  const d = (await req('POST', '/api/docs', { ...as(A), body: { title: 'Shared spec', content: 'spec body' } })).data.doc;
  assert.equal((await req('POST', `/api/docs/${d.id}/shares`, { ...as(A), body: { email: 'nobody-here@example.com' } })).status, 400);
  const sv = await req('POST', `/api/docs/${d.id}/shares`, { ...as(A), body: { email: B.email, permission: 'view' } });
  assert.equal(sv.status, 201);
  const shared = (await req('GET', '/api/docs?section=shared', as(B))).data.docs;
  assert.equal(shared.length, 1); assert.equal(shared[0].access, 'view');
  assert.equal((await req('GET', `/api/docs/${d.id}`, as(B))).data.doc.content, 'spec body');
  assert.equal((await req('PATCH', `/api/docs/${d.id}`, { ...as(B), body: { content: 'B edit' } })).status, 403, 'view cannot edit');
  await req('POST', `/api/docs/${d.id}/shares`, { ...as(A), body: { email: B.email, permission: 'edit' } });
  const ed = await req('PATCH', `/api/docs/${d.id}`, { ...as(B), body: { content: 'B edit' } });
  assert.equal(ed.status, 200);
  assert.equal((await req('GET', `/api/docs/${d.id}/versions`, as(A))).data.versions[0].author, B.email, 'the editor is recorded');
  for (const body of [{ archived: true }, { folder_id: null }, { knowledge: true }]) assert.equal((await req('PATCH', `/api/docs/${d.id}`, { ...as(B), body })).status, 403, JSON.stringify(body));
  assert.equal((await req('POST', `/api/docs/${d.id}/shares`, { ...as(B), body: { email: C.email } })).status, 403, 'only the owner re-shares');
  assert.equal((await req('GET', `/api/docs/${d.id}`, as(C))).status, 404, 'a third person still has nothing');
  const sh = (await req('GET', `/api/docs/${d.id}/shares`, as(A))).data.shares;
  assert.equal(sh.length, 1, 'a re-share replaces the earlier one');
  assert.equal((await req('DELETE', `/api/docs/${d.id}/shares/${sh[0].id}`, as(A))).status, 200);
  assert.equal((await req('GET', `/api/docs/${d.id}`, as(B))).status, 404, 'revoked');
  assert.equal((await req('GET', '/api/docs?section=shared', as(B))).data.docs.length, 0);
});

test('archive → restore → permanent delete only after archive; favorites and sections', async () => {
  const d = (await req('POST', '/api/docs', { ...as(A), body: { title: 'Arch', content: 'tech', category: 'technical', knowledge: true } })).data.doc;
  await req('POST', `/api/docs/${d.id}/favorite`, { ...as(A), body: {} });
  const ids = async (section) => (await req('GET', `/api/docs?section=${section}`, as(A))).data.docs.map((x) => x.id);
  for (const s of ['all', 'favorites', 'technical', 'knowledge', 'recent']) assert.ok((await ids(s)).includes(d.id), s);
  assert.ok(!(await ids('business')).includes(d.id));
  assert.equal((await req('DELETE', `/api/docs/${d.id}`, as(A))).status, 409, 'must archive first');
  await req('PATCH', `/api/docs/${d.id}`, { ...as(A), body: { archived: true } });
  assert.ok(!(await ids('all')).includes(d.id)); assert.ok((await ids('archived')).includes(d.id));
  await req('PATCH', `/api/docs/${d.id}`, { ...as(A), body: { archived: false } });
  assert.ok((await ids('all')).includes(d.id), 'restored');
  await req('PATCH', `/api/docs/${d.id}`, { ...as(A), body: { archived: true } });
  assert.equal((await req('DELETE', `/api/docs/${d.id}`, as(A))).status, 200);
  assert.equal(Number((await db.one('SELECT COUNT(*) AS n FROM document_versions WHERE document_id = ?', d.id)).n), 0);
});

test('uploaded files become documents: search inside file text, download the original', async () => {
  const up = await req('POST', '/api/files', { ...as(A), raw: true, body: 'Invoice total: 4,250 EUR due on 12 March.', headers: { 'x-filename': 'invoice.txt', 'content-type': 'application/octet-stream' } });
  assert.equal(up.status, 201, JSON.stringify(up.data));
  const fileId = (up.data.file || up.data).id;
  const d = (await req('POST', '/api/docs', { ...as(A), body: { title: 'invoice.txt', file_id: fileId } })).data.doc;
  assert.equal(d.kind, 'file');
  assert.equal((await req('POST', '/api/docs', { ...as(B), body: { title: 'steal', file_id: fileId } })).status, 400, 'B cannot attach A\'s file');
  const found = (await req('GET', '/api/docs?q=4,250', as(A))).data.docs;
  assert.ok(found.some((x) => x.id === d.id && x.snippet.includes('4,250')), JSON.stringify(found));
  const dl = await req('GET', `/api/docs/${d.id}/download`, as(A));
  assert.equal(dl.status, 200); assert.equal(dl.data, 'Invoice total: 4,250 EUR due on 12 March.');
  const note = (await req('POST', '/api/docs', { ...as(A), body: { title: 'Notes', content: 'hello' } })).data.doc;
  const md = await req('GET', `/api/docs/${note.id}/download`, as(A));
  assert.equal(md.data, '# Notes\n\nhello'); assert.match(md.headers.get('content-disposition'), /Notes\.md/);
});

test('save from chat: an AI response and a whole chat record, own chats only', async () => {
  const chat = (await req('POST', '/api/chats', { ...as(A), body: {} })).data.chat;
  parseSse((await req('POST', `/api/chats/${chat.id}/messages`, { ...as(A), body: { content: 'Explain the release checklist' } })).data);
  const msgs = (await req('GET', `/api/chats/${chat.id}`, as(A))).data.messages;
  const reply = msgs.find((m) => m.role === 'assistant');
  const s1 = await req('POST', '/api/docs/from-message', { ...as(A), body: { message_id: reply.id } });
  assert.equal(s1.status, 201); assert.equal(s1.data.doc.kind, 'ai_response');
  assert.equal((await req('GET', `/api/docs/${s1.data.doc.id}`, as(A))).data.doc.content, reply.content);
  assert.equal((await req('POST', '/api/docs/from-message', { ...as(B), body: { message_id: reply.id } })).status, 404);
  const s2 = await req('POST', '/api/docs/from-chat', { ...as(A), body: { chat_id: chat.id } });
  assert.equal(s2.status, 201); assert.equal(s2.data.doc.kind, 'chat_record');
  const body = (await req('GET', `/api/docs/${s2.data.doc.id}`, as(A))).data.doc.content;
  assert.match(body, /### You — .*\n\nExplain the release checklist/);
  assert.equal((await req('POST', '/api/docs/from-chat', { ...as(B), body: { chat_id: chat.id } })).status, 404);
  assert.ok((await req('GET', '/api/docs?section=chats', as(A))).data.docs.length >= 2);
});

test('assistant: grounded in the chosen documents only, numbered sources, no answer without documents', async () => {
  const fresh = await makeUser();
  const none = await req('POST', '/api/docs/ai', { ...as(fresh), body: { action: 'ask', prompt: 'What is the budget?' } });
  assert.equal(none.status, 422, 'no documents → no invented answer');
  const d1 = (await req('POST', '/api/docs', { ...as(fresh), body: { title: 'Budget 2027', content: 'The marketing budget is 120000 for 2027.' } })).data.doc;
  const d2 = (await req('POST', '/api/docs', { ...as(fresh), body: { title: 'Budget 2026', content: 'The marketing budget was 90000 in 2026.' } })).data.doc;
  const other = (await req('POST', '/api/docs', { ...as(A), body: { title: 'A only', content: 'A-ONLY-MARKER' } })).data.doc;
  const r = await req('POST', '/api/docs/ai', { ...as(fresh), body: { action: 'compare', document_ids: [d1.id, d2.id], save: true } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.sources.map((x) => x.title), ['Budget 2027', 'Budget 2026']);
  assert.ok(r.data.doc && r.data.doc.kind === 'report', 'saved as a report');
  const saved = (await req('GET', `/api/docs/${r.data.doc.id}`, as(fresh))).data.doc.content;
  assert.match(saved, /\*\*Sources:\*\* \[1\] Budget 2027; \[2\] Budget 2026/);
  // The model request carried exactly these sources and nothing of another account.
  const all = await req('POST', '/api/docs/ai', { ...as(fresh), body: { action: 'ask', prompt: 'marketing budget' } });
  assert.equal(all.status, 200);
  assert.ok(!JSON.stringify(all.data).includes('A-ONLY-MARKER') && !all.data.sources.some((x) => x.id === other.id));
  assert.equal((await req('POST', '/api/docs/ai', { ...as(fresh), body: { action: 'compare', document_ids: [d1.id] } })).status, 400);
  const empty = (await req('POST', '/api/docs', { ...as(fresh), body: { title: 'Empty' } })).data.doc;
  assert.equal((await req('POST', '/api/docs/ai', { ...as(fresh), body: { action: 'summarize', document_ids: [empty.id] } })).status, 422);
});

test('sheets: formulas validated and stored, computed values in search, the assistant and CSV download', async () => {
  const bad = await req('POST', '/api/docs', { ...as(A), body: { title: 'Bad', format: 'sheet', content: '{"cells":{"A0":"1"}}' } });
  assert.equal(bad.status, 400); assert.equal(bad.data.error.code, 'invalid_sheet');
  const cells = { A1: 'Month', B1: 'Revenue', A2: 'Jan', B2: '1000', A3: 'Feb', B3: '1500', A4: 'Total', B4: '=SUM(B2:B3)' };
  const d = (await req('POST', '/api/docs', { ...as(A), body: { title: 'Revenue', format: 'sheet', content: { cells } } })).data.doc;
  assert.equal(d.format, 'sheet');
  const got = (await req('GET', `/api/docs/${d.id}`, as(A))).data.doc;
  assert.deepEqual(JSON.parse(got.content).cells, cells, 'raw formulas are stored');
  const csv = await req('GET', `/api/docs/${d.id}/download`, as(A));
  assert.match(csv.headers.get('content-type'), /text\/csv/); assert.match(csv.headers.get('content-disposition'), /Revenue\.csv/);
  assert.equal(csv.data.replace(/^\uFEFF/, ''), 'Month,Revenue\nJan,1000\nFeb,1500\nTotal,2500', 'computed values, not formulas');
  const e = await req('PATCH', `/api/docs/${d.id}`, { ...as(A), body: { content: { cells: { ...cells, B3: '2000' } }, base_version: 1 } });
  assert.equal(e.status, 200); assert.equal(e.data.doc.version, 2);
  assert.equal((await req('PATCH', `/api/docs/${d.id}`, { ...as(A), body: { content: 'not json' } })).status, 400);
  const ai = await req('POST', '/api/docs/ai', { ...as(A), body: { action: 'analyze', document_ids: [d.id] } });
  assert.equal(ai.status, 200); assert.equal(ai.data.sources[0].title, 'Revenue');
  const v = (await req('GET', `/api/docs?section=all&q=Revenue`, as(A))).data.docs.find((x) => x.id === d.id);
  assert.equal(v.preview, '', 'no raw JSON in list previews');
});
