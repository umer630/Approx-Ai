// Character Engine (server side): the person's own custom characters, which character they selected, and the persona
// instruction that character adds to model requests. Definitions and validation come from the shared Approx Character
// SDK (charactersdk.js, a generated copy of shared/character-sdk/character-sdk.js) so the web app, the server and
// Approx Bot agree on states, voices, bodies and limits.
//
// Selection lives in settings.prefs.character_id on the server, so every device and every restart shows the same
// character. An id that no longer resolves (deleted character, someone else's id) falls back to the main character and
// says so (`fallback: true`) instead of failing or showing a wrong avatar.
import { one, all, run, now } from './db.js';
import { bad, notFound, newId } from './http.js';
import { readPrefs, mergePrefs } from './prefs.js';
import { BUILTIN_CHARACTERS, MAIN_CHARACTER_ID, builtinCharacter, validateCharacter, personaPrompt, SDK_VERSION } from './charactersdk.js';

export const MAX_CUSTOM = 20;

const parseList = (s) => { try { const v = JSON.parse(s || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
export function characterView(row) {
  if (!row) return null;
  if (row.builtin) return { ...row, specialties: [...row.specialties], owned: false };
  return { id: row.id, builtin: false, main: false, name: row.name, role: row.role, description: row.description,
    specialties: parseList(row.specialties), personality: row.personality, response_style: row.response_style, voice: row.voice,
    body: row.body, palette: row.palette, avatar_file_id: row.avatar_file_id || null, motion: row.motion, owned: true,
    created_at: row.created_at, updated_at: row.updated_at };
}

/** A character the person may use: a built-in, or one of their own (not deleted). Null otherwise. */
export async function findCharacter(userId, id) {
  if (typeof id !== 'string' || !/^[\w-]{1,64}$/.test(id)) return null;
  const b = builtinCharacter(id);
  if (b) return characterView(b);
  return characterView(await one('SELECT * FROM characters WHERE id = ? AND user_id = ? AND deleted_at IS NULL', id, userId));
}

export async function listCharacters(userId) {
  const own = await all('SELECT * FROM characters WHERE user_id = ? AND deleted_at IS NULL ORDER BY created_at ASC LIMIT ?', userId, MAX_CUSTOM);
  return [...BUILTIN_CHARACTERS.map(characterView), ...own.map(characterView)];
}

async function prefsRow(userId) { return (await one('SELECT prefs FROM settings WHERE user_id = ?', userId))?.prefs || '{}'; }

/** The selected character, resolved. Always returns a usable character. */
export async function selectedCharacter(userId) {
  const wanted = readPrefs(await prefsRow(userId)).character_id || MAIN_CHARACTER_ID;
  const c = await findCharacter(userId, wanted);
  if (c) return { character: c, fallback: false };
  return { character: characterView(builtinCharacter(MAIN_CHARACTER_ID)), fallback: true, missing_id: wanted };
}

export async function selectCharacter(userId, id) {
  const c = await findCharacter(userId, id);
  if (!c) throw notFound('Character not found');
  const merged = mergePrefs(await prefsRow(userId), { character_id: c.id });
  await run('UPDATE settings SET prefs = ? WHERE user_id = ?', merged, userId);
  return c;
}

/** An avatar must be the person's own image file that passed the upload checks. */
async function checkAvatar(userId, fileId) {
  if (!fileId) return;
  const f = await one('SELECT kind, scan_status FROM files WHERE id = ? AND user_id = ?', fileId, userId);
  if (!f) throw bad('Avatar file not found', 'avatar_not_found');
  if (f.kind !== 'image') throw bad('The avatar must be an image', 'avatar_not_image');
  if (f.scan_status !== 'clean') throw bad('The avatar image has not passed the upload checks', 'avatar_not_clean');
}

export async function createCharacter(userId, input) {
  const { ok, errors, value } = validateCharacter(input);
  if (!ok) throw bad(errors.join('; '), 'invalid_character');
  const n = (await one('SELECT COUNT(*) n FROM characters WHERE user_id = ? AND deleted_at IS NULL', userId))?.n || 0;
  if (n >= MAX_CUSTOM) throw bad(`You can keep up to ${MAX_CUSTOM} custom characters.`, 'character_limit');
  await checkAvatar(userId, value.avatar_file_id);
  const id = newId('chr_'); const t = now();
  await run(`INSERT INTO characters (id,user_id,name,role,description,specialties,personality,response_style,voice,body,palette,avatar_file_id,motion,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, id, userId, value.name, value.role, value.description, JSON.stringify(value.specialties),
  value.personality, value.response_style, value.voice, value.body, value.palette, value.avatar_file_id, value.motion, t, t);
  return characterView(await one('SELECT * FROM characters WHERE id = ?', id));
}

export async function updateCharacter(userId, id, patch) {
  if (builtinCharacter(id)) throw bad('Built-in characters cannot be changed. Create your own instead.', 'character_builtin');
  const row = await one('SELECT * FROM characters WHERE id = ? AND user_id = ? AND deleted_at IS NULL', id, userId);
  if (!row) throw notFound('Character not found');
  const { ok, errors, value } = validateCharacter(patch, { partial: true });
  if (!ok) throw bad(errors.join('; '), 'invalid_character');
  if (!Object.keys(value).length) throw bad('Nothing to change');
  if ('avatar_file_id' in value) await checkAvatar(userId, value.avatar_file_id);
  const cols = Object.keys(value);
  await run(`UPDATE characters SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ? AND user_id = ?`,
    ...cols.map((c) => (c === 'specialties' ? JSON.stringify(value[c]) : value[c])), now(), id, userId);
  return characterView(await one('SELECT * FROM characters WHERE id = ?', id));
}

/** Soft delete; if it was selected, the selection returns to the main character. */
export async function deleteCharacter(userId, id) {
  if (builtinCharacter(id)) throw bad('Built-in characters cannot be deleted.', 'character_builtin');
  const r = await run('UPDATE characters SET deleted_at = ? WHERE id = ? AND user_id = ? AND deleted_at IS NULL', now(), id, userId);
  if (!r.changes && !r.rowsAffected) throw notFound('Character not found');
  const prefs = readPrefs(await prefsRow(userId));
  if (prefs.character_id === id) await run('UPDATE settings SET prefs = ? WHERE user_id = ?', mergePrefs(await prefsRow(userId), { character_id: MAIN_CHARACTER_ID }), userId);
}

/** Persona instruction for model requests: empty for the main character. Never throws (a chat must not fail on it). */
export async function personaFor(userId) {
  try { return personaPrompt((await selectedCharacter(userId)).character); } catch { return ''; }
}

export { SDK_VERSION };
