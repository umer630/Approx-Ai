// Skills in the SKILL.md format and progressive loading.
//   SKILL.md = front matter (name, description) + Markdown body (the instructions).
//   Progressive loading: for skills marked "use automatically", only the name and description sit in the model's
//   context (a short index); the full body is loaded only for the skills that match the message. Skills the person
//   switched on for a chat are always loaded in full (unchanged behaviour).
import { all } from './db.js';

export const MAX_BODY = 12000;
const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} _.()&'-]{0,59}$/u;

/** Parse a SKILL.md file → { name, description, instructions }; throws Error with a readable message when invalid. */
export function parseSkillMd(src) {
  const text = String(src || '').replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text);
  if (!m) throw new Error('SKILL.md must start with front matter between --- lines (name and description).');
  const meta = {};
  for (const line of m[1].split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const kv = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line);
    if (!kv) throw new Error(`Front matter line not understood: "${line.slice(0, 60)}"`);
    meta[kv[1].toLowerCase()] = kv[2].trim().replace(/^(['"])(.*)\1$/, '$2');
  }
  const name = (meta.name || '').trim(); const description = (meta.description || '').trim(); const instructions = m[2].trim();
  if (!name) throw new Error('Front matter needs a name.');
  if (!NAME_RE.test(name)) throw new Error('The name must be 1–60 letters, digits, spaces or - _ . ( ) & \'');
  if (!description) throw new Error('Front matter needs a description (it decides when the skill is used).');
  if (description.length > 300) throw new Error('The description must be at most 300 characters.');
  if (instructions.length < 3) throw new Error('The skill needs instructions below the front matter.');
  if (instructions.length > MAX_BODY) throw new Error(`The instructions must be at most ${MAX_BODY.toLocaleString('en')} characters.`);
  return { name, description, instructions };
}

export function toSkillMd(s) {
  const q = (v) => (/[:#'"\n]|^\s|\s$/.test(v) ? JSON.stringify(v) : v);
  return `---\nname: ${q(s.name)}\ndescription: ${q(s.description || s.name)}\n---\n\n${s.instructions.trim()}\n`;
}

const STOP = new Set('the and for with that this from your you are was were have has had not but all any can will use when what which who how why into about over under then than them they their there these those its our out also just only very more most some such each other been being does did doing should would could may might must shall'.split(' '));
const words = (t) => new Set((String(t).toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || []).filter((w) => !STOP.has(w)));

/** Score how well a message matches a skill's name + description (the only parts in context before loading). */
export function relevance(message, skill) {
  const m = words(message); if (!m.size) return 0;
  const nameW = words(skill.name); const descW = words(skill.description);
  let score = 0;
  for (const w of nameW) if (m.has(w)) score += 2;
  for (const w of descW) if (m.has(w)) score += 1;
  // light stemming: "invoices" ↔ "invoice", "summarising" ↔ "summarise"
  for (const w of m) for (const d of [...nameW, ...descW]) if (w !== d && w.length > 4 && d.length > 4 && (w.startsWith(d.slice(0, -1)) || d.startsWith(w.slice(0, -1)))) { score += 0.5; break; }
  return score;
}

/**
 * The skill context for a message: skills switched on for the chat (full), plus the automatic-skill index and the
 * full bodies of at most two automatic skills that match. Returns { text, loaded: [names], indexed: n }.
 */
export async function skillContext(userId, chatId, message, { auto = true } = {}) {
  const on = chatId ? await all('SELECT s.id, s.name, s.instructions FROM chat_skills cs JOIN skills s ON s.id = cs.skill_id WHERE cs.chat_id = ? AND s.user_id = ? ORDER BY cs.created_at', chatId, userId).catch(() => []) : [];
  const autos = !auto ? [] : (await all('SELECT id, name, description, instructions FROM skills WHERE user_id = ? AND auto = 1 ORDER BY updated_at DESC LIMIT 50', userId).catch(() => []))
    .filter((s) => !on.some((o) => o.id === s.id));
  let text = '';
  if (on.length) text += '\n\nSkills the user turned on for this chat — follow them:\n' + on.map((x) => `### ${x.name}\n${x.instructions.slice(0, MAX_BODY)}`).join('\n\n');
  const picked = autos.map((s) => ({ s, score: relevance(message, s) })).filter((x) => x.score >= 2).sort((a, b) => b.score - a.score).slice(0, 2).map((x) => x.s);
  if (autos.length) {
    text += '\n\nThe user\'s skills (loaded automatically when relevant):\n' + autos.map((s) => `- ${s.name}: ${s.description}${picked.includes(s) ? ' [loaded below]' : ''}`).join('\n');
    if (picked.length) text += '\n\nLoaded skills for this message — follow them:\n' + picked.map((x) => `### ${x.name}\n${x.instructions.slice(0, MAX_BODY)}`).join('\n\n');
  }
  return { text, loaded: picked.map((x) => x.name), enabled: on.map((x) => x.name), indexed: autos.length };
}
