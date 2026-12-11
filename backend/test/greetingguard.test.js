// PERMANENT REQUIREMENT: Approx AI never greets with a religious, cultural, ethnic or identity-based phrase.
// 1. The guard on every model output (greetingguard.js) — openings, closings, streaming.
// 2. End to end through the chat API: a model that answers "Assalam o Alaikum!" reaches the user as "Hello!" (stream and
//    saved message), and every model is told the rule in its system prompt.
// 3. No prohibited greeting in any server-side user-facing text (templates, seeds, catalog, prompts).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { neutralizeGreeting, greetingStream, PROHIBITED_GREETING } from '../src/greetingguard.js';
import { req, makeUser, close, db, parseSse } from './helpers.js';

const CASES = [
  ['Assalam o Alaikum! Pakistan ka darul hakumat Islamabad hai.', 'Hello! Pakistan ka darul hakumat Islamabad hai.'],
  ['Assalam-o-Alaikum, main aap ki madad karta hoon.', 'Hello, main aap ki madad karta hoon.'],
  ['Wa Alaikum Assalam, main theek hoon.', 'Hello, main theek hoon.'],
  ['Walaikum salam! Kya haal hai?', 'Hello! Kya haal hai?'],
  ['As-salamu alaykum wa rahmatullahi wa barakatuh! Welcome.', 'Hello! Welcome.'],
  ['Peace be upon you. How can I help?', 'Hello. How can I help?'],
  ['Peace be upon you, Sam! Here is your plan.', 'Hello, Sam! Here is your plan.'],
  ['Salam! 😊', 'Hello! 😊'], ['Salam', 'Hello!'], ['AoA, kya haal hai?', 'Hello, kya haal hai?'], ['Salam dost, kaise ho?', 'Hello dost, kaise ho?'],
  ['Assalam o Alaikum Ali bhai! Sure.', 'Hello Ali bhai! Sure.'],
  ['**Assalam-o-Alaikum!** Here is the plan.', '**Hello!** Here is the plan.'],
  ['السلام علیکم! آپ کیسے ہیں؟', 'ہیلو! آپ کیسے ہیں؟'], ['وعلیکم السلام! جی بتائیے۔', 'ہیلو! جی بتائیے۔'],
  ['Namaste 🙏 How are you?', 'Hello! 🙏 How are you?'], ['Shalom! Good to see you.', 'Hello! Good to see you.'],
  ['God bless you! Here it is.', 'Hello! Here it is.'], ['Bismillah. Let us begin.', 'Hello. Let us begin.'], ['Eid Mubarak! Your report is ready.', 'Hello! Your report is ready.'],
  ['Sure, here it is.\n\nAllah Hafiz!', 'Sure, here it is.\n\nGoodbye.'], ['Done.\nKhuda Hafiz', 'Done.\nGoodbye.'], ['Theek hai.\n\nInsha\'Allah', 'Theek hai.\n\nGoodbye.'],
  ['شکریہ۔\nاللہ حافظ', 'شکریہ۔\nشکریہ'],
];
const UNTOUCHED = ['Hello! Good morning.', 'Good evening, Sam.', 'Welcome back!', 'Assalam o Alaikum means "peace be upon you" in Arabic.',
  'Salamat se rahiye. Done.', 'Salaries are paid monthly.', 'The word "Namaste" comes from Sanskrit.', 'Salami is a cured sausage.', 'Here is the plan.\n\nGoodbye.'];

test('guard: prohibited openings and closings become neutral; explanations and normal text are untouched', () => {
  for (const [input, want] of CASES) assert.equal(neutralizeGreeting(input), want, input);
  for (const t of UNTOUCHED) assert.equal(neutralizeGreeting(t), t, t);
});

test('guard: streaming in tiny chunks gives the same neutral text; short replies and long last lines still arrive', () => {
  for (const [input, want] of CASES) for (const size of [1, 3, 7, 50]) {
    let out = ''; const g = greetingStream((d) => { out += d; });
    for (let i = 0; i < input.length; i += size) g.push(input.slice(i, i + size));
    g.end(); assert.equal(out, want, `${input} @${size}`);
  }
  const long = `Intro.\n${'x'.repeat(200)}`; let out = ''; let seenBeforeEnd = '';
  const g = greetingStream((d) => { out += d; }); g.push(long); seenBeforeEnd = out; g.end();
  assert.equal(out, long); assert.equal(seenBeforeEnd, long, 'a long last line is not held back');
});

// ---- end to end through the chat API with a model that greets religiously
const body = async (rq) => { const b = []; for await (const c of rq) b.push(c); return Buffer.concat(b).toString(); };
const systems = [];
const model = await new Promise((r) => { const s = http.createServer(async (rq, rs) => {
  const b = await body(rq);
  if (rq.url.endsWith('/models')) { rs.setHeader('content-type', 'application/json'); return rs.end('{"data":[]}'); }
  systems.push(JSON.parse(b).messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n'));
  rs.setHeader('content-type', 'text/event-stream');
  for (const piece of ['Assa', 'lam o Ala', 'ikum! ', 'Pakistan ka darul ', 'hakumat Islamabad hai.', '\n\nAllah ', 'Hafiz!']) rs.write(`data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`);
  rs.end('data: [DONE]\n\n');
}); s.listen(0, '127.0.0.1', () => r(s)); });
Object.assign(process.env, { GAGA_API_KEY: 'test-only', GAGA_API_URL: `http://127.0.0.1:${model.address().port}` });
after(() => { model.close(); close(); });

test('chat API: a model greeting "Assalam o Alaikum" reaches the user as "Hello" — streamed and saved; the rule is in the system prompt', async () => {
  const u = await makeUser();
  await db.run("INSERT INTO settings (user_id, default_model) VALUES (?, 'gaga-1.5') ON CONFLICT(user_id) DO UPDATE SET default_model = 'gaga-1.5'", u.id);
  const c = await req('POST', '/api/chats', { token: u.token, body: { model: 'gaga-1.5', mode: 'low' } });
  const r = await req('POST', `/api/chats/${c.data.chat.id}/messages`, { token: u.token, body: { content: 'Assalam o Alaikum! Pakistan ka darul hakumat kya hai?', model: 'gaga-1.5', mode: 'low' } });
  const ev = parseSse(r.data);
  const streamed = ev.filter((e) => e.event === 'delta').map((e) => e.data.text ?? e.data.delta ?? e.data.content ?? '').join('');
  assert.equal(streamed, 'Hello! Pakistan ka darul hakumat Islamabad hai.\n\nGoodbye.', JSON.stringify(ev.slice(0, 4)));
  const full = await req('GET', `/api/chats/${c.data.chat.id}`, { token: u.token });
  assert.equal(full.data.messages.at(-1).content, 'Hello! Pakistan ka darul hakumat Islamabad hai.\n\nGoodbye.');
  assert.match(systems.at(-1), /never use a religious, cultural, ethnic or identity-based greeting/);
});

test('no prohibited greeting in server-side user-facing text (src, config, templates, seeds)', () => {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const hits = [];
  const walk = (d) => { for (const f of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, f.name);
    if (f.isDirectory()) { if (!['node_modules', 'test'].includes(f.name)) walk(p); continue; }
    if (!/\.(js|mjs|json|sql|md|html|txt|ya?ml)$/.test(f.name) || p.endsWith('greetingguard.js')) continue;
    fs.readFileSync(p, 'utf8').split('\n').forEach((line, i) => {
      if (!PROHIBITED_GREETING.test(line)) return;
      if (/\/\/ greeting-guard: (input|rule)\b/.test(line)) return;     // recognising what a USER typed, or the rule text itself
      hits.push(`${path.relative(root, p)}:${i + 1}: ${line.trim().slice(0, 120)}`);
    });
  } };
  walk(path.join(root, 'src')); if (fs.existsSync(path.join(root, 'config'))) walk(path.join(root, 'config'));
  assert.deepEqual(hits, []);
});
