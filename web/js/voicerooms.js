// Approx Voice Rooms (Plan A): real-time voice rooms where people talk with each other and with their agents. People
// join with their own microphones (LiveKit, loaded on demand from /vendor); agents join as participants through the Approx
// voice service and answer aloud in their own voices when named (or when someone says "everyone"). Everyone sees who
// is in the room, who is speaking, and the transcript. Each person agrees to transcription before their audio is used.
import { api } from './api.js';
import { h, icon, toast, confirmDialog, fmtTime } from './ui.js';
import { go, setMain, setHeaderTitle, setHeaderBack } from './app.js';

const page = (...kids) => h('div', { class: 'page st-page ag-page vr-page' }, ...kids);
const label = (t) => h('div', { class: 'st-label' }, t);
const errBox = (e) => h('div', { class: 'alert error' }, e.message || String(e));
const notReady = (missing) => h('div', { class: 'alert warn', id: 'vr-unavailable' }, `Voice rooms are not available on this server yet${missing?.length ? ` (missing: ${missing.join(', ')})` : ''}. Typing with agents still works in Live Meetings.`);
let lk = null;
const livekit = () => (lk ||= import('/vendor/livekit/livekit-client.esm.js'));

// ------------------------------------------------------------------ list + create
export async function roomsPage() {
  const here = location.hash;
  setHeaderTitle('Voice rooms'); setHeaderBack('#/meetings');
  let d; let agents = [];
  try { [d, agents] = await Promise.all([api('/api/voice-rooms'), api('/api/agents').then((r) => r.agents).catch(() => [])]); } catch (e) { setMain(page(errBox(e))); return; }
  if (location.hash !== here) return;
  const ready = agents.filter((a) => !a.disabled && ['ready', 'needs_attention'].includes(a.status) && a.permissions.meetings !== 'off');
  const picked = [];
  const title = h('input', { class: 'input', id: 'vr-title', placeholder: 'Room name', maxlength: '120', 'aria-label': 'Room name' });
  const pick = h('div', { class: 'mp-opts', id: 'vr-agents', role: 'group', 'aria-label': 'Agents' });
  const create = h('button', { class: 'btn primary block', type: 'button', id: 'vr-create', disabled: true }, icon('mic'), 'Create voice room');
  const draw = () => {
    pick.replaceChildren(...ready.map((a) => {
      const n = picked.indexOf(a.id) + 1;
      const o = h('div', { class: `mp-opt${n ? ' on' : ''}`, role: 'checkbox', tabindex: '0', 'aria-checked': String(!!n), 'data-agent': a.id },
        h('span', { class: 'mp-check' }, n ? String(n) : icon('check')), h('span', { class: 'grow' }, a.name));
      const t = () => { const i = picked.indexOf(a.id); if (i >= 0) picked.splice(i, 1); else if (picked.length < 8) picked.push(a.id); draw(); };
      o.addEventListener('click', t); o.addEventListener('keydown', (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); t(); } });
      return o;
    }));
    create.disabled = !picked.length || !d.available;
  };
  create.onclick = async () => {
    create.disabled = true;
    try { const r = await api('/api/voice-rooms', { method: 'POST', body: { title: title.value.trim() || 'Voice room', agent_ids: picked } }); go(`#/rooms/${r.room.id}`); }
    catch (e) { toast(e.message); create.disabled = false; }
  };
  draw();
  setMain(page(
    d.available ? null : notReady(d.missing),
    h('p', { class: 'muted small' }, 'Talk with people and your agents by voice. Agents join the room as participants and answer aloud in their own voices when you name them, or when someone says “everyone”. Share the invite link so others can join with their own microphones.'),
    label('New room'),
    h('div', { class: 'card' }, h('div', { class: 'field' }, h('label', {}, 'Name'), title),
      h('div', { class: 'field' }, h('label', {}, 'Agents'), ready.length ? pick : h('span', { class: 'small muted' }, 'No prepared agent is allowed in meetings yet. Create one in ', h('a', { href: '#/agents/new' }, 'Agents'), '.')), create),
    label('Your rooms'),
    d.rooms.length ? h('div', { class: 'st-group' }, d.rooms.map((r) => h('a', { class: 'st-row', href: `#/rooms/${r.id}` }, icon('mic'),
      h('span', { class: 'st-text' }, h('span', { class: 'st-title' }, r.title), h('span', { class: 'st-sub' }, `${r.is_host ? 'Host' : 'Guest'} · ${r.agents} agent${r.agents === 1 ? '' : 's'} · ${fmtTime(r.created_at)}`)),
      h('span', { class: `ag-status ${r.open ? 's-ready' : 's-ended'}` }, r.open ? 'Open' : 'Ended'), icon('chevron')))) : h('p', { class: 'muted small' }, 'No voice rooms yet.')));
}

export async function roomJoinPage(code) {
  setHeaderTitle('Join voice room'); setHeaderBack('#/rooms');
  setMain(page(h('div', { class: 'skeleton line' })));
  try { const r = await api('/api/voice-rooms/join', { method: 'POST', body: { code } }); go(`#/rooms/${r.room.id}`); }
  catch (e) { setMain(page(errBox(e), h('a', { class: 'btn', href: '#/rooms' }, 'Voice rooms'))); }
}

// ------------------------------------------------------------------ the room
export async function roomPage(id) {
  const here = location.hash; const alive = () => location.hash === here;
  setHeaderTitle('Voice room'); setHeaderBack('#/rooms');
  let st;
  try { st = await api(`/api/voice-rooms/${id}`); } catch (e) { setMain(page(errBox(e))); return; }
  if (!alive()) return;
  setHeaderTitle(st.room.title);
  const root = h('div', { class: 'vr', id: 'voice-room', 'data-state': 'consent' });
  let room = null; let LK = null; let micOn = true; const audioEls = new Map(); let timer = null; let consented = false;
  const peopleBox = h('div', { class: 'vr-people', id: 'vr-people' });
  const conv = h('div', { class: 'mp-conv', id: 'vr-conv', 'aria-live': 'polite' });
  const controls = h('div', { class: 'row-gap vr-controls' });
  const top = h('div', {});
  const audioSink = h('div', { hidden: true, id: 'vr-audio' });

  const live = () => (room ? new Map([[room.localParticipant.identity, room.localParticipant], ...room.remoteParticipants]) : new Map());
  function drawPeople() {
    const lp = live(); const rows = [];
    const row = (identity, name, sub, ic, extra = {}) => {
      const p = lp.get(identity);
      return h('div', { class: `vr-person${p?.isSpeaking ? ' speaking' : ''}${p ? ' here' : ''}`, 'data-identity': identity, 'data-speaking': p?.isSpeaking ? '1' : '0',
        'data-here': p ? '1' : '0', 'data-audio': audioEls.has(identity) ? '1' : '0', ...extra },
        h('span', { class: 'ag-icon', 'aria-hidden': 'true' }, icon(ic)), h('span', { class: 'grow' }, h('b', {}, name), h('span', { class: 'small muted' }, ` · ${sub}`)),
        h('span', { class: 'vr-dot', title: p?.isSpeaking ? 'Speaking' : p ? 'In the room' : 'Not in the room' }));
    };
    for (const x of st.people) rows.push(row(x.identity, x.you ? `${x.name} (you)` : x.name, x.role === 'owner' ? 'Host' : 'Guest', 'user'));
    for (const a of st.agents) rows.push(row(a.identity, a.name, `Agent · voice ${a.voice}${a.muted ? ' · muted' : ''}`, a.icon || 'bot', { 'data-agent': a.agent_id }));
    if (lp.has('approx:transcriber')) rows.push(row('approx:transcriber', 'Approx transcriber', 'Turns each person’s speech into text for the agents', 'info'));
    peopleBox.replaceChildren(...rows);
  }
  function drawConv() {
    const atBottom = conv.scrollHeight - conv.scrollTop - conv.clientHeight < 60;
    conv.replaceChildren(...(st.messages.length ? st.messages.map((m) => m.kind === 'system' ? h('div', { class: 'mp-msg system' }, m.content)
      : h('div', { class: `mp-msg ${m.kind}${m.source === 'room' ? ' heard' : ''}${m.to_agent_id ? ' private' : ''}`, 'data-id': m.id, 'data-source': m.source || 'typed' },
        h('div', { class: 'mp-who' }, m.source === 'room' ? icon('mic') : null, h('b', {}, m.kind === 'agent' ? m.agent_name : m.speaker_name || 'Host (typed)'), h('span', { class: 'small muted' }, ` · ${fmtTime(m.created_at)}`)),
        h('div', { class: 'mp-text' }, m.content))) : [h('p', { class: 'muted small' }, 'Nothing said yet. Name an agent to ask it something, or say “everyone”.')]));
    if (atBottom || !conv.dataset.init) { conv.scrollTop = conv.scrollHeight; conv.dataset.init = '1'; }
  }
  function drawTop() {
    const r = st.room; const invite = r.join_code ? `${location.origin}/#/rooms/join/${r.join_code}` : null;
    top.replaceChildren(...[
      st.available ? null : notReady(st.missing),
      r.ended_at ? h('div', { class: 'alert', id: 'vr-ended' }, `This room ended ${fmtTime(r.ended_at)}. The conversation is saved.`) : null,
      r.notes ? h('div', { class: 'card mp-notes', id: 'vr-notes' }, h('b', {}, 'Meeting notes'), h('div', { class: 'mp-text' }, r.notes)) : null,
      invite && r.open ? h('div', { class: 'card vr-invite' }, h('div', { class: 'small muted' }, 'Invite people with this link (they sign in to Approx and agree to transcription before joining):'),
        h('div', { class: 'row-gap' }, h('input', { class: 'input grow', readonly: true, value: invite, id: 'vr-invite-link', 'aria-label': 'Invite link' }),
          h('button', { class: 'btn small', type: 'button', id: 'vr-invite', onclick: () => navigator.clipboard?.writeText(invite).then(() => toast('Invite link copied'), () => toast(invite)) }, 'Copy'))) : null,
      r.is_host ? h('div', { class: 'row-gap' }, h('a', { class: 'btn small', href: `#/meetings/${id}/live`, id: 'vr-agent-controls' }, icon('bot'), 'Agent controls & typing')) : null,
    ].filter(Boolean));
  }
  function drawControls() {
    const state = root.dataset.state;
    controls.replaceChildren(...[
      state === 'connected' ? h('button', { class: `btn ${micOn ? '' : 'primary'}`, type: 'button', id: 'vr-mic', 'aria-pressed': String(!micOn), onclick: async () => {
        micOn = !micOn; await room.localParticipant.setMicrophoneEnabled(micOn).catch((e) => toast(e.message)); drawControls(); } }, icon(micOn ? 'mic' : 'pause'), micOn ? 'Mute me' : 'Unmute me') : null,
      state === 'connected' ? h('button', { class: 'btn', type: 'button', id: 'vr-leave', onclick: () => leave() }, icon('close'), 'Leave') : null,
      st.room.is_host && !st.room.ended_at ? h('button', { class: 'btn danger', type: 'button', id: 'vr-end', onclick: async () => {
        if (!await confirmDialog('End this room for everyone?', 'Everyone is disconnected, agents leave, and notes are written from the conversation.', 'End room', true)) return;
        await leave(); try { st = await api(`/api/voice-rooms/${id}/end`, { method: 'POST' }); } catch (e) { toast(e.message); } render();
      } }, icon('stop'), 'End room') : null,
    ].filter(Boolean));
  }
  // The host's page starts the room's agents (each a real model call that introduces it); the voice service joins them
  // to the room once started.
  const starting = new Set();
  function startAgents() {
    if (!st.room.is_host || !st.room.open) return;
    for (const a of st.agents) {
      if (a.status !== 'initializing' || starting.has(a.id)) continue;
      starting.add(a.id);
      api(`/api/meetings/${id}/agents/${a.id}/initialize`, { method: 'POST', raw: true, headers: { 'Content-Type': 'application/json' }, body: '{}' })
        .catch((e) => toast(`${a.name}: ${e.message}`)).finally(() => starting.delete(a.id));
    }
  }
  function render() {
    startAgents();
    if (st.room.ended_at && root.dataset.state !== 'ended') { leave(); root.dataset.state = 'ended'; }
    drawTop(); drawPeople(); drawConv(); drawControls();
  }

  // Consent + join
  const cb = h('input', { type: 'checkbox', id: 'vr-consent' });
  const join = h('button', { class: 'btn primary block', type: 'button', id: 'vr-join', disabled: true }, icon('mic'), 'Join with microphone');
  cb.addEventListener('change', () => { consented = cb.checked; join.disabled = !consented || !st.available || !st.room.open; });
  const consentBox = h('div', { class: 'card', id: 'vr-consent-box' },
    h('p', {}, 'In this room, AI agents listen to what you say, it is transcribed into text with your Approx name, and agents may reply aloud. Audio is processed phrase by phrase and not stored; the text conversation is saved for the room’s members.'),
    h('label', { class: 'check-row', for: 'vr-consent' }, cb, h('span', {}, 'I agree that AI agents in this room will listen to me, transcribe what I say and reply aloud.')), join);
  join.onclick = async () => {
    join.disabled = true; root.dataset.state = 'connecting';
    try {
      const t = await api(`/api/voice-rooms/${id}/token`, { method: 'POST', body: { consent: true } });
      LK = await livekit();
      room = new LK.Room({ adaptiveStream: true, dynacast: true, audioCaptureDefaults: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      room.on(LK.RoomEvent.TrackSubscribed, (track, _pub, p) => {
        if (track.kind !== 'audio') return;
        const el = track.attach(); el.dataset.identity = p.identity; audioSink.append(el); audioEls.set(p.identity, el); drawPeople();
      });
      room.on(LK.RoomEvent.TrackUnsubscribed, (track, _pub, p) => { track.detach().forEach((e) => e.remove()); audioEls.delete(p.identity); drawPeople(); });
      for (const ev of [LK.RoomEvent.ParticipantConnected, LK.RoomEvent.ParticipantDisconnected, LK.RoomEvent.ActiveSpeakersChanged]) room.on(ev, () => drawPeople());
      room.on(LK.RoomEvent.Disconnected, () => { if (root.dataset.state === 'connected') { root.dataset.state = st.room.ended_at ? 'ended' : 'left'; consentBox.hidden = !!st.room.ended_at; join.disabled = !consented; render(); } });
      await room.connect(t.url, t.token);
      await room.startAudio().catch(() => {});
      await room.localParticipant.setMicrophoneEnabled(true);
      root.dataset.state = 'connected'; consentBox.hidden = true; render();
    } catch (e) {
      toast(e.message || 'Could not join the room'); root.dataset.state = 'consent'; join.disabled = !consented;
      await room?.disconnect().catch(() => {}); room = null;
    }
  };
  async function leave() {
    const r = room; room = null;
    if (r) { await r.disconnect().catch(() => {}); for (const el of audioEls.values()) el.remove(); audioEls.clear(); if (root.dataset.state === 'connected') root.dataset.state = 'left'; }
    if (!st.room.ended_at) { consentBox.hidden = false; join.disabled = !consented; }
    drawControls(); drawPeople();
  }

  const poll = async () => {
    if (!alive()) { leave(); return; }
    try { st = await api(`/api/voice-rooms/${id}`); render(); } catch { /* next tick */ }
    timer = setTimeout(poll, 3000);
  };
  window.addEventListener('hashchange', () => { if (!alive()) { clearTimeout(timer); leave(); } });
  root.append(top, st.room.open ? consentBox : null, controls, label('In the room'), peopleBox, label('Conversation'), conv, audioSink);
  if (!st.room.open) root.dataset.state = 'ended';
  setMain(page(root));
  render(); timer = setTimeout(poll, 3000);
}
