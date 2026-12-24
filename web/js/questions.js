// Interactive question cards and Hand Raise (backend: backend/src/questions.js, routes in routes/chat.js).
// A card slides up inside the conversation (never over it): the AI's question, its 2–4 suggested answers, "Write your
// own answer", Skip when the question is optional, and Continue. The answer is sent to the model as the next message.
import { h, icon } from './ui.js';

const STATUS = { raised: 'Raised', pending: 'Pending', answered: 'Answered' };

/** The text the person's answer is sent as (shown as their message; the server builds the same text for the model). */
export function answerLabel(q, a) {
  if (a.skip) return `I'd rather skip your question "${q.question}". Please continue with your best judgement.`;
  const picked = (a.selected || []).map((i) => q.options[i]);
  const parts = [];
  if (picked.length) parts.push(picked.join('; '));
  if (a.custom) parts.push(picked.length ? `In my own words: ${a.custom}` : a.custom);
  return `Answer to your question "${q.question}": ${parts.join('. ')}`;
}

function summary(q) {
  const a = q.answer;
  const text = q.status === 'skipped' ? 'Skipped' : q.status === 'dismissed' ? 'Answered in the chat'
    : [...(a?.selected || []).map((i) => q.options[i]), a?.custom].filter(Boolean).join(' · ');
  return h('div', { class: 'q-summary' }, icon(q.status === 'skipped' ? 'close' : 'check'), h('span', { class: 'q-summary-text' }, text));
}

/**
 * The card for one AI question. `onSubmit({ selected, custom, skip })` sends the answer; while `busy()` is true
 * (a reply is streaming) Continue waits.
 */
export function questionCard(q, { onSubmit, busy = () => false }) {
  const el = h('div', { class: `q-card ${q.status === 'pending' ? 'open' : 'closed'}`, role: 'group', 'aria-label': `Question: ${q.question}`, 'data-qid': q.id });
  const head = h('div', { class: 'q-head' }, h('span', { class: 'q-ic', 'aria-hidden': 'true' }, icon('spark')),
    h('span', { class: 'q-kicker' }, q.multi ? 'Choose one or more' : 'Choose one'), q.optional ? h('span', { class: 'q-opt' }, 'Optional') : null);
  const title = h('p', { class: 'q-title' }, q.question);
  if (q.status !== 'pending') { el.append(head, title, summary(q)); el.querySelector('.q-kicker').textContent = 'Your answer'; return el; }
  const picked = new Set();
  let own = false;
  const ownBox = h('textarea', { class: 'input q-own-box', rows: '2', maxlength: '2000', placeholder: 'Write your own answer', 'aria-label': 'Your own answer', hidden: true });
  const cont = h('button', { class: 'btn primary q-continue', type: 'button', disabled: true }, 'Continue', icon('send'));
  const role = q.multi ? 'checkbox' : 'radio';
  const opts = q.options.map((o, i) => h('button', { class: 'q-opt-btn', type: 'button', role, 'aria-checked': 'false', 'data-i': String(i) },
    h('span', { class: 'q-num', 'aria-hidden': 'true' }, String(i + 1)), h('span', { class: 'q-opt-text' }, o), h('span', { class: 'q-tick', 'aria-hidden': 'true' }, icon('check'))));
  const ownBtn = h('button', { class: 'q-opt-btn q-own', type: 'button', role, 'aria-checked': 'false' },
    h('span', { class: 'q-num', 'aria-hidden': 'true' }, icon('edit')), h('span', { class: 'q-opt-text' }, 'Write your own answer'), h('span', { class: 'q-tick', 'aria-hidden': 'true' }, icon('check')));
  const sync = () => {
    opts.forEach((b, i) => b.setAttribute('aria-checked', String(picked.has(i))));
    ownBtn.setAttribute('aria-checked', String(own)); ownBox.hidden = !own;
    cont.disabled = !picked.size && !(own && ownBox.value.trim());
  };
  opts.forEach((b, i) => b.addEventListener('click', () => {
    if (q.multi) { if (picked.has(i)) picked.delete(i); else picked.add(i); }
    else { picked.clear(); picked.add(i); own = false; }
    sync();
  }));
  ownBtn.addEventListener('click', () => { own = !own; if (own && !q.multi) picked.clear(); sync(); if (own) ownBox.focus(); });
  ownBox.addEventListener('input', sync);
  ownBox.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !cont.disabled) cont.click(); });
  const submit = (a) => {
    if (busy()) return;
    el.classList.add('sent'); el.querySelectorAll('button, textarea').forEach((x) => { x.disabled = true; });
    onSubmit(a);
  };
  cont.addEventListener('click', () => submit({ selected: [...picked].sort((a, b) => a - b), custom: own ? ownBox.value.trim() : '', skip: false }));
  const skip = q.optional ? h('button', { class: 'btn ghost q-skip', type: 'button', onclick: () => submit({ selected: [], custom: '', skip: true }) }, 'Skip') : null;
  el.append(head, title, h('div', { class: 'q-opts', role: q.multi ? 'group' : 'radiogroup', 'aria-label': 'Suggested answers' }, ...opts, ownBtn), ownBox,
    h('div', { class: 'q-foot' }, skip, h('span', { class: 'grow' }), cont));
  return el;
}

/** Status pill on a raised question (Raised / Pending / Answered). */
export function handBadge(status) {
  return h('span', { class: `hand-badge s-${status}`, role: 'status' }, icon('hand'), h('span', {}, `Hand raised · ${STATUS[status] || STATUS.raised}`));
}

/** Small panel above the composer to raise a question. `onRaise(text)` sends it. */
export function handRaisePanel(anchor, onRaise) {
  document.querySelector('.hand-panel')?.remove();
  const ta = h('textarea', { class: 'input', rows: '2', maxlength: '4000', placeholder: 'What would you like to ask?', 'aria-label': 'Your raised question' });
  const go = h('button', { class: 'btn primary', type: 'button', disabled: true }, icon('hand'), 'Raise question');
  const close = () => panel.remove();
  const panel = h('div', { class: 'hand-panel', role: 'dialog', 'aria-label': 'Raise a question' },
    h('div', { class: 'hand-head' }, h('span', { class: 'q-ic', 'aria-hidden': 'true' }, icon('hand')), h('strong', { class: 'grow' }, 'Raise your hand'),
      h('button', { class: 'icon-btn sm', type: 'button', 'aria-label': 'Close', onclick: close }, icon('close'))),
    h('p', { class: 'small muted' }, 'Your question is marked in the chat, and its status shows until Approx answers it.'),
    ta, h('div', { class: 'q-foot' }, h('span', { class: 'grow' }), go));
  ta.addEventListener('input', () => { go.disabled = ta.value.trim().length < 2; });
  ta.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !go.disabled) go.click(); });
  go.addEventListener('click', () => { const t = ta.value.trim(); close(); onRaise(t); });
  anchor.prepend(panel);
  ta.focus();
  return panel;
}

export const HAND_PREFIX = '[Hand raised] ';
