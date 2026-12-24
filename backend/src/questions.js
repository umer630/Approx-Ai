// Interactive Questions & Hand Raise (Dec 2026).
//
// 1. AI questions: when the app can show a question card (web sends ask_cards: true), the model is told it may end a
//    reply with ONE clarifying question as an <approx-question>{json}</approx-question> block. The server takes the
//    block out of the saved reply, validates it, stores it in chat_questions (kind 'ai', status 'pending') and sends it
//    to the app as a `question` event. The person's choice (options, own words, or Skip) is turned into a normal user
//    message by POST /api/chats/:id/questions/:qid/answer, so the model continues with the answer as conversation context.
// 2. Hand Raise: the person raises a question from the composer (POST /api/chats/:id/hand-raise). It is stored
//    (kind 'hand') with a visible status: raised → answered, or pending when the answer was interrupted.
// Every row is the person's own (user_id + chat_id checked on every read and write) and is deleted with the chat.
import { HttpError } from './http.js';

export const QUESTION_PROTOCOL = `ASK_QUESTION_PROTOCOL
Interactive question cards: if you genuinely cannot give a good answer without one decision from the user (for example
which of several directions to take), you may end your reply with exactly ONE clarifying question in this form, after any
short text you want to write first:
<approx-question>{"question":"What would you like me to focus on?","options":["Design and UI","Backend development","Performance and optimization","Security and testing"],"multi":false,"optional":true}</approx-question>
Rules: 2 to 4 short, distinct options written for THIS question; "multi": true only when several options can sensibly be
chosen together; "optional": true when you could reasonably continue without an answer. The app adds a "Write your own
answer" choice itself, so never include one. Ask only when it really helps; never ask a question you can answer yourself,
and never put anything after the block.`;

const BLOCK = /<approx-question>([\s\S]*?)<\/approx-question>\s*$/;
const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/** Take a question block off the end of a model reply. Returns { text, question|null }; an invalid block is just removed. */
export function extractQuestion(text) {
  const m = BLOCK.exec(String(text || ''));
  if (!m) return { text, question: null };
  const clean = text.slice(0, m.index).trimEnd();
  let q = null;
  try {
    const j = JSON.parse(m[1]);
    const question = clip(j.question, 300);
    const seen = new Set();
    const options = (Array.isArray(j.options) ? j.options : []).map((o) => clip(o, 120))
      .filter((o) => o && !/^write (my|your) own/i.test(o) && !seen.has(o.toLowerCase()) && seen.add(o.toLowerCase())).slice(0, 4);
    if (question.length >= 3 && options.length >= 2) q = { question, options, multi: j.multi === true, optional: j.optional !== false };
  } catch { /* not JSON: dropped */ }
  return { text: clean || (q ? q.question : text), question: q };
}

/** The user message that carries an answer back to the model (what the model reads as conversation context). */
export function answerText(q, { selected = [], custom = '', skip = false }) {
  if (skip) return `I'd rather skip your question "${q.question}". Please continue with your best judgement.`;
  const picked = selected.map((i) => q.options[i]);
  const parts = [];
  if (picked.length) parts.push(picked.join('; '));
  if (custom) parts.push(picked.length ? `In my own words: ${custom}` : custom);
  return `Answer to your question "${q.question}": ${parts.join('. ')}`;
}

/** Validate an answer body against the stored question. */
export function readAnswer(q, b) {
  const skip = b.skip === true;
  if (skip) {
    if (!q.optional) throw new HttpError(400, 'answer_required', 'This question needs an answer.');
    return { selected: [], custom: '', skip: true };
  }
  const raw = Array.isArray(b.selected) ? b.selected : [];
  if (!raw.every((i) => Number.isInteger(i) && i >= 0 && i < q.options.length)) throw new HttpError(400, 'bad_option', 'Choose one of the listed options.');
  const selected = [...new Set(raw)];
  if (!q.multi && selected.length > 1) throw new HttpError(400, 'single_choice', 'Choose only one option for this question.');
  const custom = typeof b.custom === 'string' ? b.custom.trim().slice(0, 2000) : '';
  if (!selected.length && !custom) throw new HttpError(400, 'answer_required', 'Choose an option or write your own answer.');
  return { selected, custom, skip: false };
}

export function questionView(r) {
  return { id: r.id, chat_id: r.chat_id, kind: r.kind, message_id: r.message_id, question: r.question, options: JSON.parse(r.options || '[]'),
    multi: !!r.multi, optional: !!r.optional, status: r.status, answer: r.answer ? JSON.parse(r.answer) : null,
    answer_message_id: r.answer_message_id || null, created_at: r.created_at, answered_at: r.answered_at || null };
}
