// Dynamic model registry (API 1.13): one canonical registry (catalog + admin-added rows) drives /api/models, the router
// and the admin page. Clients only render what the API returns. Separate training / runtime / router states.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { req, makeUser, asAdmin, close } from './helpers.js';
after(() => close());

let user, admin, plainAdmin;
const list = async (token) => (await req('GET', '/api/models', { token })).data.models;

test('separate training / runtime / router states; Lala 3.5 is never labelled "Not trained"', async () => {
  user = await makeUser(); admin = await asAdmin(await makeUser(), 'superadmin'); plainAdmin = await asAdmin(await makeUser(), 'admin');
  const ms = await list(user.token);
  for (const m of ms) {
    for (const k of ['display_name', 'training_status', 'training_label', 'runtime_status', 'runtime_label', 'router_status', 'router_label', 'status_label']) assert.ok(m[k] !== undefined, `${m.id}.${k}`);
    assert.ok(['training', 'trained', 'not_trained', 'training_failed'].includes(m.training_status));
    assert.ok(['active', 'ready', 'offline', 'unavailable', 'not_configured'].includes(m.runtime_status));
    assert.ok(['primary', 'fallback', 'inactive', 'disabled'].includes(m.router_status));
  }
  const lala = ms.find((m) => m.id === 'lala-3.5');
  assert.equal(lala.training_status, 'trained');
  assert.equal(lala.runtime_status, 'offline', 'no paired device here → not available (real health), never "Not trained"');
  assert.equal(lala.status_label, 'Unavailable'); assert.notEqual(lala.status_label, 'Not trained');
  assert.equal(lala.selectable, false, 'not selectable until real inference is verified');
  assert.equal(ms.some((m) => m.id === 'gaga-1.5'), false, 'selector_visibility false → not in a user list');
  assert.doesNotMatch(JSON.stringify(ms), /gemini|google|generativelanguage|runtime_type|inference_env|ollama_status/i, 'no provider/infrastructure details for users');
});

test('a new registry model appears in /api/models without any client change, and disappears when removed', async () => {
  assert.equal((await req('POST', '/api/admin/model-registry', { token: plainAdmin.token, body: { id: 'nova-2.0', display_name: 'Nova 2.0' } })).status, 403, 'superadmin only');
  assert.equal((await req('POST', '/api/admin/model-registry', { token: user.token, body: { id: 'nova-2.0', display_name: 'Nova 2.0' } })).status, 401, 'client sessions cannot use admin APIs');
  const add = await req('POST', '/api/admin/model-registry', { token: admin.token, body: { id: 'nova-2.0', display_name: 'Nova 2.0', description: 'Test model for the registry', training_status: 'training' } });
  assert.equal(add.status, 201, JSON.stringify(add.data));
  assert.equal(add.data.model.source, 'admin');
  assert.match(add.data.model.inference_env, /APPROX_MODEL_NOVA_2_0_URL/);
  let nova = (await list(user.token)).find((m) => m.id === 'nova-2.0');
  assert.ok(nova, 'new model is listed for users');
  assert.equal(nova.name, 'Nova 2.0'); assert.equal(nova.description, 'Test model for the registry');
  assert.equal(nova.training_label, 'Training'); assert.equal(nova.runtime_status, 'not_configured'); assert.equal(nova.status_label, 'Training');
  assert.equal(nova.selectable, false, 'no inference endpoint → not selectable (honest)');
  // Edit: hide from the selector, then show again with another training state.
  await req('PATCH', '/api/admin/model-registry/nova-2.0', { token: admin.token, body: { selector_visibility: false } });
  assert.equal((await list(user.token)).some((m) => m.id === 'nova-2.0'), false, 'hidden from users');
  await req('PATCH', '/api/admin/model-registry/nova-2.0', { token: admin.token, body: { selector_visibility: true, training_status: 'trained' } });
  nova = (await list(user.token)).find((m) => m.id === 'nova-2.0');
  assert.equal(nova.training_label, 'Trained'); assert.equal(nova.status_label, 'Not configured');
  const reg = (await req('GET', '/api/admin/model-registry', { token: admin.token })).data;
  assert.ok(reg.models.some((m) => m.id === 'nova-2.0') && reg.fallback_chain[0] === 'lala-3.5' && reg.fallback_chain[1] === 'gaga-1.5', JSON.stringify(reg.fallback_chain));
  // Built-in models cannot be deleted (only disabled / hidden).
  assert.equal((await req('DELETE', '/api/admin/model-registry/nick-4.8', { token: admin.token })).status, 409);
  assert.equal((await req('DELETE', '/api/admin/model-registry/nova-2.0', { token: admin.token })).status, 200);
  assert.equal((await list(user.token)).some((m) => m.id === 'nova-2.0'), false, 'removed model disappears');
});

test('registry overrides on a built-in model take effect immediately (no redeploy)', async () => {
  await req('PATCH', '/api/admin/model-registry/sona-9.0', { token: admin.token, body: { selector_visibility: false } });
  assert.equal((await list(user.token)).some((m) => m.id === 'sona-9.0'), false);
  await req('PATCH', '/api/admin/model-registry/sona-9.0', { token: admin.token, body: { selector_visibility: true } });
  assert.equal((await list(user.token)).some((m) => m.id === 'sona-9.0'), true);
});
