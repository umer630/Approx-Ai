// The home greeting (owner requirement, 26 Dec 2026): Good Morning / Good Afternoon / Good Evening, <first name>, by
// the person's local time, and "Your Daily Briefing, <first name>". No religious, cultural or identity-based greeting
// anywhere users can see it — the PERMANENT scan below has no exemption for any such phrase.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { greeting, firstName, partOfDay, briefingTitle, briefingItems, dateLine } from '../js/greeting.js';

test('time-aware greeting with the profile first name', () => {
  assert.deepEqual(greeting({ displayName: 'Umer Khan', hour: 9 }), { title: 'Good Morning, Umer', subtitle: 'Your day is ready. What would you like to work on?', part: 'morning', name: 'Umer' });
  assert.equal(greeting({ displayName: 'Sara Ali', hour: 14 }).title, 'Good Afternoon, Sara');
  assert.equal(greeting({ displayName: 'Sara Ali', hour: 14 }).subtitle, 'Let’s make some progress today.');
  assert.equal(greeting({ displayName: 'Leo Martin', hour: 20 }).title, 'Good Evening, Leo');
  assert.equal(greeting({ displayName: 'Leo Martin', hour: 20 }).subtitle, 'Ready to continue where you left off?');
});

test('boundaries: 05:00 morning, 12:00 afternoon, 17:00 and the night are evening', () => {
  const want = { 0: 'evening', 4: 'evening', 5: 'morning', 11: 'morning', 12: 'afternoon', 16: 'afternoon', 17: 'evening', 23: 'evening' };
  for (const [h, p] of Object.entries(want)) assert.equal(partOfDay(Number(h)), p, `hour ${h}`);
  for (let h = 0; h < 24; h++) assert.match(greeting({ displayName: 'Alex', hour: h }).title, /^Good (Morning|Afternoon|Evening), Alex$/);
});

test('the default hour is the device local hour (the browser applies the person\'s time zone)', () => {
  const now = new Date().getHours();
  assert.equal(greeting({ displayName: 'Alex' }).part, partOfDay(now));
});

test('name comes from the signed-in profile; nothing is hardcoded; no name → no ", name"', () => {
  assert.equal(firstName({ displayName: '  Zainab   Noor ' }), 'Zainab');
  assert.equal(firstName({ displayName: '', email: 'maria.lopez@example.com' }), 'Maria');
  assert.equal(firstName({ displayName: '', email: 'ab123456@example.com' }), '', 'a random handle is not a name');
  assert.equal(greeting({ hour: 9 }).title, 'Good Morning');
  assert.equal(greeting({ email: 'ab123456@example.com', hour: 20 }).title, 'Good Evening');
  assert.equal(briefingTitle('Umer'), 'Your Daily Briefing, Umer');
  assert.equal(briefingTitle(''), 'Your Daily Briefing');
  const src = readFileSync(new URL('../js/greeting.js', import.meta.url), 'utf8');
  assert.ok(!/\b(umer|umar)\b/i.test(src.replace(/\/\/.*|\/\*[\s\S]*?\*\//g, '')), 'no person\'s name in the greeting code');
});

test('Daily Briefing shows only real items: tasks due today and conversations waiting for input', () => {
  const now = new Date(2026, 11, 26, 9, 0);
  const at = (h) => new Date(2026, 11, 26, h, 0).getTime();
  assert.deepEqual(briefingItems({ now }), [], 'nothing → no card');
  const tomorrow = new Date(2026, 11, 27, 9, 0).getTime();
  assert.deepEqual(briefingItems({ now, scheduled: [{ name: 'X', enabled: true, next_run_at: tomorrow }, { name: 'Y', enabled: false, next_run_at: at(10) }] }), [], 'tomorrow / paused do not count');
  const one = briefingItems({ now, scheduled: [{ name: 'Morning digest', enabled: true, next_run_at: at(18) }] });
  assert.equal(one.length, 1); assert.equal(one[0].text, '“Morning digest” runs today'); assert.equal(one[0].href, '#/scheduled');
  const two = briefingItems({ now, scheduled: [{ name: 'A', enabled: true, next_run_at: at(10) }, { name: 'B', enabled: true, next_run_at: at(22) }], needsInput: 1 });
  assert.deepEqual(two.map((i) => i.text), ['2 scheduled tasks run today', '1 conversation waiting for your input']);
  assert.equal(briefingItems({ now, needsInput: 9, needsInputMore: true })[0].text, '9+ conversations waiting for your input');
  assert.ok(dateLine(now, 'en-GB').includes('December'));
});

test('PERMANENT: no religious, cultural or identity-based greeting anywhere users can see it (web, Android, desktop, server, seeds)', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  // Same list as backend/src/greetingguard.js PROHIBITED_GREETING (kept in sync by the last assertion below).
  const PROHIBITED = /peace be upon|assalam|as-?salaam|\bsalam\b|alaikum|alaykum|khuda hafiz|allah hafiz|bismillah|insha'?allah|masha'?allah|alhamdulillah|jazak|god bless|namaste|namaskar|shalom|sat sri akal|adaab|eid mubarak|ramadan kareem|السلام|سلام علیکم|خدا حافظ|اللہ حافظ/i;
  const hits = [];
  // The files that BUILD the home greeting get no exemption at all — not even a marked line.
  const HOME_FILES = /(web\/js\/greeting\.js|Greeting\.java|MainActivity\.java|web\/js\/app\.js|web\/js\/session\.js|web\/styles\.css|web\/index\.html)$/;
  const walk = (d) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (/node_modules|\/test\b|\/tests?\/|robotest|jvmtest|launchtest|\/build\b|\.git|\/vendor\//.test(p)) continue;
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else if (/\.(js|mjs|cjs|html|java|kt|xml|json|sql|css|txt|md)$/.test(f) && st.size < 2_000_000 && !p.endsWith('greetingguard.js')) {
        readFileSync(p, 'utf8').split('\n').forEach((line, i) => {
          if (!PROHIBITED.test(line)) return;
          if (HOME_FILES.test(p)) { hits.push(`${p.slice(root.length + 1)}:${i + 1}: ${line.trim().slice(0, 100)}`); return; }
          // Allowed elsewhere: recognising a greeting the USER typed (never shown back), and the rule text that forbids them.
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

test('PERMANENT (owner, 26 Dec 2026): web and Android build the same time-aware greeting, with no fixed phrase', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const java = readFileSync(join(root, 'android/src/com/approxtech/ai/Greeting.java'), 'utf8');
  for (const w of ['Good Morning', 'Good Afternoon', 'Good Evening', 'Your Daily Briefing', 'Your day is ready. What would you like to work on?', 'Ready to continue where you left off?'])
    assert.ok(java.includes(w), `Android has "${w}"`);
  assert.ok(java.includes('Let\\u2019s make some progress today.'), 'Android afternoon line');
  assert.match(java, /h >= 5 && h < 12 \? "morning" : h >= 12 && h < 17 \? "afternoon" : "evening"/, 'Android uses the same hours');
  assert.ok(!/HOME_GREETING|static final String HOME\b/.test(readFileSync(join(root, 'web/js/greeting.js'), 'utf8') + java), 'no fixed home phrase constant');
});
