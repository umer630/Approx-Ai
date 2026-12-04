// Spreadsheet formula engine for Approx Doc sheets. No DOM, no dependencies: the browser uses it to show values and the
// server uses the same file to compute values for search, the document assistant and CSV export.
// Supports: numbers, text, TRUE/FALSE, A1 / $A$1 references, ranges A1:B3, + - * / ^ & % = <> < > <= >=, and the
// functions in FN below. Errors follow spreadsheet conventions: #DIV/0! #VALUE! #REF! #NAME? #N/A #NUM! #CIRC! #ERROR!

export const MAX_ROWS = 1000;
export const MAX_COLS = 52;

export class FErr { constructor(code) { this.code = code; } toString() { return this.code; } }
const E = (c) => new FErr(c);
const isErr = (v) => v instanceof FErr;

export function colName(i) { let s = ''; let n = i + 1; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }
export function colIndex(s) { let n = 0; for (const ch of s.toUpperCase()) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; }
export function parseRef(ref) {
  const m = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})$/.exec(ref);
  if (!m) return null;
  const c = colIndex(m[1]); const r = Number(m[2]) - 1;
  return r >= 0 && c >= 0 && c <= 16383 && r <= 1048575 ? { c, r } : null;   // past XFD1048576 it is a name, as in Excel
}
export const refName = (c, r) => `${colName(c)}${r + 1}`;

// ------------------------------------------------------------------ tokenizer
function tokenize(src) {
  const t = []; let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (/[0-9.]/.test(ch)) {
      const m = /^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(src.slice(i));
      if (!m) throw E('#ERROR!');
      t.push({ k: 'num', v: Number(m[0]) }); i += m[0].length; continue;
    }
    if (ch === '"') {
      let j = i + 1; let s = '';
      for (;;) {
        if (j >= src.length) throw E('#ERROR!');
        if (src[j] === '"') { if (src[j + 1] === '"') { s += '"'; j += 2; continue; } break; }
        s += src[j++];
      }
      t.push({ k: 'str', v: s }); i = j + 1; continue;
    }
    const id = /^\$?[A-Za-z_][A-Za-z0-9_.]*\$?\d*/.exec(src.slice(i));
    if (id) {
      let w = id[0];
      const range = /^(\$?[A-Za-z]{1,3}\$?\d+):(\$?[A-Za-z]{1,3}\$?\d+)/.exec(src.slice(i));
      if (range) { t.push({ k: 'range', a: range[1], b: range[2] }); i += range[0].length; continue; }
      if (parseRef(w)) { t.push({ k: 'ref', v: w }); i += w.length; continue; }
      w = /^[A-Za-z_][A-Za-z0-9_.]*/.exec(src.slice(i))[0];
      t.push({ k: 'id', v: w.toUpperCase() }); i += w.length; continue;
    }
    const two = src.slice(i, i + 2);
    if (['<=', '>=', '<>'].includes(two)) { t.push({ k: 'op', v: two }); i += 2; continue; }
    if ('+-*/^&=<>(),%:'.includes(ch)) { t.push({ k: 'op', v: ch }); i++; continue; }
    throw E('#ERROR!');
  }
  return t;
}

// ------------------------------------------------------------------ parser (precedence: compare < & < +- < */ < ^ < unary < % )
export function parseFormula(src) {
  const t = tokenize(src); let p = 0;
  const peek = () => t[p]; const isOp = (v) => t[p]?.k === 'op' && t[p].v === v;
  const expect = (v) => { if (!isOp(v)) throw E('#ERROR!'); p++; };
  const bin = (next, ops) => () => {
    let l = next();
    while (t[p]?.k === 'op' && ops.includes(t[p].v)) { const op = t[p++].v; l = { k: 'bin', op, l, r: next() }; }
    return l;
  };
  const primary = () => {
    const x = t[p++];
    if (!x) throw E('#ERROR!');
    if (x.k === 'num') return { k: 'num', v: x.v };
    if (x.k === 'str') return { k: 'str', v: x.v };
    if (x.k === 'ref') return { k: 'ref', v: x.v };
    if (x.k === 'range') return { k: 'range', a: x.a, b: x.b };
    if (x.k === 'id') {
      if (isOp('(')) {
        p++; const args = [];
        if (!isOp(')')) { for (;;) { args.push(cmp()); if (isOp(',')) { p++; continue; } break; } }
        expect(')');
        return { k: 'fn', name: x.v, args };
      }
      if (x.v === 'TRUE' || x.v === 'FALSE') return { k: 'bool', v: x.v === 'TRUE' };
      return { k: 'name', v: x.v };
    }
    if (x.k === 'op' && x.v === '(') { const e = cmp(); expect(')'); return e; }
    throw E('#ERROR!');
  };
  const postfix = () => { let e = primary(); while (isOp('%')) { p++; e = { k: 'pct', e }; } return e; };
  const unary = () => { if (isOp('-')) { p++; return { k: 'neg', e: unary() }; } if (isOp('+')) { p++; return unary(); } return postfix(); };
  const pow = () => { let l = unary(); while (isOp('^')) { p++; l = { k: 'bin', op: '^', l, r: unary() }; } return l; };
  const mul = bin(pow, ['*', '/']);
  const add = bin(mul, ['+', '-']);
  const cat = bin(add, ['&']);
  const cmp = bin(cat, ['=', '<>', '<', '>', '<=', '>=']);
  const tree = cmp();
  if (p !== t.length) throw E('#ERROR!');
  void peek;
  return tree;
}

// ------------------------------------------------------------------ values and coercion
const num = (v) => {
  if (isErr(v)) return v;
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v === null || v === undefined || v === '') return 0;
  const s = String(v).trim();
  if (/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?%?$/.test(s)) return s.endsWith('%') ? Number(s.slice(0, -1)) / 100 : Number(s);
  return E('#VALUE!');
};
const str = (v) => (v === null || v === undefined ? '' : typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : typeof v === 'number' ? fmtNum(v) : String(v));
const bool = (v) => (typeof v === 'boolean' ? v : typeof v === 'number' ? v !== 0 : v === null || v === '' ? false : /^true$/i.test(v) ? true : /^false$/i.test(v) ? false : E('#VALUE!'));
export const fmtNum = (n) => (Number.isInteger(n) ? String(n) : String(Number(n.toPrecision(15))));
const flat = (vals) => vals.flat(Infinity);
const firstErr = (arr) => arr.find(isErr);

function compare(a, b) {
  const ta = typeof a === 'number' ? 0 : typeof a === 'string' ? 1 : 2; const tb = typeof b === 'number' ? 0 : typeof b === 'string' ? 1 : 2;
  if (a === null || a === '') a = typeof b === 'number' ? 0 : typeof b === 'string' ? '' : false;
  if (b === null || b === '') b = typeof a === 'number' ? 0 : typeof a === 'string' ? '' : false;
  if (typeof a === 'string' && typeof b === 'string') { const x = a.toLowerCase(); const y = b.toLowerCase(); return x < y ? -1 : x > y ? 1 : 0; }
  if (typeof a === typeof b) return a < b ? -1 : a > b ? 1 : 0;
  return ta - tb;
}

/** Criteria for SUMIF / COUNTIF / AVERAGEIF: 5, ">5", "<>x", "=x", "x" (case-insensitive), "a*" wildcards. */
function criteria(c) {
  if (typeof c === 'number' || typeof c === 'boolean') return (v) => compare(v, c) === 0 && typeof v === typeof c;
  const m = /^(<=|>=|<>|<|>|=)?(.*)$/s.exec(String(c));
  const op = m[1] || '='; const rhsRaw = m[2];
  const rn = num(rhsRaw); const rhs = rhsRaw !== '' && !isErr(rn) ? rn : rhsRaw;
  const wild = typeof rhs === 'string' && /[*?]/.test(rhs) ? new RegExp('^' + rhs.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i') : null;
  return (v) => {
    if (isErr(v)) return false;
    if (typeof rhs === 'number' && typeof v !== 'number') { if (op === '<>') return true; const nv = typeof v === 'string' ? num(v) : E('#VALUE!'); if (isErr(nv) || v === '' || v === null) return false; v = nv; }
    if (wild && (op === '=' || op === '<>')) { const hit = wild.test(str(v)); return op === '=' ? hit : !hit; }
    const k = compare(v === null ? '' : v, rhs);
    return op === '=' ? k === 0 : op === '<>' ? k !== 0 : op === '<' ? k < 0 : op === '>' ? k > 0 : op === '<=' ? k <= 0 : k >= 0;
  };
}

// ------------------------------------------------------------------ functions (args are lazy: call a() to evaluate)
const numsFrom = (args, { countText = false } = {}) => {
  const out = [];
  for (const a of args) {
    const v = a();
    if (Array.isArray(v)) { for (const x of flat(v)) { if (isErr(x)) return x; if (typeof x === 'number') out.push(x); else if (countText && x !== null && x !== '') out.push(x); } }
    else { const n = countText ? v : num(v); if (isErr(n)) return n; out.push(n); }
  }
  return out;
};
const agg = (fn) => (args) => { const xs = numsFrom(args); return isErr(xs) ? xs : fn(xs); };
const one = (a) => { const v = a(); return Array.isArray(v) ? (flat(v)[0] ?? null) : v; };
const n1 = (a) => num(one(a));
const roundTo = (x, d, mode) => { const f = 10 ** d; const y = Math.abs(x) * f; const r = mode === 'up' ? Math.ceil(y - 1e-9) : mode === 'down' ? Math.floor(y + 1e-9) : Math.round(y + 1e-9); return Math.sign(x) * r / f; };
const pairs = (rangeV, sumV) => { const r = Array.isArray(rangeV) ? rangeV : [[rangeV]]; const s = sumV === undefined ? r : Array.isArray(sumV) ? sumV : [[sumV]]; return { r, s }; };

const FN = {
  SUM: agg((xs) => xs.reduce((a, b) => a + b, 0)),
  PRODUCT: agg((xs) => xs.reduce((a, b) => a * b, 1)),
  AVERAGE: agg((xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : E('#DIV/0!'))),
  MIN: agg((xs) => (xs.length ? Math.min(...xs) : 0)),
  MAX: agg((xs) => (xs.length ? Math.max(...xs) : 0)),
  COUNT: (args) => { let n = 0; for (const a of args) { const v = a(); for (const x of Array.isArray(v) ? flat(v) : [v]) if (typeof x === 'number' || (!Array.isArray(v) && !isErr(num(x)) && x !== null && x !== '')) n++; } return n; },
  COUNTA: (args) => { let n = 0; for (const a of args) { const v = a(); for (const x of Array.isArray(v) ? flat(v) : [v]) if (x !== null && x !== '') n++; } return n; },
  COUNTBLANK: (args) => { const v = args[0](); return (Array.isArray(v) ? flat(v) : [v]).filter((x) => x === null || x === '').length; },
  IF: (args) => { if (args.length < 2) return E('#N/A'); const c = bool(one(args[0])); if (isErr(c)) return c; return c ? args[1]() : args[2] ? args[2]() : false; },
  IFERROR: (args) => { const v = args[0](); return isErr(v) ? (args[1] ? args[1]() : '') : v; },
  AND: (args) => { const vs = args.map((a) => a()).flatMap((v) => (Array.isArray(v) ? flat(v).filter((x) => x !== null && x !== '') : [v])).map(bool); return firstErr(vs) || vs.every(Boolean); },
  OR: (args) => { const vs = args.map((a) => a()).flatMap((v) => (Array.isArray(v) ? flat(v).filter((x) => x !== null && x !== '') : [v])).map(bool); return firstErr(vs) || vs.some(Boolean); },
  NOT: (args) => { const b = bool(one(args[0])); return isErr(b) ? b : !b; },
  ABS: (args) => { const x = n1(args[0]); return isErr(x) ? x : Math.abs(x); },
  SQRT: (args) => { const x = n1(args[0]); return isErr(x) ? x : x < 0 ? E('#NUM!') : Math.sqrt(x); },
  POWER: (args) => { const a = n1(args[0]); const b = n1(args[1]); return firstErr([a, b]) || a ** b; },
  MOD: (args) => { const a = n1(args[0]); const b = n1(args[1]); if (firstErr([a, b])) return firstErr([a, b]); return b === 0 ? E('#DIV/0!') : a - b * Math.floor(a / b); },
  INT: (args) => { const x = n1(args[0]); return isErr(x) ? x : Math.floor(x); },
  ROUND: (args) => { const x = n1(args[0]); const d = args[1] ? n1(args[1]) : 0; return firstErr([x, d]) || roundTo(x, Math.trunc(d)); },
  ROUNDUP: (args) => { const x = n1(args[0]); const d = args[1] ? n1(args[1]) : 0; return firstErr([x, d]) || roundTo(x, Math.trunc(d), 'up'); },
  ROUNDDOWN: (args) => { const x = n1(args[0]); const d = args[1] ? n1(args[1]) : 0; return firstErr([x, d]) || roundTo(x, Math.trunc(d), 'down'); },
  CONCAT: (args) => { const vs = args.map((a) => a()).flatMap((v) => (Array.isArray(v) ? flat(v) : [v])); return firstErr(vs) || vs.map(str).join(''); },
  LEN: (args) => { const v = one(args[0]); return isErr(v) ? v : str(v).length; },
  UPPER: (args) => { const v = one(args[0]); return isErr(v) ? v : str(v).toUpperCase(); },
  LOWER: (args) => { const v = one(args[0]); return isErr(v) ? v : str(v).toLowerCase(); },
  TRIM: (args) => { const v = one(args[0]); return isErr(v) ? v : str(v).trim().replace(/\s+/g, ' '); },
  LEFT: (args) => { const v = one(args[0]); const n = args[1] ? n1(args[1]) : 1; return firstErr([v, n]) || str(v).slice(0, Math.max(0, n)); },
  RIGHT: (args) => { const v = one(args[0]); const n = args[1] ? n1(args[1]) : 1; return firstErr([v, n]) || (n <= 0 ? '' : str(v).slice(-n)); },
  MID: (args) => { const v = one(args[0]); const s = n1(args[1]); const n = n1(args[2]); return firstErr([v, s, n]) || (s < 1 ? E('#VALUE!') : str(v).substr(s - 1, Math.max(0, n))); },
  SUMIF: (args) => { const { r, s } = pairs(args[0](), args[2] ? args[2]() : undefined); const c = one(args[1]); if (isErr(c)) return c; const ok = criteria(c); let t = 0; r.forEach((row, i) => row.forEach((v, j) => { if (ok(v)) { const x = s[i]?.[j]; if (typeof x === 'number') t += x; } })); return t; },
  COUNTIF: (args) => { const v = args[0](); const c = one(args[1]); if (isErr(c)) return c; const ok = criteria(c); return (Array.isArray(v) ? flat(v) : [v]).filter((x) => ok(x)).length; },
  AVERAGEIF: (args) => { const { r, s } = pairs(args[0](), args[2] ? args[2]() : undefined); const c = one(args[1]); if (isErr(c)) return c; const ok = criteria(c); let t = 0; let n = 0; r.forEach((row, i) => row.forEach((v, j) => { if (ok(v)) { const x = s[i]?.[j]; if (typeof x === 'number') { t += x; n++; } } })); return n ? t / n : E('#DIV/0!'); },
  VLOOKUP: (args) => {
    const key = one(args[0]); const tbl = args[1](); const col = n1(args[2]); const approx = args[3] ? bool(one(args[3])) : true;
    if (firstErr([key, col, approx])) return firstErr([key, col, approx]);
    if (!Array.isArray(tbl)) return E('#VALUE!');
    if (col < 1 || col > (tbl[0]?.length || 0)) return E('#REF!');
    if (!approx) { const row = tbl.find((rw) => compare(rw[0], key) === 0 && (rw[0] !== null && rw[0] !== '')); return row ? row[col - 1] : E('#N/A'); }
    let hit = null; for (const rw of tbl) { if (rw[0] === null || rw[0] === '') continue; if (compare(rw[0], key) <= 0) hit = rw; else break; }
    return hit ? hit[col - 1] : E('#N/A');
  },
  INDEX: (args) => { const tbl = args[0](); const r = n1(args[1]); const c = args[2] ? n1(args[2]) : 1; if (firstErr([r, c])) return firstErr([r, c]); const t = Array.isArray(tbl) ? tbl : [[tbl]]; const v = t[r - 1]?.[c - 1]; return v === undefined ? E('#REF!') : v; },
  MATCH: (args) => {
    const key = one(args[0]); const v = args[1](); const type = args[2] ? n1(args[2]) : 1; const list = Array.isArray(v) ? flat(v) : [v];
    if (firstErr([key, type])) return firstErr([key, type]);
    if (type === 0) { const i = list.findIndex((x) => compare(x, key) === 0 && x !== null); return i < 0 ? E('#N/A') : i + 1; }
    let pos = -1; for (let i = 0; i < list.length; i++) { if (list[i] === null || list[i] === '') continue; if (type > 0 ? compare(list[i], key) <= 0 : compare(list[i], key) >= 0) pos = i; else break; }
    return pos < 0 ? E('#N/A') : pos + 1;
  },
};
FN.CONCATENATE = FN.CONCAT;
export const FUNCTIONS = Object.keys(FN).sort();

// ------------------------------------------------------------------ sheet evaluation
/** Literal cell input → value: numbers (incl. 12%, 1e3), TRUE/FALSE, otherwise text. */
export function literal(raw) {
  const s = String(raw ?? '');
  if (s === '') return null;
  const n = num(s);
  if (!isErr(n) && s.trim() !== '') return n;
  if (/^true$/i.test(s.trim())) return true;
  if (/^false$/i.test(s.trim())) return false;
  return s;
}

/**
 * Evaluate a sheet. cells = { A1: '10', B1: '=A1*2', … } (raw inputs). Returns get(ref) → value (number, string,
 * boolean, null or FErr) and display(ref) → text shown in the cell. Values are cached; cycles give #CIRC!.
 */
export function evaluateSheet(cells) {
  const cache = new Map(); const visiting = new Set(); const parsed = new Map();
  const get = (ref) => {
    const p = parseRef(ref); if (!p) return E('#REF!');
    if (p.r >= MAX_ROWS || p.c >= MAX_COLS) return E('#REF!');
    const key = refName(p.c, p.r);
    if (cache.has(key)) return cache.get(key);
    if (visiting.has(key)) return E('#CIRC!');
    const raw = cells[key];
    if (raw === undefined || raw === '') return null;
    let v;
    if (typeof raw === 'string' && raw.startsWith('=') && raw.length > 1) {
      visiting.add(key);
      try {
        let tree = parsed.get(key);
        if (!tree) { tree = parseFormula(raw.slice(1)); parsed.set(key, tree); }
        v = ev(tree);
        if (Array.isArray(v)) v = flat(v)[0] ?? null;   // a bare range in a cell shows its first value
        if (typeof v === 'number' && !Number.isFinite(v)) v = E('#NUM!');
      } catch (e) { v = isErr(e) ? e : E('#ERROR!'); }
      visiting.delete(key);
      if (isErr(v) && v.code === '#CIRC!') { cache.set(key, v); return v; }
    } else v = literal(raw);
    cache.set(key, v);
    return v;
  };
  const range = (a, b) => {
    const p = parseRef(a); const q = parseRef(b); if (!p || !q) return E('#REF!');
    const r0 = Math.min(p.r, q.r); const r1 = Math.max(p.r, q.r); const c0 = Math.min(p.c, q.c); const c1 = Math.max(p.c, q.c);
    if (r1 >= MAX_ROWS || c1 >= MAX_COLS) return E('#REF!');
    const out = [];
    for (let r = r0; r <= r1; r++) { const row = []; for (let c = c0; c <= c1; c++) row.push(get(refName(c, r))); out.push(row); }
    return out;
  };
  const arith = (op, a, b) => {
    const x = num(a); const y = num(b);
    if (isErr(x)) return x; if (isErr(y)) return y;
    if (op === '+') return x + y; if (op === '-') return x - y; if (op === '*') return x * y;
    if (op === '/') return y === 0 ? E('#DIV/0!') : x / y;
    if (op === '^') { const r = x ** y; return Number.isFinite(r) ? r : E('#NUM!'); }
    return E('#ERROR!');
  };
  const scalar = (v) => (Array.isArray(v) ? E('#VALUE!') : v);
  function ev(n) {
    switch (n.k) {
      case 'num': case 'str': case 'bool': return n.v;
      case 'ref': return get(n.v);
      case 'range': return range(n.a, n.b);
      case 'name': return E('#NAME?');
      case 'neg': { const x = num(scalar(ev(n.e))); return isErr(x) ? x : -x; }
      case 'pct': { const x = num(scalar(ev(n.e))); return isErr(x) ? x : x / 100; }
      case 'fn': { const f = FN[n.name]; if (!f) return E('#NAME?'); return f(n.args.map((a) => () => ev(a))); }
      case 'bin': {
        const a = scalar(ev(n.l)); const b = scalar(ev(n.r));
        if (isErr(a)) return a; if (isErr(b)) return b;
        if (n.op === '&') return str(a) + str(b);
        if (['=', '<>', '<', '>', '<=', '>='].includes(n.op)) { const k = compare(a, b); return n.op === '=' ? k === 0 : n.op === '<>' ? k !== 0 : n.op === '<' ? k < 0 : n.op === '>' ? k > 0 : n.op === '<=' ? k <= 0 : k >= 0; }
        return arith(n.op, a, b);
      }
      default: return E('#ERROR!');
    }
  }
  const display = (ref) => { const v = get(ref); return v === null ? '' : isErr(v) ? v.code : str(v); };
  return { get, display };
}

/** Validate stored sheet content: { rows, cols, cells: { A1: raw } } → normalised object, or throws Error. */
export function normalizeSheet(content) {
  let j = content;
  if (typeof content === 'string') { if (!content.trim()) j = {}; else { try { j = JSON.parse(content); } catch { throw new Error('Sheet content is not valid JSON'); } } }
  if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error('Sheet content must be an object');
  const rows = Math.min(MAX_ROWS, Math.max(1, Math.trunc(Number(j.rows) || 20)));
  const cols = Math.min(MAX_COLS, Math.max(1, Math.trunc(Number(j.cols) || 8)));
  const cells = {};
  const src = j.cells && typeof j.cells === 'object' ? j.cells : {};
  const keys = Object.keys(src);
  if (keys.length > 20000) throw new Error('A sheet can hold at most 20,000 filled cells');
  for (const k of keys) {
    const p = parseRef(k); if (!p || p.r >= MAX_ROWS || p.c >= MAX_COLS) throw new Error(`Invalid cell reference ${String(k).slice(0, 12)}`);
    const v = src[k]; if (v === null || v === undefined || v === '') continue;
    if (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') throw new Error('Cell values must be text or numbers');
    const s = String(v); if (s.length > 5000) throw new Error('A cell can hold at most 5,000 characters');
    cells[refName(p.c, p.r)] = s;
  }
  return { rows: Math.max(rows, ...Object.keys(cells).map((k) => parseRef(k).r + 1), 1), cols: Math.max(cols, ...Object.keys(cells).map((k) => parseRef(k).c + 1), 1), cells };
}

/** Computed values as CSV (RFC 4180 quoting), trimmed to the used area. */
export function sheetToCsv(sheet) {
  const s = normalizeSheet(sheet);
  const { display } = evaluateSheet(s.cells);
  let maxR = 0; let maxC = 0;
  for (const k of Object.keys(s.cells)) { const p = parseRef(k); maxR = Math.max(maxR, p.r + 1); maxC = Math.max(maxC, p.c + 1); }
  const q = (v) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const lines = [];
  for (let r = 0; r < maxR; r++) { const row = []; for (let c = 0; c < maxC; c++) row.push(q(display(refName(c, r)))); lines.push(row.join(',')); }
  return lines.join('\n');
}

/** CSV text → sheet (raw values; a cell starting with = stays a formula). */
export function csvToSheet(text) {
  const rows = []; let row = []; let cell = ''; let i = 0; let quoted = false;
  const s = String(text).replace(/^﻿/, '');
  const delim = (s.split('\n')[0].match(/\t/g) || []).length > (s.split('\n')[0].match(/,/g) || []).length ? '\t' : ',';
  while (i < s.length) {
    const ch = s[i];
    if (quoted) { if (ch === '"') { if (s[i + 1] === '"') { cell += '"'; i += 2; continue; } quoted = false; i++; continue; } cell += ch; i++; continue; }
    if (ch === '"' && cell === '') { quoted = true; i++; continue; }
    if (ch === delim) { row.push(cell); cell = ''; i++; continue; }
    if (ch === '\n' || ch === '\r') { row.push(cell); rows.push(row); row = []; cell = ''; i += ch === '\r' && s[i + 1] === '\n' ? 2 : 1; continue; }
    cell += ch; i++;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  if (rows.length > MAX_ROWS) throw new Error(`At most ${MAX_ROWS} rows can be imported`);
  const cells = {}; let cols = 1;
  rows.forEach((r, ri) => { if (r.length > MAX_COLS) throw new Error(`At most ${MAX_COLS} columns can be imported`); cols = Math.max(cols, r.length); r.forEach((v, ci) => { if (v !== '') cells[refName(ci, ri)] = v; }); });
  return { rows: Math.max(20, rows.length + 5), cols: Math.max(8, cols), cells };
}
