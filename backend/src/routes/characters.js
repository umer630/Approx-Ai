// Character Engine API. Every query is scoped to the signed-in person; built-in characters are read-only.
//   GET    /api/characters              built-ins + the person's own, and which one is selected
//   POST   /api/characters              create a custom character (validated by the shared SDK)
//   GET    /api/characters/selected     the selected character, resolved (falls back to the main character)
//   PUT    /api/characters/selected     { id } select a character for every device
//   GET    /api/characters/:id
//   PATCH  /api/characters/:id
//   DELETE /api/characters/:id
//   GET    /api/character-sdk           public: SDK version, states and their motion definitions (for compatible clients)
import { readJson, sendJson, notFound } from '../http.js';
import { requireUser, rateLimit } from '../security.js';
import { listCharacters, selectedCharacter, selectCharacter, findCharacter, createCharacter, updateCharacter, deleteCharacter, MAX_CUSTOM } from '../characters.js';
import { SDK_VERSION, STATES, STATE_META, VOICES, PERSONALITIES, RESPONSE_STYLES, BODIES, PALETTES, MOTION, MAIN_CHARACTER_ID } from '../charactersdk.js';

export function registerCharacterRoutes(r) {
  r.get('/api/character-sdk', async (req, res) => sendJson(res, 200, {
    sdk_version: SDK_VERSION, states: STATES, state_meta: STATE_META, voices: Object.fromEntries(Object.entries(VOICES).map(([k, v]) => [k, v.label])),
    personalities: Object.keys(PERSONALITIES), response_styles: Object.keys(RESPONSE_STYLES), bodies: BODIES, palettes: PALETTES, motion: MOTION,
    main_character_id: MAIN_CHARACTER_ID, max_custom: MAX_CUSTOM,
  }));
  r.get('/api/characters', async (req, res, ctx) => {
    const u = requireUser(ctx);
    const sel = await selectedCharacter(u.id);
    sendJson(res, 200, { characters: await listCharacters(u.id), selected_id: sel.character.id, fallback: sel.fallback, sdk_version: SDK_VERSION });
  });
  r.post('/api/characters', async (req, res, ctx) => {
    const u = requireUser(ctx);
    await rateLimit(`characters:${u.id}`, 60, 3_600_000);
    sendJson(res, 201, { character: await createCharacter(u.id, await readJson(req, 16 * 1024)) });
  });
  r.get('/api/characters/selected', async (req, res, ctx) => {
    const u = requireUser(ctx);
    sendJson(res, 200, { ...(await selectedCharacter(u.id)), sdk_version: SDK_VERSION });
  });
  r.put('/api/characters/selected', async (req, res, ctx) => {
    const u = requireUser(ctx);
    await rateLimit(`characters:${u.id}`, 60, 3_600_000);
    const b = await readJson(req, 4096);
    sendJson(res, 200, { character: await selectCharacter(u.id, b.id), fallback: false });
  });
  r.get('/api/characters/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const c = await findCharacter(u.id, p.id);
    if (!c) throw notFound('Character not found');
    sendJson(res, 200, { character: c });
  });
  r.patch('/api/characters/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    await rateLimit(`characters:${u.id}`, 60, 3_600_000);
    sendJson(res, 200, { character: await updateCharacter(u.id, p.id, await readJson(req, 16 * 1024)) });
  });
  r.delete('/api/characters/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    await deleteCharacter(u.id, p.id);
    sendJson(res, 200, { ok: true });
  });
}
