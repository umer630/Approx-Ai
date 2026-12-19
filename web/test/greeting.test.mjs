// The home greeting (owner-approved 18 Dec 2026): "Peace be upon you, <first name>" on web and Android. Everything else // greeting-guard: rule
// users see, and every model reply, stays free of religious or identity-based greetings (the PERMANENT test below).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { greeting, firstName, HOME_GREETING } from '../js/greeting.js';

test('home greeting: "Peace be upon you, <first name>", the same at every hour', () => { // greeting-guard: rule
  assert.equal(HOME_GREETING, 'Peace be upon you'); // greeting-guard: rule
  assert.equal(greeting({ displayName: 'Umer Khan' }).title, 'Peace be upon you, Umer'); // greeting-guard: rule
  assert.equal(greeting({ displayName: 'Sara Ali' }).title, 'Peace be upon you, Sara'); // greeting-guard: rule
  assert.equal(greeting({ displayName: 'Umer', hour: 3 }).title, greeting({ displayName: 'Umer', hour: 15 }).title, 'no time-based greeting');
  assert.ok(!/good (morning|afternoon|evening)/i.test(greeting({ displayName: 'Umer' }).title));
});

test('name comes from the signed-in profile; nothing is hardcoded; no name → no ", name"', () => {
  assert.equal(firstName({ displayName: '  Zainab   Noor ' }), 'Zainab');
  assert.equal(firstName({ displayName: '', email: 'maria.lopez@example.com' }), 'Maria');
  assert.equal(firstName({ displayName: '', email: 'uq866108@gmail.com' }), '', 'a random handle is not a name');
  assert.equal(greeting({}).title, HOME_GREETING);
  assert.equal(greeting({ email: 'uq866108@gmail.com' }).title, HOME_GREETING);
  const src = readFileSync(new URL('../js/greeting.js', import.meta.url), 'utf8');
  assert.ok(!/umer|umar/i.test(src.replace(/\/\/.*|\/\*[\s\S]*?\*\//g, '')), 'no person\'s name in the greeting code');
});

test('PERMANENT: no religious, cultural or identity-based greeting anywhere users can see it (web, Android, desktop, server, seeds)', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  // Same list as backend/src/greetingguard.js PROHIBITED_GREETING (kept in sync by the second assertion below).
  const PROHIBITED = /peace be upon|assalam|as-?salaam|\bsalam\b|alaikum|alaykum|khuda hafiz|allah hafiz|bismillah|insha'?allah|masha'?allah|alhamdulillah|jazak|god bless|namaste|namaskar|shalom|sat sri akal|adaab|eid mubarak|ramadan kareem|السلام|سلام علیکم|خدا حافظ|اللہ حافظ/i;
  const hits = [];
  const APPROVED_HOME = /^(export const HOME_GREETING = 'Peace be upon you';|public static final String HOME = "Peace be upon you";) \/\/ greeting-guard: rule \(owner-approved home greeting[^)]*\)$/; // greeting-guard: rule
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
          // The ONE exception: the owner-approved home greeting constant itself (owner, 19 Dec 2026), exactly this text.
          if (APPROVED_HOME.test(line.trim())) return;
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

test('PERMANENT (owner, 19 Dec 2026): home greeting is exactly "Peace be upon you, <profile name>" on web and Android', () => { // greeting-guard: rule
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  for (let h = 0; h < 24; h++) {
    assert.equal(greeting({ displayName: 'Alex Stone', hour: h }).title, `${HOME_GREETING}, Alex`, `hour ${h}`);
    assert.equal(greeting({ hour: h }).title, HOME_GREETING, `no name, hour ${h}`);
  }
  const web = readFileSync(join(root, 'web/js/greeting.js'), 'utf8').replace(/\/\/.*|\/\*[\s\S]*?\*\//g, '');
  const java = readFileSync(join(root, 'android/src/com/approxtech/ai/Greeting.java'), 'utf8');
  assert.match(java, /public static final String HOME = "Peace be upon you";/); // greeting-guard: rule
  assert.match(java, /n\.isEmpty\(\) \? HOME : HOME \+ ", " \+ n/, 'Android: HOME alone, or HOME + ", " + first name');
  for (const [name, src] of [['web', web], ['Android', java.replace(/\/\/.*|\/\*[\s\S]*?\*\//g, '')]]) {
    assert.ok(!/Good (morning|afternoon|evening)|"Hello"|'Hello'/.test(src), `${name} greeting code has no time-of-day or Hello greeting`);
  }
});
