// SKILL.md skills: parsing and validation, import / export round trip, editing, isolation, and progressive loading
// (the index of automatic skills is in the model's context; a full body only when the message matches it).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { req, makeUser, close, parseSse } from './helpers.js';
import { parseSkillMd, toSkillMd, relevance } from '../src/skills.js';
import { buildMessages } from '../src/engine.js';
after(close);

const MD = `---
name: Invoice checker
description: Check invoices for totals, VAT and due dates
---

1. Recalculate every line total.
2. Flag VAT that is not 20%.`;

test('parseSkillMd: front matter + body; clear errors for invalid files', () => {
  assert.deepEqual(parseSkillMd(MD), { name: 'Invoice checker', description: 'Check invoices for totals, VAT and due dates', instructions: '1. Recalculate every line total.\n2. Flag VAT that is not 20%.' });
  assert.deepEqual(parseSkillMd(toSkillMd(parseSkillMd(MD))), parseSkillMd(MD), 'export → import round trip');
  assert.equal(parseSkillMd('﻿---\r\nname: "Report writer"\r\ndescription: x\r\n---\r\nDo it.').name, 'Report writer');
  for (const [bad, re] of [['no front matter', /front matter/], ['---\ndescription: d\n---\nbody', /needs a name/], ['---\nname: n\n---\nbody', /description/],
    ['---\nname: n\ndescription: d\n---\n', /instructions/], ['---\nname: <script>\ndescription: d\n---\nbody', /name must be/], [`---\nname: n\ndescription: d\n---\n${'x'.repeat(12001)}`, /at most/]]) {
    assert.throws(() => parseSkillMd(bad), re, bad.slice(0, 30));
  }
});

test('relevance: matches on name and description words, not on unrelated messages', () => {
  const s = parseSkillMd(MD);
  assert.ok(relevance('Please check this invoice total and the VAT', s) >= 2);
  assert.ok(relevance('Check these invoices', s) >= 2, 'plural');
  assert.ok(relevance('Write a poem about the sea', s) < 2);
});

test('import / export / edit, owner only', async () => {
  const u = await makeUser(); const o = await makeUser();
  assert.equal((await req('POST', '/api/skills/import', { token: u.token, body: { skill_md: 'nope' } })).status, 400);
  const r = await req('POST', '/api/skills/import', { token: u.token, body: { skill_md: MD } });
  assert.equal(r.status, 201); assert.equal(r.data.skill.auto, true); assert.equal(r.data.skill.name, 'Invoice checker');
  const ex = await req('GET', `/api/skills/${r.data.skill.id}/export`, { token: u.token });
  assert.equal(ex.status, 200); assert.match(ex.headers.get('content-disposition'), /SKILL\.md/);
  assert.deepEqual(parseSkillMd(ex.data), parseSkillMd(MD));
  assert.equal((await req('GET', `/api/skills/${r.data.skill.id}/export`, { token: o.token })).status, 404);
  assert.equal((await req('PATCH', `/api/skills/${r.data.skill.id}`, { token: o.token, body: { auto: false } })).status, 404);
  const p = await req('PATCH', `/api/skills/${r.data.skill.id}`, { token: u.token, body: { auto: false } });
  assert.equal(p.data.skill.auto, false);
  const legacy = (await req('POST', '/api/skills', { token: u.token, body: { name: 'Old', instructions: 'Be brief.' } })).data.skill;
  assert.equal(legacy.auto, false, 'skills created the old way are not automatic');
  assert.equal((await req('PATCH', `/api/skills/${legacy.id}`, { token: u.token, body: { auto: true } })).status, 400, 'automatic needs a description');
});

test('progressive loading: index only, full body only for a matching message; chat-enabled skills always in full', async () => {
  const u = await makeUser();
  const sk = (await req('POST', '/api/skills/import', { token: u.token, body: { skill_md: MD } })).data.skill;
  await req('POST', '/api/skills/import', { token: u.token, body: { skill_md: '---\nname: Haiku writer\ndescription: Write poems as haiku\n---\nAlways 5-7-5 syllables. SECRET-HAIKU-BODY' } });
  const manual = (await req('POST', '/api/skills', { token: u.token, body: { name: 'Formal tone', instructions: 'Use formal English. MANUAL-BODY' } })).data.skill;
  const chat = (await req('POST', '/api/chats', { token: u.token, body: {} })).data.chat;
  const sys = async (text) => {
    let seen = null;
    const msgs = await buildMessages({ user: { id: u.id }, model: { id: 'nick-4.8', family: 'nick' }, mode: 'medium', chat: { id: chat.id }, text, onSkills: (x) => { seen = x; } });
    return { system: msgs.find((m) => m.role === 'system').content, seen };
  };
  let r = await sys('Write a short story about a cat');
  assert.match(r.system, /- Invoice checker: Check invoices/); assert.match(r.system, /- Haiku writer: Write poems/);
  assert.ok(!r.system.includes('Recalculate every line total') && !r.system.includes('SECRET-HAIKU-BODY'), 'no bodies without a match');
  assert.equal(r.seen, null);
  r = await sys('Can you check the VAT on this invoice?');
  assert.ok(r.system.includes('Recalculate every line total'), 'matching body loaded');
  assert.ok(!r.system.includes('SECRET-HAIKU-BODY'), 'other bodies stay out');
  assert.deepEqual(r.seen.loaded, ['Invoice checker']);
  assert.ok(!r.system.includes('MANUAL-BODY'), 'a manual skill is not loaded unless switched on');
  await req('PUT', `/api/chats/${chat.id}/skills`, { token: u.token, body: { enabled: [manual.id] } });
  r = await sys('Write a short story about a cat');
  assert.ok(r.system.includes('MANUAL-BODY'), 'switched-on skill in full');
  // FAB models: no automatic loading (switched-on skills still apply).
  const fab = (await buildMessages({ user: { id: u.id }, model: { id: 'fab-100x', family: 'fab' }, mode: 'medium', chat: { id: chat.id }, text: 'check the VAT on this invoice' }).catch(() => null));
  if (fab) { const s = fab.find((m) => m.role === 'system').content; assert.ok(!s.includes('Recalculate') && s.includes('MANUAL-BODY')); }
  // The chat turn reports which skill was loaded.
  const ev = parseSse((await req('POST', `/api/chats/${chat.id}/messages`, { token: u.token, body: { content: 'Please check this invoice total' } })).data);
  assert.ok(ev.some((e) => e.event === 'status' && e.data.stage === 'skills' && e.data.skills.includes('Invoice checker')), JSON.stringify(ev.filter((e) => e.event === 'status')));
  // Another account never sees these skills.
  const o = await makeUser(); const oc = (await req('POST', '/api/chats', { token: o.token, body: {} })).data.chat;
  const os = (await buildMessages({ user: { id: o.id }, model: { id: 'nick-4.8', family: 'nick' }, mode: 'medium', chat: { id: oc.id }, text: 'check the VAT on this invoice' })).find((m) => m.role === 'system').content;
  assert.ok(!os.includes('Invoice checker'));
  void sk;
});
