// Plan A: the server proves the room server accepts its credentials (not just that variables exist).
import test from 'node:test'; import assert from 'node:assert/strict';
import crypto from 'node:crypto';
const { livekitProbe, resetLivekitProbe } = await import('../src/routes/voicerooms.js');
const set = (o) => { for (const [k, v] of Object.entries(o)) if (v == null) delete process.env[k]; else process.env[k] = v; resetLivekitProbe(); };

test('LiveKit probe: not configured, connected (signed admin token), rejected, unreachable', async () => {
  set({ LIVEKIT_URL: null, LIVEKIT_API_KEY: null, LIVEKIT_API_SECRET: null });
  assert.equal((await livekitProbe()).state, 'not_configured');
  set({ LIVEKIT_URL: 'wss://rooms.example.test/', LIVEKIT_API_KEY: 'APIkey1', LIVEKIT_API_SECRET: 'sekret-value-123' });
  let seen;
  const ok = await livekitProbe({ fresh: true, fetchImpl: async (url, o) => { seen = { url, o }; return { ok: true, status: 200 }; } });
  assert.equal(ok.state, 'connected');
  assert.equal(seen.url, 'https://rooms.example.test/twirp/livekit.RoomService/ListRooms');
  const [h, b, sig] = seen.o.headers.authorization.replace('Bearer ', '').split('.');
  assert.equal(crypto.createHmac('sha256', 'sekret-value-123').update(`${h}.${b}`).digest('base64url'), sig, 'token signed with the secret');
  const claims = JSON.parse(Buffer.from(b, 'base64url').toString());
  assert.equal(claims.iss, 'APIkey1'); assert.deepEqual(claims.video, { roomList: true }); assert.ok(claims.exp - claims.nbf <= 80);
  assert.ok(!JSON.stringify(ok).includes('sekret'), 'never reports the secret');
  assert.equal((await livekitProbe({ fresh: true, fetchImpl: async () => ({ ok: false, status: 401 }) })).state, 'rejected');
  assert.equal((await livekitProbe({ fresh: true, fetchImpl: async () => { throw new TypeError('fetch failed'); } })).state, 'unreachable');
  set({ LIVEKIT_URL: null, LIVEKIT_API_KEY: null, LIVEKIT_API_SECRET: null });
});
