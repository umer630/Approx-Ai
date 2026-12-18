// Settings → Character (#/settings/character): pick the assistant character, create and edit custom characters, hear
// their voice and see every animation state. All data comes from /api/characters; the selection is saved on the server
// and shown at once everywhere (character.js store), on every device the person signs in on.
import { api, upload } from './api.js';
import { h, icon, toast, sheet, confirmDialog } from './ui.js';
import { setMain, setHeaderTitle, setHeaderBack } from './app.js';
import * as SDK from './character-sdk.js';
import { characterAvatar, currentCharacter, selectCharacter, characterChanged, characterVoice } from './character.js';

const PERSONALITY_LABEL = { friendly: 'Friendly', professional: 'Professional', concise: 'Concise', playful: 'Playful', patient_teacher: 'Patient teacher' };
const STYLE_LABEL = { balanced: 'Balanced', brief: 'Brief', detailed: 'Detailed', step_by_step: 'Step by step' };
const BODY_LABEL = { proxi: 'Proxi (visor)', orbit: 'Orbit (ring)', leaf: 'Leaf' };
const PALETTE_LABEL = { approx_green: 'Approx green', white_green: 'White and green', midnight: 'Midnight', sand: 'Sand' };
const MOTION_LABEL = { auto: 'Follow my device', full: 'Animated', reduced: 'Still (no movement)' };

export async function characterSettings() {
  setHeaderTitle('Character'); setHeaderBack('#/settings');
  const list = h('div', { class: 'st-group' }, h('div', { class: 'st-row' }, h('div', { class: 'skeleton line' })));
  const hero = h('div', { class: 'ch-hero' });
  const paintHero = () => {
    const c = currentCharacter();
    hero.replaceChildren(characterAvatar({ size: 88, label: true, className: 'ch-hero-art' }),
      h('div', { class: 'ch-hero-text' }, h('b', {}, c.name), h('span', { class: 'muted small' }, c.role || ''), c.description ? h('p', { class: 'small' }, c.description) : null));
  };
  paintHero();
  const gallery = h('div', { class: 'ch-gallery', role: 'list', 'aria-label': 'Animation states' },
    SDK.STATES.map((s) => h('div', { class: 'ch-gallery-item', role: 'listitem' }, characterAvatar({ size: 44, state: s }), h('span', { class: 'small' }, SDK.STATE_META[s].label))));
  setMain(h('div', { class: 'page st-page st-character' },
    hero,
    h('p', { class: 'st-help' }, 'Your character always shows what Approx is really doing: listening, thinking, searching, writing, running a tool, waiting for your approval and more. It never changes on its own.'),
    h('div', { class: 'st-label' }, 'Characters'), list,
    h('button', { class: 'btn primary block', onclick: () => editor(null, load) }, icon('plus'), 'Create a character'),
    h('details', { class: 'ch-states' }, h('summary', {}, 'See every state'), gallery)));

  async function load() {
    try {
      const r = await api('/api/characters');
      list.replaceChildren(...r.characters.map((c) => rowFor(c, r.selected_id)));
      paintHero();
    } catch (e) { list.replaceChildren(h('div', { class: 'alert error' }, e.message)); }
  }
  function rowFor(c, selectedId) {
    const sel = c.id === selectedId;
    return h('div', { class: `st-row ch-row ${sel ? 'selected' : ''}` },
      h('button', { class: 'ch-pick', type: 'button', 'aria-pressed': String(sel), onclick: async () => {
        try { await selectCharacter(c.id); toast(`${c.name} is your assistant now`); load(); } catch (e) { toast(e.message); }
      } }, characterAvatar({ size: 40, character: c, state: 'idle' }),
        h('span', { class: 'st-text' }, h('span', { class: 'st-title' }, c.name, c.builtin ? h('span', { class: 'plan-pill' }, c.main ? 'Main' : 'Built in') : null),
          h('span', { class: 'st-sub' }, [c.role, SDK.VOICES[c.voice]?.label].filter(Boolean).join(' · '))),
        sel ? icon('check') : null),
      c.builtin ? null : h('button', { class: 'icon-btn', 'aria-label': `Edit ${c.name}`, onclick: () => editor(c, load) }, icon('edit')),
      c.builtin ? null : h('button', { class: 'icon-btn', 'aria-label': `Delete ${c.name}`, onclick: async () => {
        if (!await confirmDialog(`Delete ${c.name}?`, 'This character is removed from all your devices. If it is selected, Approx goes back to Proxi.', 'Delete', true)) return;
        try { await api(`/api/characters/${c.id}`, { method: 'DELETE' }); toast('Deleted'); load(); } catch (e) { toast(e.message); }
      } }, icon('trash')));
  }
  load();
}

const select = (name, value, labels, aria) => h('select', { class: 'st-input', name, 'aria-label': aria },
  Object.entries(labels).map(([v, l]) => h('option', { value: v, selected: v === value || undefined }, l)));

/** Create (c = null) or edit a custom character. */
function editor(c, done) {
  const v = c || { name: '', role: '', description: '', specialties: [], personality: 'friendly', response_style: 'balanced', voice: 'Kore', body: 'proxi', palette: 'approx_green', motion: 'auto', avatar_file_id: null };
  sheet(c ? `Edit ${c.name}` : 'Create a character', (s, close) => {
    const f = {
      name: h('input', { class: 'input', value: v.name, maxlength: '40', 'aria-label': 'Name', required: true }),
      role: h('input', { class: 'input', value: v.role || '', maxlength: '40', placeholder: 'For example: Study buddy', 'aria-label': 'Role' }),
      description: h('textarea', { class: 'input', maxlength: '300', rows: '2', 'aria-label': 'Description' }, v.description || ''),
      specialties: h('input', { class: 'input', value: (v.specialties || []).join(', '), placeholder: 'math, physics, exam prep', 'aria-label': 'Specialties' }),
      personality: select('personality', v.personality, PERSONALITY_LABEL, 'Personality'),
      response_style: select('response_style', v.response_style, STYLE_LABEL, 'Response style'),
      voice: select('voice', v.voice, Object.fromEntries(Object.entries(SDK.VOICES).map(([k, x]) => [k, x.label])), 'Voice'),
      body: select('body', v.body, BODY_LABEL, 'Look'),
      palette: select('palette', v.palette, PALETTE_LABEL, 'Colours'),
      motion: select('motion', v.motion, MOTION_LABEL, 'Movement'),
    };
    let avatarId = v.avatar_file_id || null;
    const preview = h('div', { class: 'ch-editor-preview' });
    const draft = () => ({ name: f.name.value.trim() || 'Preview', body: f.body.value, palette: f.palette.value, motion: f.motion.value, voice: f.voice.value, avatar_file_id: avatarId });
    const repaint = () => preview.replaceChildren(characterAvatar({ size: 72, character: draft(), state: 'idle' }), characterAvatar({ size: 72, character: draft(), state: 'thinking' }));
    for (const k of ['body', 'palette', 'motion', 'name']) f[k].addEventListener('input', repaint);
    repaint();
    const pic = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', 'aria-label': 'Picture', class: 'sr-only' });
    const picState = h('span', { class: 'muted small' }, avatarId ? 'Picture set' : 'No picture (uses the drawn look)');
    pic.addEventListener('change', async () => {
      const file = pic.files?.[0]; if (!file) return;
      if (file.size > 2 * 1024 * 1024) { toast('Choose a picture under 2 MB.'); return; }
      picState.textContent = 'Uploading…';
      try { const r = await upload(file); const up = r.file || r; avatarId = up.id; picState.textContent = 'Picture set'; repaint(); }
      catch (e) { picState.textContent = 'Upload failed'; toast(e.message); }
    });
    const tryVoice = () => {
      if (!('speechSynthesis' in window)) { toast('This browser cannot read aloud.'); return; }
      const cv = characterVoice({ voice: f.voice.value });
      const u = new SpeechSynthesisUtterance(`Hi, I'm ${f.name.value.trim() || 'your assistant'}. How can I help?`);
      u.pitch = cv.pitch; u.rate = cv.rate; speechSynthesis.cancel(); speechSynthesis.speak(u);
    };
    const field = (label, el, extra) => h('div', { class: 'field' }, h('label', {}, label), el, extra || null);
    const err = h('div', { class: 'alert error', hidden: true });
    const save = h('button', { class: 'btn primary block', onclick: async () => {
      const body = { name: f.name.value, role: f.role.value, description: f.description.value,
        specialties: f.specialties.value.split(',').map((x) => x.trim()).filter(Boolean),
        personality: f.personality.value, response_style: f.response_style.value, voice: f.voice.value, body: f.body.value, palette: f.palette.value, motion: f.motion.value, avatar_file_id: avatarId };
      const chk = SDK.validateCharacter(body);
      if (!chk.ok) { err.hidden = false; err.textContent = chk.errors.join('. '); return; }
      save.disabled = true;
      try {
        const r = c ? await api(`/api/characters/${c.id}`, { method: 'PATCH', body: chk.value }) : await api('/api/characters', { method: 'POST', body: chk.value });
        characterChanged(r.character); toast(c ? 'Saved' : 'Character created'); close(); done();
      } catch (e) { err.hidden = false; err.textContent = e.message; save.disabled = false; }
    } }, c ? 'Save' : 'Create');
    s.append(h('div', { class: 'ch-editor' }, preview,
      field('Name', f.name), field('Role', f.role), field('Description', f.description), field('Specialties (comma separated)', f.specialties),
      field('Personality', f.personality), field('Response style', f.response_style),
      field('Voice', f.voice, h('button', { class: 'btn small', type: 'button', onclick: tryVoice }, icon('play2'), 'Try voice')),
      field('Look', f.body), field('Colours', f.palette), field('Movement', f.motion),
      field('Picture', h('label', { class: 'btn small' }, icon('upload'), 'Choose picture', pic), h('span', {}, picState,
        avatarId ? h('button', { class: 'btn small', type: 'button', onclick: () => { avatarId = null; picState.textContent = 'No picture (uses the drawn look)'; repaint(); } }, 'Remove') : null)),
      h('p', { class: 'st-help' }, 'A character changes the name, tone and voice of your assistant. Approx’s safety and honesty rules always stay the same.'),
      err, save));
    setTimeout(() => f.name.focus(), 50);
  });
}
