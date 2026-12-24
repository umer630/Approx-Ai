// Interface preferences (Settings screens of the reference design): one validated JSON column `settings.prefs`.
// Unknown keys or invalid values are rejected; missing keys fall back to these defaults.
import { HttpError } from './http.js';

const B = (d) => ({ type: 'bool', d });
const L = (max) => ({ type: 'ids', d: [], max });
const I = (d) => ({ type: 'id', d });
const E = (d, ...values) => ({ type: 'enum', d, values: [d, ...values.filter((v) => v !== d)] });
export const PREFS = {
  // App
  haptic: B(true), full_screen_chats: B(false), default_tab: E('chat', 'projects', 'code', 'artifacts'), font_style: E('default', 'system'),
  // Notifications (screen 15)
  notify_replies: B(true), notify_scheduled: B(true), notify_research: B(true), notify_code_updates: B(true), notify_code_permissions: B(true), notify_product: B(false),
  // Privacy / Sharing (screens 18, 19)
  voice_data: B(false), per_chat_sharing: E('ask', 'always', 'never'), share_new_session: B(false),
  // Capabilities (screen 20) — real switches for the tools Approx runs
  cap_research: B(true), cap_image: B(true), cap_video: B(true), cap_connector_tools: B(true),
  // Connectors (screen 22)
  connector_discovery: B(true),
  // Memory ("Your Approx": search and reference past chats; keep sensitive topics out of saved memory when off)
  memory_search_chats: B(true), summarize_old_turns: B(true), memory_sensitive: B(true),
  // Apps with memory: the parts of Approx (engine.js MEMORY_APPS) that may NOT use saved memory. Empty = all may.
  memory_apps_off: L(10),
  // Projects intro (shown once, then remembered on the server for every device)
  projects_intro_seen: B(false),
  // Chats pinned to the top of Recents (ids are checked against the person's own chats when read)
  pinned_chats: L(20),
  // Pins for projects, project threads and scheduled items (kept here, so pinning needs no database change).
  pinned_projects: L(30), pinned_threads: L(50), pinned_scheduled: L(30),
  // Sidebar layout: 'new' (Chat/Code switch, pinned, sections, short Recents, Library, Explore) or 'classic'. The
  // welcome tour is shown once per account; how far Recents reaches in the new sidebar.
  ui_layout: E('new', 'classic'), layout_tour_seen: B(false), winter_effects: B(true), recents_span: E('day', 'week'),
  // Code screen ⋮ menu: how the session list is grouped (reference Code screen: Date / Status / Folder / None).
  code_group_by: E('none', 'date', 'status', 'folder'),
  // Approx Bot launch popup: the id of the last announcement the person dismissed ('none' until then). A future major
  // release uses a new id (APPROX_BOT_ANNOUNCEMENT_ID), so it is shown once more and never again after that.
  approx_bot_seen: I('none'),
  // The Approx Bot promotion card on the chat home screen; true once the person hides it.
  approx_bot_promo_hidden: B(false),
  // Assistant character (Character Engine, characters.js): a built-in id or one of the person's own characters. Kept on
  // the server so every device shows the same character; an id that no longer resolves falls back to the main character.
  character_id: I('approx-proxi'),
  // Approx Code appearance (screen 21)
  code_text_size: E('medium', 'small', 'large'), transcript_font: E('default', 'system', 'serif'), code_font: E('system', 'mono'), code_wrap: B(false), diff_signs: B(false),
  // Voice and dictation (screens 26–30)
  voice_style: E('buttery', 'airy', 'mellow', 'glassy', 'rounded'), voice_language: E('en', 'ur', 'auto'), voice_speed: E('normal', 'slow', 'fast'),
  dictation_language: E('auto', 'en-US', 'ur-PK', 'en-GB'),
};
export function readPrefs(raw) {
  let j = {}; try { j = raw ? JSON.parse(raw) : {}; } catch { j = {}; }
  return Object.fromEntries(Object.entries(PREFS).map(([k, s]) => [k, j[k] !== undefined ? j[k] : s.d]));
}
export function mergePrefs(raw, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new HttpError(400, 'invalid_request', 'prefs must be an object');
  const cur = readPrefs(raw);
  for (const [k, v] of Object.entries(patch)) {
    const s = PREFS[k];
    if (!s) throw new HttpError(400, 'invalid_request', `Unknown preference: ${k}`);
    if (s.type === 'bool' && typeof v !== 'boolean') throw new HttpError(400, 'invalid_request', `${k} must be true or false`);
    if (s.type === 'ids' && !(Array.isArray(v) && v.length <= s.max && v.every((x) => typeof x === 'string' && /^[\w-]{1,64}$/.test(x)))) throw new HttpError(400, 'invalid_request', `${k} must be a list of at most ${s.max} ids`);
    if (s.type === 'id' && !(typeof v === 'string' && /^[\w-]{1,64}$/.test(v))) throw new HttpError(400, 'invalid_request', `${k} must be an id`);
    if (s.type === 'enum' && !s.values.includes(v)) throw new HttpError(400, 'invalid_request', `${k} must be one of: ${s.values.join(', ')}`);
    cur[k] = s.type === 'ids' ? [...new Set(v)] : v;
  }
  return JSON.stringify(cur);
}
