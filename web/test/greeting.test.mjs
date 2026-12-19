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

test('PERMANENT: no religious, cultural or identity-based greeting anywhere users can see it (web, Android, desktop, server, seeds)', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  // Same list as backend/src/greetingguard.js PROHIBITED_GREETING (kept in sync by the second assertion below).
  const PROHIBITED = /peace be upon|assalam|as-?salaam|\bsalam\b|alaikum|alaykum|khuda hafiz|allah hafiz|bismillah|insha'?allah|masha'?allah|alhamdulillah|jazak|god bless|namaste|namaskar|shalom|sat sri akal|adaab|eid mubarak|ramadan kareem|السلام|سلام علیکم|خدا حافظ|اللہ حافظ/i;
  const hits = [];
  const HOME_FILES = /(web\/js\/greeting\.js|Greeting\.java|MainActivity\.java|web\/js\/app\.js|web\/js\/session\.js)$/;
  const walk = (d) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (/node_modules|\/test\b|\/tests?\/|robotest|jvmtest|launchtest|\/build\b|\.git|\/vendor\//.test(p)) continue;
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else if (/\.(js|mjs|cjs|html|java|kt|xml|json|sql|css|txt|md)$/.test(f) && st.size < 2_000_000 && !p.endsWith('greetingguard.js')) {
        readFileSync(p, 'utf8').split('\n').forEach((line, i) => {
          if (!PROHIBITED.test(line)) return;
          // Allowed: recognising a greeting the USER typed (never shown back), and the rule text that forbids them.
          // The files that BUILD the home greeting get no exemption at all (19 Dec 2026: a 'rule' marker was once used to
          // slip a religious greeting into greeting.js / Greeting.java).
          if (HOME_FILES.test(p)) { hits.push(`${p.slice(root.length + 1)}:${i + 1}: ${line.trim().slice(0, 100)}`); return; }
          if (/greeting-guard: (input|rule)\b/.test(line) || (/OfflineBrain\.java$/.test(p) && /l\.matches\(/.test(line))) return;
          hits.push(`${p.slice(root.length + 1)}:${i + 1}: ${line.trim().slice(0, 100)}`);
        });
      }
    }
  };
  for (const d of ['web', 'android/src', 'android/res', 'android/AndroidManifest.xml', 'android-standalone/src', 'android-standalone/res', 'desktop', 'backend/src', 'backend/config', 'supabase', 'api']) {
    try { statSync(join(root, d)).isDirectory() ? walk(join(root, d)) : null; } catch { /* absent */ }
  }
  assert.deepEqual(hits, []);
  const guard = readFileSync(join(root, 'backend/src/greetingguard.js'), 'utf8');
  assert.ok(guard.includes(PROHIBITED.source.replace(/\\\\/g, '\\')), 'web and server prohibited lists are the same');
});

test('PERMANENT: the home greeting can only be one of the five neutral greetings (web and Android)', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  for (let h = 0; h < 24; h++) for (const p of [{ displayName: 'Alex' }, {}]) {
    assert.match(greeting({ ...p, hour: h }).title, /^(Good morning|Good afternoon|Good evening|Hello|Welcome back)(, Alex)?$/);
  }
  const java = readFileSync(join(root, 'android/src/com/approxtech/ai/Greeting.java'), 'utf8');
  const strings = [...java.matchAll(/"([^"\\]*)"/g)].map((m) => m[1]).filter((t) => /^[A-Z][a-z]+( [a-z]+)*$/.test(t));
  for (const t of strings) assert.ok(!BANNED.test(t), `Greeting.java string "${t}" is not neutral`);
  assert.ok(/Good morning/.test(java) && /Good afternoon/.test(java) && /Good evening/.test(java), 'Android uses the time-of-day greetings');
});
