// "Add to session" (the composer's + button), modelled on the reference sheet:
//   Camera · Photos · Files  |  Record video  |  Model · Add to project  |  Permission · Devices
//   Research · Create image · Create video · Connectors · Skills · Memory
// Every row is real: pickers / camera / recorder upload real files; project, permission, connectors, skills and memory
// read and save server state; Devices shows the paired devices the server knows. Rows answer the tap immediately;
// slow work shows its own progress and errors.
import { api, upload, invalidate, cached } from './api.js';
import { h, icon, toast, sheet, confirmDialog, brandLogo, brandMark } from './ui.js';
import { state, go } from './app.js';
import { addDevice } from './workspaces.js';
import { sourceUrl } from './links.js';

const coarse = () => window.matchMedia('(pointer: coarse)').matches;
const PERM = { manual: 'Ask first', automatic: 'Auto' };

/** Per-chat choices made before the chat exists are applied as soon as it is created (see sendMessage). */
export async function applyPendingChatConfig(chatId) {
  const p = state.pendingChat; state.pendingChat = null;
  if (!p || !chatId) return;
  try {
    if (p.connectors) await api(`/api/chats/${chatId}/connectors`, { method: 'PUT', body: { enabled: p.connectors } });
    if (p.skills) await api(`/api/chats/${chatId}/skills`, { method: 'PUT', body: { enabled: p.skills } });
  } catch (e) { toast(`Some session options could not be saved: ${e.message}`, 4000); }
}

function sw(on, onChange, label, { disabled = false } = {}) {
  const inp = h('input', { type: 'checkbox', role: 'switch', class: 'as-switch', checked: !!on, 'aria-label': label, disabled });
  inp.addEventListener('click', (e) => e.stopPropagation());
  inp.addEventListener('change', () => onChange(inp.checked, inp));
  return inp;
}
function row({ ic, title, sub, right, onclick, id, aria, cls = '' }) {
  const subEl = sub != null ? h('span', { class: 'as-sub sub' }, sub) : null;
  const el = h(onclick ? 'button' : 'div', { class: `as-row ${cls}`, id, 'aria-label': aria, type: onclick ? 'button' : undefined, onclick },
    h('span', { class: 'as-ic' }, icon(ic)), h('span', { class: 'as-text' }, h('span', { class: 'as-title' }, title), subEl),
    right === 'chevron' ? h('span', { class: 'as-chev' }, icon('chevr')) : right || null);
  el.setSub = (t) => { if (subEl) subEl.textContent = t; };
  return el;
}
const group = (...rows) => h('div', { class: 'as-group' }, rows.filter(Boolean));

export function openAddToSession(ctx) {
  const { renderChips, setTool, pickFiles, ACCEPT, openModelPicker, modelLabel, modeLabel, addToProject, addFromLibrary, ta } = ctx;
  sheet('Add to session', (s, close) => {
    s.classList.add('as-sheet');
    const caps = state.settings?.prefs || {};
    const tile = (ic, label, fn) => h('button', { class: 'as-tile', type: 'button', onclick: fn }, h('span', { class: 'as-tile-ic' }, icon(ic)), h('span', {}, label));
    const media = h('div', { class: 'as-tiles' },
      tile('camera', 'Camera', () => { close(); takePhoto(renderChips, pickFiles); }),
      tile('image', 'Photos', () => { close(); pickFiles('image/*', renderChips); }),
      tile('upload', 'Files', () => { close(); pickFiles(ACCEPT.file, renderChips); }),
      // A web page as a source: added to the message and read with Research (the server fetches and reads it).
      tile('globe', 'Link', () => { close(); addLinkSource(ta, setTool); }),
      // Voice input: the same recorder as the composer microphone (real recording → server transcription → text to edit).
      tile('mic', 'Voice', () => { close(); document.querySelector('.composer .mic')?.startDictation?.(); }));

    // Tools: one active at a time (Research / Image / Video); the switch flips at once and the composer shows the chip.
    const toolRow = (t, ic, title, sub, capKey) => {
      if (caps[capKey] === false) return null;
      const inp = sw(state.tool === t, (on) => {
        for (const other of s.querySelectorAll('[data-tool-switch]')) if (other !== inp) other.checked = false;
        setTool(on ? t : null);
      }, title);
      inp.dataset.toolSwitch = t;
      const r = row({ ic, title, sub, right: inp, cls: 'as-toggle', onclick: () => { inp.checked = !inp.checked; inp.dispatchEvent(new Event('change')); } });
      // The real, tested state of the feature on this server (never assumed): say so when it cannot work right now.
      const feat = { research: 'research', image: 'image_generation', video: 'video_generation' }[t];
      cached('/api/status', 30_000).then((st) => {
        const f = st.features?.status?.[feat];
        if (f?.status === 'not_available') r.setSub('Not set up on this server');
        else if (f?.status === 'error') r.setSub(`Not working right now${f.detail ? ` — ${f.detail}` : ''}`);
      }).catch(() => {});
      return r;
    };

    const projectRow = row({ ic: 'projects', title: 'Add to project', sub: state.projectName || (state.projectId ? 'In a project' : 'None'), right: 'chevron', onclick: () => { close(); addToProject(); } });
    if (state.projectId && !state.projectName) api('/api/projects').then((r) => { const p = r.projects.find((x) => x.id === state.projectId); if (p) { state.projectName = p.name; projectRow.setSub(p.name); } }).catch(() => {});

    const permRow = row({ ic: 'fastfwd', title: 'Permission', sub: PERM[state.settings?.permissions_mode || 'manual'], right: 'chevron', onclick: () => permissionSheet(permRow) });
    const devRow = row({ ic: 'devices', title: 'Devices', sub: 'Checking…', right: 'chevron', onclick: () => { close(); devicesSheet(); } });
    api('/api/devices').then((r) => devRow.setSub(deviceSummary(r.devices))).catch(() => devRow.setSub('Could not load'));
    const conRow = row({ ic: 'blocks', title: 'Connectors', sub: null, right: 'chevron', onclick: () => { close(); connectorsSheet(); } });
    const skillRow = row({ ic: 'skills', title: 'Skills', sub: null, right: 'chevron', onclick: () => { close(); skillsSheet(); } });

    s.append(media,
      group(row({ ic: 'video', title: 'Record video', onclick: () => { close(); recordVideo(renderChips); } }),
        row({ ic: 'layers', title: 'Recent files', sub: 'Attach files you uploaded before', right: 'chevron', onclick: () => { close(); addFromLibrary(); } })),
      group(row({ ic: 'spark', id: 'model-chip', aria: 'Select model and mode', title: 'Model', sub: `${modelLabel()} · ${modeLabel()}`, right: 'chevron', onclick: () => { close(); openModelPicker(); } }), projectRow),
      group(permRow, devRow),
      group(toolRow('research', 'globe', 'Research', 'Search, open and read web pages; answer with sources', 'cap_research'),
        toolRow('image', 'wand', 'Create image', 'Generate an image from your description', 'cap_image'),
        toolRow('video', 'film', 'Create video', 'Generate a short video (takes a few minutes)', 'cap_video'),
        conRow, skillRow, memoryRow()),
      // Approx Work's background tasks and saved artifacts live here now (no separate Work destination).
      group(row({ ic: 'tasks', title: 'Background tasks & activity', sub: 'Running tasks, agent reviews, GPU jobs and recent artifacts', right: 'chevron', onclick: () => { close(); go('#/work'); } })));
  });
}

/**
 * Approx Code's + menu (reference: "Add context"): Camera · Photos · Files, and Permission with its current value.
 * Used only in chats that belong to an Approx Code session; Basic Chat keeps the full "Add to session" sheet above.
 */
export function openCodeContext(ctx) {
  const { renderChips, pickFiles, ACCEPT } = ctx;
  sheet('Add context', (s, close) => {
    s.classList.add('as-sheet', 'ctx-sheet');
    const tile = (ic, label, fn) => h('button', { class: 'as-tile', type: 'button', onclick: fn }, h('span', { class: 'as-tile-ic' }, icon(ic)), h('span', {}, label));
    const value = h('span', { class: 'as-value' }, PERM[state.settings?.permissions_mode || 'manual']);
    const permRow = h('button', { class: 'as-row', type: 'button', 'aria-label': 'Permission', onclick: () => permissionSheet(permRow) },
      h('span', { class: 'as-text' }, h('span', { class: 'as-title' }, 'Permission')), value, h('span', { class: 'as-chev' }, icon('chevr')));
    permRow.setSub = (t) => { value.textContent = t; };
    s.append(h('div', { class: 'as-tiles' },
      tile('camera', 'Camera', () => { close(); takePhoto(renderChips, pickFiles); }),
      tile('image', 'Photos', () => { close(); pickFiles('image/*', renderChips); }),
      tile('upload', 'Files', () => { close(); pickFiles(ACCEPT.file, renderChips); })),
    group(permRow));
  });
}

// ---------------- Memory: the real account setting and its real restrictions ----------------
/** Ask for a web page, add it to the message as a source and switch Research on so the answer reads it. */
function addLinkSource(ta, setTool) {
  sheet('Add a link', (s, close) => {
    const inp = h('input', { class: 'input', type: 'url', inputmode: 'url', placeholder: 'https://example.com/page', 'aria-label': 'Web page address', maxlength: '2000' });
    const err = h('div', { class: 'small danger-text', role: 'alert' });
    const ok = () => {
      const url = sourceUrl(inp.value);
      if (!url) { err.textContent = 'Enter a web address that starts with https:// or http://'; return; }
      if (ta) { ta.value = `${ta.value.trim() ? `${ta.value.trim()}\n` : ''}Source: ${url}\n`; ta.dispatchEvent(new Event('input')); ta.focus(); }
      if (state.settings?.prefs?.cap_research !== false) setTool?.('research');
      close(); toast('Link added. Research is on, so the answer reads this page.');
    };
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') ok(); });
    s.append(h('div', { class: 'field' }, h('label', {}, 'Web page address'), inp), err,
      h('p', { class: 'small muted' }, 'The page is opened and read when you send the message, with Research.'),
      h('button', { class: 'btn primary block', type: 'button', onclick: ok }, 'Add link'));
    setTimeout(() => inp.focus(), 50);
  });
}

function memoryRow() {
  const st = state.settings || {};
  const model = state.models?.find((m) => m.id === state.model);
  const fab = model?.family === 'fab' || /^fab/i.test(state.model || '');
  let sub; let disabled = false;
  if (state.temporary) { sub = 'Off — incognito chats never use or save memory'; disabled = true; }
  else if (fab) { sub = 'Not used by FAB models'; disabled = true; }
  else sub = st.memory_enabled ? 'On for all your chats' : 'Off for all your chats';
  const r = row({ ic: 'brain', title: 'Memory', sub, cls: `as-toggle${disabled ? ' as-disabled' : ''}` });
  const inp = sw(!disabled && st.memory_enabled, async (on, el) => {
    r.setSub(on ? 'On for all your chats' : 'Off for all your chats');   // immediate; reverted if the server refuses
    try { await api('/api/settings', { method: 'PATCH', body: { memory_enabled: on } }); state.settings.memory_enabled = on; invalidate('/api/settings'); }
    catch (e) { el.checked = !on; r.setSub(!on ? 'On for all your chats' : 'Off for all your chats'); toast(e.message); }
  }, 'Memory', { disabled });
  r.append(inp);
  if (!disabled) r.addEventListener('click', (e) => { if (e.target !== inp) { inp.checked = !inp.checked; inp.dispatchEvent(new Event('change')); } });
  return r;
}

// ---------------- Permission ----------------
function permissionSheet(permRow) {
  sheet('Permission', (s, close) => {
    const cur = state.settings?.permissions_mode || 'manual';
    const opt = (v, desc) => h('button', { class: 'option', role: 'radio', 'aria-checked': String(cur === v), onclick: async (e) => {
      const prev = state.settings.permissions_mode || 'manual';
      for (const b of s.querySelectorAll('.option')) b.setAttribute('aria-checked', String(b === e.currentTarget));   // immediate
      state.settings.permissions_mode = v; permRow?.setSub(PERM[v]); close();
      try { await api('/api/settings', { method: 'PATCH', body: { permissions_mode: v } }); invalidate('/api/settings'); toast(`Permission: ${PERM[v]}`); }
      catch (err) { state.settings.permissions_mode = prev; permRow?.setSub(PERM[prev]); toast(err.message); }
    } }, h('div', { class: 'grow' }, h('div', { class: 'name' }, PERM[v]), h('div', { class: 'small muted' }, desc)));
    s.append(opt('manual', 'Approx asks before applying changes: code edits wait for your review.'),
      opt('automatic', 'Approx applies code changes as soon as they are proposed. You can still review the history.'));
  });
}

// ---------------- Devices ----------------
const deviceSummary = (list) => {
  const paired = (list || []).filter((d) => d.status === 'connected');
  if (!paired.length) return (list || []).some((d) => d.status === 'pending') ? 'Pairing in progress' : 'Not linked';
  const on = paired.filter((d) => d.online).length;
  return `${paired.length} linked · ${on ? `${on} online` : 'offline'}`;
};
function devicesSheet() {
  sheet('Devices', async (s, close) => {
    const list = h('div', { class: 'list' }, h('div', { class: 'skeleton line' }), h('div', { class: 'skeleton line' }));
    s.append(h('p', { class: 'muted small' }, 'Computers you pair run Approx Code commands for your sessions. Pairing uses a one-time code.'), list,
      h('div', { class: 'row' }, h('button', { class: 'btn primary grow', onclick: () => { close(); addDevice().catch((e) => toast(e.message)); } }, icon('plus'), 'Pair a device'),
        h('a', { class: 'btn grow', href: '#/w/code', onclick: close }, 'Manage in Code')));
    try {
      const r = await api('/api/devices');
      list.replaceChildren(...(r.devices.length ? r.devices.map((d) => h('div', { class: 'list-item' }, h('span', { class: `sr-ind ${d.online ? 'running' : 'idle'}`, 'aria-hidden': 'true' }),
        h('span', { class: 'grow' }, h('span', { class: 'title' }, d.name), h('span', { class: 'sub' }, d.status === 'pending' ? 'Waiting for pairing' : d.online ? `Online${d.hostname ? ` · ${d.hostname}` : ''}` : 'Offline'))))
        : [h('p', { class: 'muted' }, 'No devices are linked.')]));
    } catch (e) { list.replaceChildren(h('div', { class: 'alert error' }, e.message)); }
  });
}

// ---------------- Connectors (per chat) ----------------
function connectorsSheet() {
  sheet('Connectors', async (s, close) => {
    const list = h('div', { class: 'list' }, h('div', { class: 'skeleton line' }), h('div', { class: 'skeleton line' }));
    s.append(h('p', { class: 'muted small' }, 'Connections this chat may use. Approx only calls a connector you turn on here.'), list,
      h('a', { class: 'btn block', href: '#/settings/connectors', onclick: close }, 'Manage connectors'));
    try {
      const chatId = state.chat?.id;
      const [all, cur] = await Promise.all([api('/api/connectors'), chatId ? api(`/api/chats/${chatId}/connectors`) : Promise.resolve({ enabled: state.pendingChat?.connectors || [] })]);
      const opts = [...all.directory.filter((x) => x.status === 'connected').map((x) => [x.id, x.name, 'Connected']), ...(all.custom || []).map((x) => [`mcp:${x.id}`, x.name, `Custom · ${(x.tools || []).length} tools`])];
      const others = all.directory.filter((x) => x.status !== 'connected');
      let enabled = [...cur.enabled];
      const save = async (k, on, inp) => {
        const prev = enabled; enabled = on ? [...new Set([...enabled, k])] : enabled.filter((x) => x !== k);
        if (!state.chat?.id) { state.pendingChat = { ...(state.pendingChat || {}), connectors: enabled }; return; }
        try { await api(`/api/chats/${state.chat.id}/connectors`, { method: 'PUT', body: { enabled } }); } catch (e) { enabled = prev; inp.checked = !on; toast(e.message); }
      };
      list.replaceChildren(...(opts.length ? opts.map(([k, n, sub]) => { const inp = sw(enabled.includes(k), (on) => save(k, on, inp), n); return h('label', { class: 'list-item' }, brandMark(k, n, { size: 22 }), h('span', { class: 'grow' }, h('span', { class: 'title' }, n), h('span', { class: 'sub' }, sub)), inp); })
        : [h('p', { class: 'muted' }, 'No connections yet.')]),
      ...others.slice(0, 8).map((x) => h('div', { class: 'list-item as-muted' }, brandMark(x.id, x.name, { size: 22 }), h('span', { class: 'grow' }, h('span', { class: 'title' }, x.name), h('span', { class: 'sub' }, x.status === 'needs_setup' || x.status === 'not_configured' ? 'Setup required on the server' : x.status === 'expired' || x.status === 'error' ? 'Error — reconnect in Settings' : 'Not connected')))));
    } catch (e) { list.replaceChildren(h('div', { class: 'alert error' }, e.message)); }
  });
}

// ---------------- Skills (the person's own instruction sets, per chat) ----------------
function skillsSheet() {
  sheet('Skills', async (s) => {
    const list = h('div', { class: 'list' }, h('div', { class: 'skeleton line' }));
    const name = h('input', { class: 'input', placeholder: 'Skill name (e.g. Formal Urdu letters)', maxlength: '60', 'aria-label': 'Skill name' });
    const desc = h('input', { class: 'input', placeholder: 'When to use it (e.g. letters to government offices)', maxlength: '300', 'aria-label': 'Skill description' });
    const ins = h('textarea', { class: 'input', rows: '3', maxlength: '12000', placeholder: 'Instructions Approx should follow when this skill is on', 'aria-label': 'Skill instructions' });
    const form = h('details', { class: 'as-new-skill' }, h('summary', {}, icon('plus'), 'New skill'), name, desc, ins,
      h('button', { class: 'btn primary block', onclick: async (e) => {
        if (!name.value.trim() || ins.value.trim().length < 3) { toast('Give the skill a name and instructions.'); return; }
        const b = e.currentTarget; b.disabled = true; b.textContent = 'Saving…';
        try { await api('/api/skills', { method: 'POST', body: { name: name.value.trim(), description: desc.value.trim(), instructions: ins.value.trim() } }); name.value = ''; desc.value = ''; ins.value = ''; form.open = false; await load(); toast('Skill created'); }
        catch (err) { toast(err.message); } finally { b.disabled = false; b.textContent = 'Create skill'; }
      } }, 'Create skill'));
    // Import a SKILL.md file (front matter: name, description; body: instructions). Imported skills are used automatically when relevant.
    const importBtn = h('button', { class: 'btn small', onclick: () => {
      const inp = h('input', { type: 'file', accept: '.md,text/markdown,text/plain', class: 'hidden' });
      inp.addEventListener('change', async () => {
        const f = inp.files[0]; inp.remove(); if (!f) return;
        if (f.size > 200_000) { toast('SKILL.md files up to 200 KB can be imported'); return; }
        try { const r = await api('/api/skills/import', { method: 'POST', body: { skill_md: await f.text() } }); toast(`Imported “${r.skill.name}”`); await load(); } catch (e) { toast(e.message, 4500); }
      });
      document.body.append(inp); inp.click();
    } }, icon('upload'), 'Import SKILL.md');
    s.append(h('p', { class: 'muted small' }, 'Skills are instructions you write once. Switch one on for this chat, or mark it Auto: Approx then keeps only its name and description in mind and loads the full skill when a message needs it.'), list, h('div', { class: 'row' }, importBtn), form);
    let enabled = [];
    const save = async (id, on, inp) => {
      const prev = enabled; enabled = on ? [...new Set([...enabled, id])] : enabled.filter((x) => x !== id);
      if (!state.chat?.id) { state.pendingChat = { ...(state.pendingChat || {}), skills: enabled }; return; }
      try { await api(`/api/chats/${state.chat.id}/skills`, { method: 'PUT', body: { enabled } }); } catch (e) { enabled = prev; inp.checked = !on; toast(e.message); }
    };
    async function load() {
      try {
        const [r, cur] = await Promise.all([api('/api/skills'), state.chat?.id ? api(`/api/chats/${state.chat.id}/skills`) : Promise.resolve({ enabled: state.pendingChat?.skills || [] })]);
        enabled = cur.enabled;
        list.replaceChildren(...(r.skills.length ? r.skills.map((k) => {
          const inp = sw(enabled.includes(k.id), (on) => save(k.id, on, inp), k.name);
          const autoBtn = h('button', { class: `chip skill-auto${k.auto ? ' on' : ''}`, 'aria-pressed': String(!!k.auto), title: 'Use automatically when relevant', onclick: async () => {
            try { const r = await api(`/api/skills/${k.id}`, { method: 'PATCH', body: { auto: !k.auto } }); k.auto = r.skill.auto; autoBtn.classList.toggle('on', k.auto); autoBtn.setAttribute('aria-pressed', String(k.auto)); toast(k.auto ? `“${k.name}” is used automatically when relevant` : `“${k.name}”: only when switched on`); }
            catch (e) { toast(e.message, 4000); }
          } }, 'Auto');
          const exportBtn = h('button', { class: 'icon-btn', 'aria-label': `Export ${k.name} as SKILL.md`, title: 'Export SKILL.md', onclick: async () => {
            try { const r = await fetch(`/api/skills/${k.id}/export`, { credentials: 'same-origin' }); if (!r.ok) throw new Error('Export failed'); const a = h('a', { href: URL.createObjectURL(await r.blob()), download: 'SKILL.md' }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); } catch (e) { toast(e.message); }
          } }, icon('download'));
          return h('div', { class: 'list-item' }, h('span', { class: 'grow' }, h('span', { class: 'title' }, k.name), h('span', { class: 'sub' }, (k.description || k.instructions).slice(0, 90))), autoBtn, exportBtn, inp,
            h('button', { class: 'icon-btn', 'aria-label': `Delete ${k.name}`, onclick: async () => { if (await confirmDialog(`Delete “${k.name}”?`, 'It is removed from every chat.', 'Delete', true)) { try { await api(`/api/skills/${k.id}`, { method: 'DELETE' }); await load(); } catch (e) { toast(e.message); } } } }, icon('trash')));
        }) : [h('p', { class: 'muted' }, 'No skills yet. Create one below.')]));
        if (!r.skills.length) form.open = true;
      } catch (e) { list.replaceChildren(h('div', { class: 'alert error' }, e.message)); }
    }
    await load();
  });
}

// ---------------- Camera ----------------
async function takePhoto(renderChips, pickFiles) {
  // Phones/tablets: the device camera app (most reliable, full resolution). Desktop: a live preview from the webcam.
  if (coarse() || !navigator.mediaDevices?.getUserMedia) { pickFiles('image/*', renderChips, { capture: 'environment' }); return; }
  let stream = null;
  const video = h('video', { class: 'as-cam', autoplay: true, playsinline: true, muted: true });
  const status = h('p', { class: 'muted small', role: 'status' }, 'Starting the camera…');
  const stop = () => { for (const t of stream?.getTracks() || []) t.stop(); stream = null; };
  const shoot = h('button', { class: 'btn primary grow', disabled: true }, icon('camera'), 'Take photo');
  const closeSheet = sheet('Camera', (s) => { s.append(video, status, h('div', { class: 'row' }, shoot)); }, { onClose: stop });
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 } }, audio: false });
    video.srcObject = stream; status.textContent = ''; shoot.disabled = false;
  } catch (e) {
    status.textContent = e.name === 'NotAllowedError' ? 'Camera access was blocked. Allow the camera for this site in your browser settings.' : e.name === 'NotFoundError' ? 'No camera was found.' : 'The camera could not be started.';
    status.className = 'alert error';
    return;
  }
  shoot.addEventListener('click', async () => {
    const c = document.createElement('canvas'); c.width = video.videoWidth; c.height = video.videoHeight;
    c.getContext('2d').drawImage(video, 0, 0);
    shoot.disabled = true; shoot.textContent = 'Uploading…';
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9));
    const file = new File([blob], `photo-${Date.now()}.jpg`, { type: 'image/jpeg' });
    try { const r = await upload(file, state.projectId); state.attachments.push(r.file); renderChips(); toast('Photo added'); closeSheet(); }
    catch (e) { toast(e.message); shoot.disabled = false; shoot.replaceChildren(icon('camera'), 'Take photo'); }
  });
}

// ---------------- Record video ----------------
export async function uploadVideo(file, onProgress) {
  const start = await api('/api/files/video-uploads', { method: 'POST', body: { filename: file.name, size: file.size } });
  for (let i = 0; i < start.chunks; i++) {
    const part = file.slice(i * start.chunk_size, (i + 1) * start.chunk_size);
    await api(`/api/files/${start.id}/chunks/${i}`, { method: 'PUT', body: part, headers: { 'Content-Type': 'application/octet-stream' }, raw: true });
    onProgress?.((i + 1) / start.chunks);
  }
  return api(`/api/files/${start.id}/complete`, { method: 'POST', body: {} });
}
function addVideoFile(file, renderChips) {
  if (file.size > 50 * 1024 * 1024) { toast('Videos can be up to 50 MB.'); return; }
  const chip = h('span', { class: 'chip uploading' }, icon('video'), `${file.name} · 0%`);
  document.getElementById('att-chips')?.append(chip);
  uploadVideo(file, (p) => { chip.lastChild.textContent = `${file.name} · ${Math.round(p * 100)}%`; })
    .then((r) => { chip.remove(); state.attachments.push(r.file); renderChips(); toast('Video added. Approx can see the file name, not the video content.', 3500); })
    .catch((e) => { chip.remove(); toast(`${file.name}: ${e.message}`, 4000); });
}
function recordVideo(renderChips) {
  // Phones: the device camera app records (any length the 50 MB limit allows). Desktop: record from the webcam here.
  if (coarse() || !window.MediaRecorder || !navigator.mediaDevices?.getUserMedia) {
    const inp = h('input', { type: 'file', accept: 'video/*', capture: 'environment', class: 'hidden' });
    inp.addEventListener('change', () => { const f = inp.files[0]; inp.remove(); if (f) addVideoFile(f, renderChips); });
    document.body.append(inp); inp.click(); return;
  }
  let stream = null; let rec = null; let chunks = []; let t0 = 0; let timer = null; let blob = null;
  const video = h('video', { class: 'as-cam', autoplay: true, playsinline: true, muted: true });
  const status = h('p', { class: 'muted small', role: 'status' }, 'Starting the camera…');
  const clock = h('span', { class: 'rec-clock' }, '0:00');
  const go = h('button', { class: 'btn primary grow', disabled: true }, icon('video'), 'Start recording');
  const attach = h('button', { class: 'btn primary grow hidden' }, 'Add video');
  const retake = h('button', { class: 'btn grow hidden' }, 'Record again');
  const stop = () => { clearInterval(timer); if (rec?.state === 'recording') rec.stop(); for (const t of stream?.getTracks() || []) t.stop(); stream = null; };
  const closeSheet = sheet('Record video', (s) => s.append(video, h('div', { class: 'row' }, status, clock), h('div', { class: 'row' }, go, retake, attach)), { onClose: stop });
  const type = ['video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'].find((t) => MediaRecorder.isTypeSupported?.(t)) || '';
  const live = async () => {
    try { stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 } }, audio: true }); }
    catch (e) { status.textContent = e.name === 'NotAllowedError' ? 'Camera or microphone access was blocked. Allow them for this site in your browser settings.' : e.name === 'NotFoundError' ? 'No camera was found.' : 'The camera could not be started.'; status.className = 'alert error'; return; }
    video.srcObject = stream; video.muted = true; video.controls = false; status.textContent = 'Ready'; go.disabled = false;
  };
  go.addEventListener('click', () => {
    if (rec?.state === 'recording') { rec.stop(); return; }
    chunks = []; rec = new MediaRecorder(stream, { ...(type ? { mimeType: type } : {}), videoBitsPerSecond: 1_500_000 });
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    rec.onstop = () => {
      clearInterval(timer);
      blob = new Blob(chunks, { type: rec.mimeType || type || 'video/webm' });
      for (const t of stream?.getTracks() || []) t.stop();
      video.srcObject = null; video.src = URL.createObjectURL(blob); video.muted = false; video.controls = true;
      status.textContent = `${(blob.size / 1048576).toFixed(1)} MB`; go.classList.add('hidden'); attach.classList.remove('hidden'); retake.classList.remove('hidden');
    };
    rec.start(1000); t0 = Date.now(); status.textContent = 'Recording'; go.replaceChildren(icon('stop'), 'Stop');
    timer = setInterval(() => {
      const sec = Math.floor((Date.now() - t0) / 1000); clock.textContent = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
      if (chunks.reduce((n, c) => n + c.size, 0) > 48 * 1024 * 1024) { toast('Reached the 50 MB limit.'); rec.stop(); }
    }, 500);
  });
  retake.addEventListener('click', async () => { blob = null; URL.revokeObjectURL(video.src); video.removeAttribute('src'); attach.classList.add('hidden'); retake.classList.add('hidden'); go.classList.remove('hidden'); go.replaceChildren(icon('video'), 'Start recording'); go.disabled = true; clock.textContent = '0:00'; await live(); });
  attach.addEventListener('click', () => {
    if (!blob) return;
    const ext = /mp4/.test(blob.type) ? 'mp4' : 'webm';
    addVideoFile(new File([blob], `video-${Date.now()}.${ext}`, { type: blob.type }), renderChips); closeSheet();
  });
  live();
}
