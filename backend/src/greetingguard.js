// PERMANENT PRODUCT REQUIREMENT — neutral greetings only.
// Approx AI never greets (or signs off) with a religious, cultural, ethnic or identity-based phrase — not in the UI, and
// not in anything a model writes. Allowed greetings: Hello, Good morning, Good afternoon, Good evening, Welcome back.
// This module is the server-side guard applied to EVERY model output (providers/index.js → streamCompletion): an opening
// greeting such as "Assalam o Alaikum" or "Peace be upon you" is replaced with "Hello", and a closing line that is only a
// farewell such as "Allah Hafiz" is replaced with "Goodbye" — whatever the model was trained on or the user wrote.
// Text that merely discusses such a phrase (e.g. explaining what it means) is left alone: only the reply's own opening
// and closing are changed. Tests: backend/test/greetingguard.test.js and web/test/greeting.test.mjs.

const OPEN = [
  'peace be upon you(?: all)?', 'peace be with you', 'peace and blessings(?: be upon you)?',
  'a?s+[-‐ ]?s?al+a+m+u?[-‐ ]?(?:o|u|ul|-o-|-u-)?[-‐ ]?a?l[ae]y?[ik]+u?m+(?:[ ,]+(?:wa|o)?[-‐ ]?ra?h?mat?u?l+ah(?:i)?(?:[ ,]+(?:wa|o)?[-‐ ]?barakat?u?h?u?)?)?',
  'wa?[-‐ ]?(?:alaikum|alaykum|alaikom)(?:[-‐ ]?(?:us|as|al)?[-‐ ]?sal+a+m+)?', 'a\\.?o\\.?a\\.?', 'as+alam', 'sal+a+m+(?: (?:ji|bhai|dear|friend))?',
  'salam alaikum', 'salamat', 'adaab(?: arz hai)?', 'namaste', 'namaskar(?:am)?', 'sat sri akal', 'jai shri (?:ram|krishna)', 'radhe radhe', 'ram ram',
  'shalom(?: aleichem)?', 'god bless(?: you)?', 'blessings(?: to you)?', 'bismillah(?:ir[-‐ ]?rahmanir[-‐ ]?rahim)?', 'in the name of (?:god|allah)[^.!?\\n]{0,60}',
  '(?:happy |blessed )?(?:eid|ramadan|ramzan|diwali|christmas|hanukkah|holi|vaisakhi) mubarak', 'eid mubarak', 'ramadan kareem', 'jumm?ah? mubarak', 'merry christmas', 'happy diwali',
];
// Arabic-script (Urdu / Arabic / Persian) openings: السلام علیکم / وعلیکم السلام / سلام / آداب / بسم اللہ …
const OPEN_ARABIC = '(?:و ?عل[یي][کك]م ?ال?سلام|ال?سَّ?لا?َ?مُ? ?عَ?لَ?[یي]ْ?كُ?مْ?|ال?سلام ?علیکم|ال?سلام ?عليكم|و ?عل[یي]ک?كم ?ال?سلام|السلام|سلام|آداب|بسم ?الله[^\\n.!؟]{0,40}|بسم ?اللہ[^\\n.!؟]{0,40})(?:[ ،,]*(?:و ?رحمة ?الله|و ?رحمۃ ?اللہ)[^\\n.!؟]{0,20})?';
// A greeting is replaced only when used AS a greeting: followed by punctuation, a line end, or a name/form of address
// ("Assalam o Alaikum Ali!" → "Hello Ali!"). "Assalam o Alaikum means …" (an explanation) is left as it is.
const ADDRESS = "(?:\\s+[\\p{L}'’-]+)";
const ADDRESS_WORD = /^(?:\p{Lu}[\p{L}'’-]*|dear|friend|friends|everyone|everybody|all|ji|bhai|behan|sahab|sahib|sir|madam|bro|dost|doston|yaar|sab|sabko|janab)$/u;   // checked case-sensitively
const OPENING = new RegExp(`^(\\s*(?:\\*\\*|__)?)(?:${OPEN.join('|')}|${OPEN_ARABIC})(${ADDRESS}{0,3})(\\s*(?:\\*\\*|__)?\\s*(?:[,.!?:;،؛۔]+(?:\\*\\*|__)?|(?=\\n)|$|(?=\\p{Extended_Pictographic})))`, 'iu');
const CLOSE = ['allah hafiz', 'khuda hafiz', 'allah hafez', 'khuda hafez', 'fi amanillah', 'fee amanillah', 'god bless(?: you)?', 'may allah bless you', 'jazak ?allah(?: khair)?',
  'in ?sha\'? ?allah', 'ma ?sha\'? ?allah', 'alhamdulillah', 'ameen', 'amen', 'salam', 'wassalam', 'was+alam', 'peace be upon you', 'namaste', 'shalom'];
const CLOSING = new RegExp(`(\\n\\s*)(?:${CLOSE.join('|')}|اللہ حافظ|خدا حافظ|فی امان اللہ|والسلام)[\\s.!،۔]*$`, 'iu');
const ARABIC = /[؀-ۿ]/;

/** The banned-phrase test used by automated regression tests (UI strings, templates, seeds). */
export const PROHIBITED_GREETING = /peace be upon|assalam|as-?salaam|\bsalam\b|alaikum|alaykum|khuda hafiz|allah hafiz|bismillah|insha'?allah|masha'?allah|alhamdulillah|jazak|god bless|namaste|namaskar|shalom|sat sri akal|adaab|eid mubarak|ramadan kareem|السلام|سلام علیکم|خدا حافظ|اللہ حافظ/i;

/** Replace a prohibited opening greeting / closing farewell in a complete reply. */
export function neutralizeGreeting(text) {
  if (typeof text !== 'string' || !text) return text;
  let out = text.replace(OPENING, (m, lead, name, punct) => {
    if (name && !name.trim().split(/\s+/).every((w) => ADDRESS_WORD.test(w))) return m;   // not a greeting: e.g. "… means …"
    const rest = text.slice(m.length);
    const hello = ARABIC.test(m) ? 'ہیلو' : 'Hello';
    const close = /(?:\*\*|__)/.test(punct) && lead.trim() ? lead.trim() : '';
    const p = (punct.replace(/[*_\s]/g, '') || '!').slice(0, 1).replace(/[;:،؛]/, ',').replace('۔', '.');
    return `${lead}${hello}${name}${p}${close}${rest && !/^\s/.test(rest) ? ' ' : ''}`;
  });
  out = out.replace(CLOSING, (m, nl) => `${nl}${ARABIC.test(m) ? 'شکریہ' : 'Goodbye.'}`);
  return out;
}

/**
 * Streaming guard: holds back the first characters of a reply until the opening can be judged (a sentence end, a newline
 * or 120 characters), neutralizes it, then passes the rest straight through. The closing farewell is fixed in the final
 * text (stored and returned); streamed clients replace their text with the final text when the reply completes.
 */
export function greetingStream(onDelta) {
  if (!onDelta) return { push: () => {}, end: () => {} };
  let head = ''; let open = true; let tail = '';
  const emit = (t) => { if (t) onDelta(t); };
  const pass = (d) => {
    // Hold back the current last line (from its newline) while it is short: it may be a closing farewell.
    tail += d;
    const nl = tail.lastIndexOf('\n');
    if (nl > 0) { emit(tail.slice(0, nl)); tail = tail.slice(nl); }
    if (!tail.startsWith('\n') || tail.length > 80) { emit(tail); tail = ''; }
  };
  const flush = () => { if (open) { open = false; const t = neutralizeGreeting(head); head = ''; pass(t); } };
  return {
    push(d) {
      if (!open) return pass(d);
      head += d;
      if (head.length >= 120 || /\n/.test(head.trimStart()) || (/[.!?۔؟]/.test(head) && head.trim().length >= 30)) flush();
    },
    end() { flush(); emit(tail.replace(CLOSING, (m, nl) => `${nl}${ARABIC.test(m) ? 'شکریہ' : 'Goodbye.'}`)); tail = ''; },
  };
}
