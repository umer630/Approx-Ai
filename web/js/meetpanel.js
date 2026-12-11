// Multi-agent meeting panel (Plan C): several Approx agents take part in one meeting conversation inside this tab,
// and — with the host's explicit consent — the audio bridge lets them hear the host (and a shared Google Meet tab) and
// answer aloud in their own voices. Everything shown comes from /api/meetings/:id/panel; nothing here is simulated.
// Agents are not Google Meet participants unless the owner asks the Approx Meet agent to join (Plan B, below); the panel
// shows "joined Google Meet" only while that agent keeps reporting it is in the call.
import { api } from './api.js';
import { h, icon, toast, sheet, confirmDialog, fmtTime } from './ui.js';
import { createBridge } from './meetbridge.js';

const STATUS = { initializing: 'Starting', ready: 'Ready', listening: 'Listening', thinking: 'Thinking', speaking: 'Replying', idle: 'Idle', error: 'Error', unavailable: 'Unavailable' };
// Long requests (model replies take up to ~48 s on the server) use the 120 s raw path of api().
const post = (path, body) => api(path, { method: 'POST', raw: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });

/**
 * Builds the panel. opts: id (meeting id), alive() (false once the person navigated away), onMeeting(meeting),
 * media (injectable for tests). Returns the root element.
 */
export function createMeetingPanel({ id, alive = () => true, onMeeting = () => {}, media } = {}) {
  const root = h('div', { class: 'mp', id: 'meeting-panel' });
  let st = null; let busy = false; let to = ''; let consent = false; let bridgeInfo = null; let timer = null;
  const base = `/api/meetings/${id}`;

  const bridge = createBridge({
    media,
    send: async (source, bytes) => {
      const r = await api(`${base}/heard`, { method: 'POST', raw: true, body: bytes, headers: { 'Content-Type': 'audio/wav', 'x-approx-source': source } });
      apply(r);
      return r;
    },
    speech: (mid) => api(`${base}/messages/${mid}/speech`),
    onState: (info) => { bridgeInfo = info; root.dataset.bridge = info.status; root.dataset.call = info.listening.call ? 'on' : 'off';
      root.dataset.heard = String(info.heard); root.dataset.played = String(info.played); root.dataset.interrupted = String(info.interrupted); renderBridge(); },
  });

  // Each newly added agent is started on its own (a real model call that introduces it); one failing doesn't block the rest.
  const starting = new Set();
  function startAgents() {
    if (!st || st.meeting.ended_at) return;
    for (const a of st.agents) {
      if (a.removed || a.initialized_at || a.status !== 'initializing' || starting.has(a.id)) continue;
      starting.add(a.id);
      post(`${base}/agents/${a.id}/initialize`).then(apply, (e) => toast(`${a.name}: ${e.message}`)).finally(() => starting.delete(a.id));
    }
  }
  function apply(r) {
    if (!r?.meeting) return;
    st = r; onMeeting(r.meeting); startAgents();
    if (bridge.running) bridge.update(r.messages);
    if (r.meeting.ended_at && bridge.running) bridge.stop();
    render();
  }
  async function load() {
    try { const r = await api(`${base}/panel`); mount(); apply(r); }
    catch (e) { root.replaceChildren(h('div', { class: 'alert error' }, e.message || String(e))); }
  }
  // Poll while the page is open: faster while agents are still answering or the bridge is live.
  function schedule() {
    clearTimeout(timer);
    if (!alive()) { bridge.stop(); return; }
    const fast = st?.pending || ['requested', 'joining', 'waiting_admission', 'in_call'].includes(st?.bot?.status) || st?.agents?.some((a) => ['initializing', 'thinking', 'speaking'].includes(a.status)) || bridge.running;
    timer = setTimeout(async () => {
      if (!alive()) { bridge.stop(); return; }
      if (!busy) { try { apply(st?.pending ? await post(`${base}/process`) : await api(`${base}/panel`)); } catch { /* next tick */ } }
      schedule();
    }, fast ? 2500 : 8000);
  }
  const guard = async (fn) => { if (busy) return; busy = true; try { apply(await fn()); } catch (e) { toast(e.message); } finally { busy = false; render(); } };

  // ------------------------------------------------------------------ agents
  const cap = (c, key, labelText) => h('li', { class: `mp-cap ${c.ok ? 'ok' : 'no'}`, 'data-cap': key, title: c.note }, icon(c.ok ? 'check' : 'close'), h('span', {}, labelText));
  function agentCard(a) {
    const ended = !!st.meeting.ended_at;
    const btn = (ic, t, fn, cls = '') => h('button', { class: `btn small ${cls}`, type: 'button', disabled: ended || busy, onclick: () => guard(fn) }, icon(ic), t);
    return h('div', { class: `mp-agent s-${a.status}${a.muted ? ' muted' : ''}`, 'data-agent': a.agent_id, 'data-status': a.status },
      h('div', { class: 'mp-agent-head' }, h('span', { class: 'ag-icon', 'aria-hidden': 'true' }, icon(a.icon || 'bot')),
        h('div', { class: 'grow' }, h('div', { class: 'mp-name' }, a.name), h('div', { class: 'small muted' }, a.role || ''),
          a.voice ? h('div', { class: 'small muted mp-voice' }, icon('speaker'), ` Voice: ${a.voice}`) : null),
        h('span', { class: `ag-status s-${a.status}` }, a.muted ? 'Muted' : STATUS[a.status] || a.status)),
      a.activity ? h('div', { class: 'small mp-activity' }, a.activity) : null,
      a.error ? h('div', { class: 'alert warn small' }, a.error) : null,
      h('ul', { class: 'mp-caps' }, cap(a.capabilities.initialized, 'initialized', 'Started'), cap(a.capabilities.side_panel, 'side_panel', 'In this panel'),
        cap(a.capabilities.live_audio, 'live_audio', 'Hears live audio'), cap(a.capabilities.joined_google_meet, 'joined_google_meet', 'Joined Google Meet')),
      a.removed ? null : h('div', { class: 'row-gap mp-agent-actions' },
        a.status === 'error' ? btn('refresh', 'Reconnect', () => post(`${base}/agents/${a.id}/initialize`)) : null,
        btn(a.muted ? 'speaker' : 'pause', a.muted ? 'Unmute' : 'Mute', () => api(`${base}/agents/${a.id}`, { method: 'PATCH', body: { muted: !a.muted } })),
        btn('lock', 'Ask privately', async () => { to = a.agent_id; render(); input.focus(); return st; }),
        btn('close', 'Remove', async () => {
          if (!await confirmDialog(`Remove ${a.name}?`, `${a.name} leaves this meeting panel. Its earlier replies stay in the conversation.`, 'Remove', true)) return st;
          return api(`${base}/agents/${a.id}`, { method: 'DELETE' });
        }, 'danger')));
  }

  function addSheet() {
    sheet('Add agents', (s, close) => {
      const picked = new Set();
      const go2 = h('button', { class: 'btn primary block', type: 'button', id: 'mp-add-go', disabled: true }, 'Add');
      const opts = st.can_add.map((c) => {
        const ok = !c.reason;
        const o = h('div', { class: `mp-opt${ok ? '' : ' off'}`, role: 'checkbox', tabindex: ok ? '0' : '-1', 'aria-checked': 'false', 'aria-disabled': ok ? 'false' : 'true', 'data-agent': c.id },
          h('span', { class: 'mp-check' }, icon('check')), h('span', { class: 'grow' }, c.name, c.reason ? h('span', { class: 'small muted' }, ` · ${c.reason}`) : null));
        const toggle = () => { if (!ok) return; picked.has(c.id) ? picked.delete(c.id) : picked.add(c.id); o.setAttribute('aria-checked', String(picked.has(c.id))); o.classList.toggle('on', picked.has(c.id)); go2.disabled = !picked.size; };
        o.addEventListener('click', toggle); o.addEventListener('keydown', (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); toggle(); } });
        return o;
      });
      go2.onclick = () => { close(); guard(() => api(`${base}/agents`, { method: 'POST', body: { agent_ids: [...picked] } })); };
      s.append(opts.length ? h('div', { class: 'mp-opts' }, opts) : h('p', { class: 'muted' }, 'All your agents are already in this meeting.'),
        h('p', { class: 'small muted' }, 'Only prepared agents that are allowed in meetings can be added (Agents → Permissions → Meetings).'), go2);
    });
  }

  // ------------------------------------------------------------------ conversation
  const nameOf = (aid) => st.agents.find((a) => a.agent_id === aid)?.name || 'Agent';
  function bubble(m) {
    if (m.kind === 'system') return h('div', { class: 'mp-msg system', 'data-id': m.id }, m.content);
    const heard = m.kind === 'user' && (m.source === 'mic' || m.source === 'call' || m.source === 'meet_caption');
    const who = m.kind === 'agent' ? m.agent_name : heard ? m.speaker_name : 'You';
    const priv = m.to_agent_id ? h('span', { class: 'mp-private' }, icon('lock'), m.kind === 'agent' ? ' Private reply' : ` Private to ${nameOf(m.to_agent_id)}`) : null;
    return h('div', { class: `mp-msg ${m.kind}${heard ? ' heard' : ''}${m.to_agent_id ? ' private' : ''}`, 'data-id': m.id, 'data-source': m.source || 'typed', 'data-agent': m.agent_id || '' },
      h('div', { class: 'mp-who' }, heard ? icon(m.source === 'meet_caption' ? 'meet' : 'mic') : null, h('b', {}, who), m.source === 'meet_caption' ? h('span', { class: 'small muted' }, ' (Meet caption)') : null, priv, h('span', { class: 'small muted' }, ` · ${fmtTime(m.created_at)}`)),
      h('div', { class: 'mp-text' }, m.content));
  }

  // ------------------------------------------------------------------ composer
  const input = h('textarea', { class: 'input', rows: '2', id: 'mp-input', placeholder: 'Message the meeting — name an agent, or say “everyone”', 'aria-label': 'Message', maxlength: '4000' });
  const toSel = h('select', { class: 'input', id: 'mp-to', 'aria-label': 'Send to' });
  toSel.addEventListener('change', () => { to = toSel.value; });
  const sendBtn = h('button', { class: 'btn primary', type: 'button', id: 'mp-send' }, icon('send'), 'Send');
  const send = () => {
    const content = input.value.trim(); if (!content) return;
    const body = { content, to_agent_id: to || undefined };
    input.value = '';
    guard(() => post(`${base}/messages`, body)).then(() => { if (!input.value) input.focus(); });
  };
  sendBtn.onclick = send;
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });

  // ------------------------------------------------------------------ audio bridge
  const bridgeBox = h('div', { class: 'card mp-bridge', id: 'mp-bridge' });
  function renderBridge() {
    if (!st) return;
    const b = st.bridge; const info = bridgeInfo || bridge.info(); const ended = !!st.meeting.ended_at;
    if (!b.available) {
      bridgeBox.replaceChildren(h('div', { class: 'mp-bridge-head' }, icon('mic'), h('b', {}, 'Voice (audio bridge)')),
        h('p', { class: 'small muted' }, 'Voice is not available on this server right now (speech recognition or agent voices are not configured). Typing in the panel still works.'));
      return;
    }
    const cb = h('input', { type: 'checkbox', id: 'mp-consent', checked: consent, disabled: bridge.running || ended });
    cb.addEventListener('change', () => { consent = cb.checked; renderBridge(); });
    const b2 = (idAttr, ic, t, fn, cls = '', dis = false) => h('button', { class: `btn ${cls}`, type: 'button', id: idAttr, disabled: dis, onclick: async () => {
      try { await fn(); } catch (e) { toast(e.message); } renderBridge();
    } }, icon(ic), t);
    const running = bridge.running;
    bridgeBox.replaceChildren(...[
      h('div', { class: 'mp-bridge-head' }, icon('mic'), h('b', {}, 'Voice (audio bridge)'),
        h('span', { class: `ag-status ${running ? 's-listening' : 's-idle'}`, id: 'mp-bridge-status' }, running ? (info.speaking ? `${info.speaking} is speaking` : 'Listening') : 'Off')),
      h('p', { class: 'small muted' }, 'Agents can hear you through this tab’s microphone and answer aloud in their own voices. To let people in Google Meet hear them, present this tab in Meet with “Also share tab audio”. You can also share the Meet tab’s audio here so agents hear the call — those speakers are shown as Unknown Participant. Agents answer only when named, or when someone says “everyone”.'),
      h('p', { class: 'small muted' }, 'Audio is sent phrase by phrase for transcription and is not stored; the text appears in the conversation below. Agents do not join the Google Meet call.'),
      running ? null : h('label', { class: 'check-row', for: 'mp-consent' }, cb, h('span', {}, 'Everyone in this meeting has been told that AI agents will listen, transcribe and reply aloud, and agreed.')),
      running ? null : h('div', { class: 'row-gap' },
        b2('mp-bridge-start', 'mic', 'Start voice', () => bridge.start({ messages: st.messages }), 'primary', !consent || ended),
        b2('mp-bridge-start-call', 'meet', 'Start voice + hear the Meet tab', () => bridge.start({ withCall: true, messages: st.messages }), '', !consent || ended)),
      running ? h('div', { class: 'row-gap' },
        info.listening.call ? null : b2('mp-bridge-call', 'meet', 'Also hear the Meet tab', () => bridge.addCall()),
        b2('mp-bridge-hush', 'pause', 'Stop speaking', () => bridge.stopSpeaking(), '', !info.speaking),
        b2('mp-bridge-stop', 'stop', 'Stop voice', () => bridge.stop(), 'danger')) : null,
      running ? h('div', { class: 'small muted', id: 'mp-bridge-meta' }, `Microphone on${info.listening.call ? ' · Meet tab audio on' : ''} · ${info.heard} phrases heard · ${info.played} replies spoken${info.interrupted ? ` · ${info.interrupted} interrupted` : ''}`) : null,
      info.error ? h('div', { class: 'alert warn small', id: 'mp-bridge-error' }, info.error) : null,
    ].filter(Boolean));
  }

  // ------------------------------------------------------------------ Approx Meet agent (Plan B)
  const BOT_STATUS = { off: 'Not in the call', requested: 'Joining soon', joining: 'Joining', waiting_admission: 'Waiting for the host to admit it', in_call: 'In the call',
    leave_requested: 'Leaving', left: 'Left the call', failed: 'Could not join', not_responding: 'Not responding' };
  let botConsent = false;
  const botBox = h('div', { class: 'card mp-bot', id: 'mp-bot' });
  function renderBot() {
    const b = st?.bot; if (!b) { botBox.hidden = true; return; }
    const ended = !!st.meeting.ended_at;
    botBox.dataset.status = b.status; botBox.dataset.inCall = b.in_call ? '1' : '0';
    const head = h('div', { class: 'mp-bridge-head' }, icon('meet'), h('b', {}, 'Approx Meet agent'),
      h('span', { class: `ag-status ${b.in_call ? 's-listening' : 's-idle'}`, id: 'mp-bot-status' }, BOT_STATUS[b.status] || b.status));
    if (!b.available) { botBox.replaceChildren(head, h('p', { class: 'small muted', id: 'mp-bot-note' }, b.note)); return; }
    const active = ['requested', 'joining', 'waiting_admission', 'in_call', 'not_responding'].includes(b.status);
    const cb = h('input', { type: 'checkbox', id: 'mp-bot-consent', checked: botConsent, disabled: ended });
    cb.addEventListener('change', () => { botConsent = cb.checked; renderBot(); });
    const act = (action) => guard(async () => { await post(`${base}/bot`, { action, consent: action === 'join' ? botConsent : undefined }); return api(`${base}/panel`); });
    botBox.replaceChildren(...[head,
      h('p', { class: 'small muted' }, `Brings your agents into the Google Meet call as one visible participant named “${b.name}”. The host must admit it. It turns on Meet’s live captions, sends what people say to your agents (speaker names as Meet shows them), and posts their replies in the Meet chat. It does not speak aloud in Meet.`),
      h('p', { class: 'small muted' }, `On joining it posts: “${b.disclosure}”`),
      b.error ? h('div', { class: 'alert warn small', id: 'mp-bot-error' }, b.error) : null,
      active || ended ? null : h('label', { class: 'check-row', for: 'mp-bot-consent' }, cb, h('span', {}, 'I will tell everyone in the call that an AI participant is reading the captions and replying, and I agree to it joining.')),
      ended ? null : h('div', { class: 'row-gap' }, active
        ? h('button', { class: 'btn danger', type: 'button', id: 'mp-bot-leave', onclick: () => act('leave') }, icon('stop'), 'Remove from the call')
        : h('button', { class: 'btn primary', type: 'button', id: 'mp-bot-join', disabled: !botConsent, onclick: () => act('join') }, icon('meet'), 'Join the Google Meet call')),
    ].filter(Boolean));
  }

  // ------------------------------------------------------------------ render
  const conv = h('div', { class: 'mp-conv', id: 'mp-conv', 'aria-live': 'polite' });
  function render() {
    if (!st) return;
    const m = st.meeting; const ended = !!m.ended_at;
    const live = st.agents.filter((a) => !a.removed);
    const atBottom = conv.scrollHeight - conv.scrollTop - conv.clientHeight < 60;
    conv.replaceChildren(...(st.messages.length ? st.messages.map(bubble) : [h('p', { class: 'muted small' }, 'No messages yet. Ask a question — name an agent to choose who answers.')]));
    if (atBottom || !conv.dataset.init) { conv.scrollTop = conv.scrollHeight; conv.dataset.init = '1'; }
    toSel.replaceChildren(h('option', { value: '' }, 'Everyone (shared)'), ...live.map((a) => h('option', { value: a.agent_id }, `Only ${a.name} (private)`)));
    if (!live.some((a) => a.agent_id === to)) to = '';
    toSel.value = to;
    [input, toSel, sendBtn].forEach((el) => { el.disabled = ended; });
    sendBtn.classList.toggle('loading', busy);
    root.dataset.pending = st.pending ? '1' : '0';
    renderBridge(); renderBot();
    top.replaceChildren(...[
      h('div', { class: 'alert info small', id: 'mp-limits' }, icon('info'), ' ', st.limits.joined_google_meet),
      ended ? h('div', { class: 'alert', id: 'mp-ended' }, `This meeting ended ${fmtTime(m.ended_at)}. The conversation is saved.`) : null,
      m.notes ? h('div', { class: 'card mp-notes', id: 'mp-notes' }, h('b', {}, 'Meeting notes'), h('div', { class: 'mp-text' }, m.notes)) : null,
    ].filter(Boolean));
    agentsLabel.textContent = `Agents (${live.length})`;
    agentsBox.replaceChildren(...live.map(agentCard));
    addBtn.hidden = ended || live.length >= 8;
    bridgeBox.hidden = ended; botBox.hidden = !st.bot; composer.hidden = ended; endBtn.hidden = ended;
    thinking.hidden = !st.pending;
  }
  const top = h('div', { class: 'mp-top' });
  const agentsLabel = h('div', { class: 'st-label' }, 'Agents');
  const agentsBox = h('div', { class: 'mp-agents' });
  const addBtn = h('button', { class: 'btn block', type: 'button', id: 'mp-add', onclick: () => addSheet() }, icon('plus'), 'Add agents');
  const thinking = h('span', { class: 'small muted', id: 'mp-thinking', hidden: true }, 'Agents are answering…');
  const composer = h('div', { class: 'card mp-composer' }, h('div', { class: 'row-gap' }, toSel), input, h('div', { class: 'row-gap' }, sendBtn, thinking));
  const endBtn = h('button', { class: 'btn danger block', type: 'button', id: 'mp-end', onclick: async () => {
    if (!await confirmDialog('End this meeting?', 'Agents stop answering, voice stops, and notes are written from the conversation.', 'End meeting', true)) return;
    bridge.stop(); toast('Ending the meeting and writing notes…');
    guard(() => post(`${base}/end`));
  } }, icon('stop'), 'End meeting');
  root.append(h('div', { class: 'skeleton line' }));
  const mount = () => root.replaceChildren(top, agentsLabel, agentsBox, addBtn, botBox, bridgeBox, h('div', { class: 'st-label' }, 'Conversation'), conv, composer, endBtn);

  load().then(schedule);
  return root;
}
