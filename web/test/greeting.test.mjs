// The home greeting: neutral, local-time only, the signed-in person's own first name. No religious, cultural or
// ethnicity-based phrases. Same rules as android/src/com/approxtech/ai/Greeting.java (StartupJvmTest).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { greeting, timeGreeting, firstName } from '../js/greeting.js';

const BANNED = /peace be upon|salam|assalam|alaikum|as-salaam|khuda hafiz|allah|insha|masha|bismillah|alhamdulillah|jazak|god bless|bless(ed|ing)|amen|namaste|shalom|eid mubarak|ramadan|christmas|diwali|sat sri akal/i;

test('time of day → Good morning / Good afternoon / Good evening / Hello', () => {
  const want = (h) => (h >= 5 && h < 12 ? 'Good morning' : h >= 12 && h < 17 ? 'Good afternoon' : h >= 17 && h < 22 ? 'Good evening' : 'Hello');
  for (let h = 0; h < 24; h++) assert.equal(timeGreeting(h), want(h), `hour ${h}`);
  assert.equal(greeting({ displayName: 'Umer Khan', hour: 9 }).title, 'Good morning, Umer');
  assert.equal(greeting({ displayName: 'Sara Ali', hour: 13 }).title, 'Good afternoon, Sara');
  assert.equal(greeting({ displayName: 'li', hour: 19 }).title, 'Good evening, Li');
  assert.equal(greeting({ displayName: 'Umer', hour: 23 }).title, 'Hello, Umer');
  assert.equal(greeting({ displayName: 'Umer', hour: 3 }).title, 'Hello, Umer');
});

test('name comes from the signed-in profile; nothing is hardcoded; no name → no ", name"', () => {
  assert.equal(firstName({ displayName: '  Zainab   Noor ' }), 'Zainab');
  assert.equal(firstName({ displayName: '', email: 'maria.lopez@example.com' }), 'Maria');
  assert.equal(firstName({ displayName: '', email: 'uq866108@gmail.com' }), '', 'a random handle is not a name');
  assert.equal(greeting({ hour: 10 }).title, 'Good morning');
  assert.equal(greeting({ email: 'uq866108@gmail.com', hour: 15 }).title, 'Good afternoon');
  const src = readFileSync(new URL('../js/greeting.js', import.meta.url), 'utf8');
  assert.ok(!/umer|umar/i.test(src.replace(/\/\/.*|\/\*[\s\S]*?\*\//g, '')), 'no person\'s name in the greeting code');
});

test('every greeting, at every hour, is neutral', () => {
  for (let h = 0; h < 24; h++) {
    const g = greeting({ displayName: 'Alex', hour: h });
    assert.match(g.title, /^(Good morning|Good afternoon|Good evening|Hello), Alex$/);
    assert.ok(!BANNED.test(g.title + g.subtitle));
  }
});

test('no religious greeting text anywhere in the user-facing web or Android source', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const hits = [];
  const walk = (d) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (/node_modules|\/test|robotest|jvmtest|\/build\b|\.git/.test(p)) continue;
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else if (/\.(js|html|java|xml|json)$/.test(f) && st.size < 2_000_000) {
        const t = readFileSync(p, 'utf8');
        // Strings the app SHOWS. (Recognising a greeting the user typed — taskcontext.js, OfflineBrain input match — is not shown.)
        for (const m of t.matchAll(/(['"`])((?:(?!\1)[^\\\n]|\\.){0,300})\1/g)) if (/peace be upon|assalam|alaikum|god bless|bismillah|insha'?allah|masha'?allah|^salam\b|\bsalam!/i.test(m[2])) hits.push(`${p}: ${m[2].slice(0, 80)}`);
      }
    }
  };
  for (const d of ['web', 'android/src', 'android/res', 'android-standalone/src']) { try { walk(join(root, d)); } catch { /* absent */ } }
  const allowed = (x) => /OfflineBrain\.java: \(hi\|hello/.test(x) || /taskcontext/.test(x);
  assert.deepEqual(hits.filter((x) => !allowed(x)), []);
});
