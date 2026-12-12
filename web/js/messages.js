// Messages: person-to-person conversations between Approx accounts (server: backend/src/routes/dm.js). Each message
// is sent with its own client_id, so a retry after a network error is stored once. The open conversation asks the server
// for newer messages every 3 seconds while it is on screen (polling, not push); the list refreshes every 10 seconds.
import { api } from './api.js';
import { h, icon, fmtTime } from './ui.js';
import { go, setMain, setHeaderTitle, setHeaderBack } from './app.js';

const page = (...kids) => h('div', { class: 'page st-page dm-page' }, ...kids);
const errBox = (e) => h('div', { class: 'alert error' }, e.message || String(e));
const cid = () => `cid_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
const initial = (s) => (s || '?').trim()[0]?.toUpperCase() || '?';

export async function messagesPage() {
  const here = location.hash; const alive = () => location.hash === here;
  setHeaderTitle('Messages'); setHeaderBack(null);
  const msg = h('div', { class: 'hidden' });
  const email = h('input', { class: 'input grow', type: 'email', id: 'dm-email', placeholder: 'Their Approx account email', autocomplete: 'off', 'aria-label': 'Email of the person to message' });
  const startBtn = h('button', { class: 'btn primary', type: 'submit', id: 'dm-start' }, 'Message');
  const form = h('form', { class: 'dm-new row-gap', novalidate: true, onsubmit: async (e) => {
    e.preventDefault(); if (startBtn.disabled) return;
    msg.className = 'hidden'; startBtn.disabled = true;
    try { const r = await api('/api/dm/conversations', { method: 'POST', body: { email: email.value.trim() } }); go(`#/messages/${r.conversation.id}`); }
    catch (err) { msg.className = 'alert error'; msg.textContent = err.message; }
    finally { startBtn.disabled = false; }
  } }, email, startBtn);
  const list = h('div', { class: 'dm-list', id: 'dm-list' });
  setMain(page(h('p', { class: 'muted small' }, 'Send a message to another person who uses Approx AI.'), form, msg, list));
  const draw = (convs) => list.replaceChildren(...(convs.length ? convs.map((c) => h('a', { class: `dm-row${c.unread ? ' unread' : ''}`, href: `#/messages/${c.id}`, 'data-id': c.id },
    h('span', { class: 'dm-avatar', 'aria-hidden': 'true' }, initial(c.with?.name)),
    h('span', { class: 'grow dm-row-main' }, h('b', {}, c.with?.name || 'Approx user'),
      h('span', { class: 'small muted dm-preview' }, c.last_message ? `${c.last_message.from_me ? 'You: ' : ''}${c.last_message.preview}` : 'No messages yet')),
    h('span', { class: 'dm-meta' }, c.last_message ? h('span', { class: 'small muted' }, fmtTime(c.last_message.created_at)) : null,
      c.unread ? h('span', { class: 'dm-badge', 'aria-label': `${c.unread} unread` }, String(c.unread)) : null)))
    : [h('p', { class: 'muted small', id: 'dm-empty' }, 'No conversations yet.')]));
  const load = async () => { try { const r = await api('/api/dm/conversations'); if (alive()) draw(r.conversations); } catch (e) { if (alive()) list.replaceChildren(errBox(e)); } };
  await load();
  const t = setInterval(() => { if (!alive()) clearInterval(t); else load(); }, 10000);
}

export async function conversationPage(id) {
  const here = location.hash; const alive = () => location.hash === here;
  setHeaderTitle('Messages'); setHeaderBack('#/messages');
  let d;
  try { d = await api(`/api/dm/conversations/${id}/messages`); } catch (e) { setMain(page(errBox(e), h('a', { class: 'btn', href: '#/messages' }, 'Messages'))); return; }
  if (!alive()) return;
  setHeaderTitle(d.conversation.with?.name || 'Messages');
  const thread = h('div', { class: 'dm-thread', id: 'dm-thread', 'aria-live': 'polite' });
  const seen = new Map();   // id → message, so a polled copy never duplicates one already shown
  const pending = new Map();   // client_id → { content, failed }
  let last = d.now;
  const bubble = (m, state) => h('div', { class: `dm-msg ${m.from_me ? 'mine' : 'theirs'}${state ? ` ${state}` : ''}`, 'data-id': m.id || '', 'data-client-id': m.client_id || '' },
    h('div', { class: 'dm-text' }, m.content),
    h('div', { class: 'dm-time small muted' }, state === 'sending' ? 'Sending…' : state === 'failed'
      ? h('button', { class: 'linkish dm-retry', type: 'button', onclick: () => send(m.content, m.client_id) }, 'Not sent · Retry') : fmtTime(m.created_at)));
  const draw = () => {
    const atBottom = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 80;
    const sent = [...seen.values()].sort((a, b) => a.created_at - b.created_at || (a.id < b.id ? -1 : 1));
    const kids = sent.map((m) => bubble(m));
    for (const [k, p] of pending) kids.push(bubble({ from_me: true, content: p.content, client_id: k }, p.failed ? 'failed' : 'sending'));
    thread.replaceChildren(...(kids.length ? kids : [h('p', { class: 'muted small', id: 'dm-thread-empty' }, `Say hello to ${d.conversation.with?.name || 'them'}.`)]));
    if (atBottom || !thread.dataset.ready) { thread.scrollTop = thread.scrollHeight; thread.dataset.ready = '1'; }
  };
  const add = (list) => { for (const m of list) { seen.set(m.id, m); pending.delete(m.client_id); } };
  add(d.messages);
  const box = h('textarea', { class: 'input dm-input', id: 'dm-input', rows: '1', maxlength: '4000', placeholder: 'Write a message', 'aria-label': 'Message' });
  async function send(content, clientId = cid()) {
    pending.set(clientId, { content, failed: false }); draw(); thread.scrollTop = thread.scrollHeight;
    try { const r = await api(`/api/dm/conversations/${id}/messages`, { method: 'POST', body: { content, client_id: clientId } }); add([r.message]); }
    catch { if (pending.has(clientId)) pending.get(clientId).failed = true; }
    draw();
  }
  const submit = () => { const v = box.value.trim(); if (!v) return; box.value = ''; send(v); box.focus(); };
  box.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); } });
  const sendBtn = h('button', { class: 'btn primary dm-send', type: 'button', id: 'dm-send', 'aria-label': 'Send', onclick: submit }, icon('send'));
  const who = d.conversation.with;
  setMain(page(h('div', { class: 'dm-head small muted' }, who ? `${who.name} · ${who.email}` : ''), thread, h('div', { class: 'dm-composer' }, box, sendBtn)));
  draw();
  const poll = async () => {
    if (!alive()) return;
    try { const r = await api(`/api/dm/conversations/${id}/messages?after=${last}`); last = Math.max(last, r.now - 2000); if (r.messages.length) { add(r.messages); draw(); } }
    catch { /* offline: try again on the next tick */ }
    setTimeout(poll, 3000);
  };
  setTimeout(poll, 3000);
  box.focus();
}
