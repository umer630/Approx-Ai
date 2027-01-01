// Approx file exports built on the server, with no extra dependencies:
//   markdownToPdf  — a real A4 PDF (Helvetica for Latin text; an embedded Noto Naskh Arabic subset for Urdu/Arabic,
//                    joined with shaping tables precomputed from the font with HarfBuzz, laid out right-to-left)
//   markdownToHtml — a standalone, script-free HTML page
//   markdownToText — plain text
//   rowsToXlsx / sheetToXlsx / csvToXlsx — a real Excel workbook (Office Open XML)
// Markdown covers what the app writes: headings, paragraphs, bullet and numbered lists, quotes, code blocks,
// tables, rules, **bold**, *italic*, `code` and [links](https://…).
import fs from 'node:fs';
import zlib from 'node:zlib';
import { zip } from './slidesexport.js';
import { textWidth } from '../../web/js/slides.js';
import { normalizeSheet, evaluateSheet, parseRef, refName } from '../../web/js/formula.js';

export const MAX_EXPORT_SOURCE = 2_000_000;

// ============================================================ Markdown → blocks
/** Parse Markdown into blocks: { t: 'h', level, text } | { t: 'p', text } | { t: 'li', text, marker, depth }
 *  | { t: 'quote', text } | { t: 'code', lines, lang } | { t: 'table', rows, header } | { t: 'hr' }. */
export function parseBlocks(md) {
  const lines = String(md ?? '').slice(0, MAX_EXPORT_SOURCE).replace(/\r\n?/g, '\n').split('\n');
  const out = []; let para = [];
  const flush = () => { if (para.length) { out.push({ t: 'p', text: para.join(' ') }); para = []; } };
  const cells = (l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const fence = /^\s*(```|~~~)\s*([\w+-]*)/.exec(l);
    if (fence) {
      flush(); const code = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence[1]); i++) code.push(lines[i]);
      out.push({ t: 'code', lines: code, lang: fence[2] || '' }); continue;
    }
    if (!l.trim()) { flush(); continue; }
    let m;
    if ((m = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(l))) { flush(); out.push({ t: 'h', level: m[1].length, text: m[2] }); continue; }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(l)) { flush(); out.push({ t: 'hr' }); continue; }
    if (/^\s*\|.*\|\s*$/.test(l) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1])) {
      flush(); const rows = [cells(l)];
      for (i += 2; i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]); i++) rows.push(cells(lines[i]));
      i--; out.push({ t: 'table', rows, header: true }); continue;
    }
    if ((m = /^(\s*)([-*+•]|\d{1,3}[.)])\s+(.*)$/.exec(l))) {
      flush(); const bullet = /^[-*+•]$/.test(m[2]);
      out.push({ t: 'li', text: m[3].replace(/^\[( |x|X)\]\s+/, (s, x) => (x === ' ' ? '☐ ' : '☑ ')), marker: bullet ? '•' : m[2].replace(')', '.'), depth: Math.min(3, Math.floor(m[1].replace(/\t/g, '  ').length / 2)) });
      continue;
    }
    if ((m = /^\s*>\s?(.*)$/.exec(l))) { flush(); out.push({ t: 'quote', text: m[1] }); continue; }
    para.push(l.trim());
  }
  flush();
  return out;
}

/** Inline Markdown → spans [{ text, b, i, code, href }]. */
export function inlineSpans(s) {
  const out = []; const re = /(\*\*|__)(.+?)\1|(\*|_)(?=\S)(.+?)(?<=\S)\3|`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|<(https?:\/\/[^>\s]+)>/g;
  let last = 0; let m;
  const push = (text, f = {}) => { if (text) out.push({ text, ...f }); };
  while ((m = re.exec(s))) {
    push(s.slice(last, m.index));
    if (m[2] !== undefined) push(m[2].replace(/(\*|_)(.+?)\1/g, '$2'), { b: true });
    else if (m[4] !== undefined) push(m[4], { i: true });
    else if (m[5] !== undefined) push(m[5], { code: true });
    else if (m[6] !== undefined) push(m[6], { href: m[7] });
    else push(m[8], { href: m[8] });
    last = re.lastIndex;
  }
  push(s.slice(last));
  return out.map((x) => ({ ...x, text: x.text.replace(/\\([\\`*_{}[\]()#+\-.!|>])/g, '$1') }));
}
const plain = (s) => inlineSpans(s).map((x) => (x.href && x.href !== x.text && /^https?:|^mailto:/i.test(x.href) ? `${x.text} (${x.href})` : x.text)).join('');

// ============================================================ plain text
export function markdownToText({ title = '', markdown = '' } = {}) {
  const out = title ? [title, '='.repeat(Math.min(60, [...title].length)), ''] : [];
  for (const b of parseBlocks(markdown)) {
    if (b.t === 'h') out.push(plain(b.text), b.level <= 2 ? '-'.repeat(Math.min(60, [...plain(b.text)].length)) : '', '');
    else if (b.t === 'p') out.push(plain(b.text), '');
    else if (b.t === 'li') out.push(`${'  '.repeat(b.depth)}${b.marker} ${plain(b.text)}`);
    else if (b.t === 'quote') out.push(`> ${plain(b.text)}`);
    else if (b.t === 'code') out.push(...b.lines.map((l) => `    ${l}`), '');
    else if (b.t === 'table') out.push(...b.rows.map((r) => r.map(plain).join('\t')), '');
    else if (b.t === 'hr') out.push('----------', '');
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

// ============================================================ HTML
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeHref = (u) => (/^(https?:|mailto:)/i.test(u) ? u : null);
const inlineHtml = (s) => inlineSpans(s).map((x) => {
  const t = esc(x.text);
  if (x.code) return `<code>${t}</code>`;
  if (x.href) { const h = safeHref(x.href); return h ? `<a href="${esc(h)}" rel="noopener noreferrer">${t}</a>` : t; }
  return x.b ? `<strong>${t}</strong>` : x.i ? `<em>${t}</em>` : t;
}).join('');

export function markdownToHtml({ title = 'Document', markdown = '' } = {}) {
  const body = []; let list = null;
  const close = () => { if (list) { body.push(`</${list}>`); list = null; } };
  for (const b of parseBlocks(markdown)) {
    if (b.t === 'li') { const k = b.marker === '•' ? 'ul' : 'ol'; if (list !== k) { close(); body.push(`<${k}>`); list = k; } body.push(`<li dir="auto"${b.depth ? ` style="margin-inline-start:${b.depth * 1.5}em"` : ''}>${inlineHtml(b.text)}</li>`); continue; }
    close();
    if (b.t === 'h') body.push(`<h${b.level} dir="auto">${inlineHtml(b.text)}</h${b.level}>`);
    else if (b.t === 'p') body.push(`<p dir="auto">${inlineHtml(b.text)}</p>`);
    else if (b.t === 'quote') body.push(`<blockquote dir="auto">${inlineHtml(b.text)}</blockquote>`);
    else if (b.t === 'code') body.push(`<pre><code>${esc(b.lines.join('\n'))}</code></pre>`);
    else if (b.t === 'hr') body.push('<hr>');
    else if (b.t === 'table') body.push(`<table><thead><tr>${b.rows[0].map((c) => `<th dir="auto">${inlineHtml(c)}</th>`).join('')}</tr></thead><tbody>${b.rows.slice(1).map((r) => `<tr>${r.map((c) => `<td dir="auto">${inlineHtml(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
  }
  close();
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<meta name="generator" content="Approx AI">
<title>${esc(title)}</title>
<style>
body{font:16px/1.6 -apple-system,"Segoe UI",Roboto,"Noto Naskh Arabic","Noto Sans",Arial,sans-serif;max-width:800px;margin:40px auto;padding:0 20px;color:#1a1a1a}
h1,h2,h3{line-height:1.25}pre{background:#f5f5f5;padding:12px;overflow:auto;border-radius:6px}code{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:.92em}
blockquote{border-inline-start:3px solid #ccc;margin:0;padding-inline-start:12px;color:#555}table{border-collapse:collapse;width:100%}th,td{border:1px solid #ddd;padding:6px 8px;text-align:start}th{background:#f3f3f3}
</style>
</head>
<body>
<h1 dir="auto">${esc(title)}</h1>
${body.join('\n')}
</body>
</html>
`;
}

// ============================================================ PDF
const FONT_DIR = new URL('../config/fonts/', import.meta.url);
let NASKH = null;
function naskh() {
  if (!NASKH) {
    const t = JSON.parse(fs.readFileSync(new URL('NotoNaskhArabic-shaping.json', FONT_DIR), 'utf8'));
    NASKH = { ...t, ttf: fs.readFileSync(new URL('NotoNaskhArabic-subset.ttf', FONT_DIR)) };
  }
  return NASKH;
}
const ARABIC = /[\u0600-\u06FF\u0750-\u077F]/;
const MARK = /\p{Mn}/u;
const EMOJI = /[\p{Extended_Pictographic}\u{1F3FB}-\u{1F3FF}\uFE0F\u200D]/gu;
const WIN = { '€': 0x80, '‚': 0x82, 'ƒ': 0x83, '„': 0x84, '…': 0x85, '†': 0x86, '‡': 0x87, 'ˆ': 0x88, '‰': 0x89, 'Š': 0x8a, '‹': 0x8b, 'Œ': 0x8c, 'Ž': 0x8e, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97, '˜': 0x98, '™': 0x99, 'š': 0x9a, '›': 0x9b, 'œ': 0x9c, 'ž': 0x9e, 'Ÿ': 0x9f };
// Common symbols outside WinAnsi, spelled with characters the standard fonts have.
const SUBST = { '☐': '[ ]', '☑': '[x]', '✓': 'v', '✔': 'v', '✗': 'x', '✘': 'x', '→': '->', '←': '<-', '⇒': '=>', '≤': '<=', '≥': '>=', '≠': '!=', '−': '-', '‑': '-', '\u00a0': ' ', '\u2009': ' ', '\u200b': '', '\u200c': '', '\u200e': '', '\u200f': '' };
const winByte = (ch) => { const c = ch.codePointAt(0); return (c >= 32 && c <= 126) || (c >= 160 && c <= 255) ? c : WIN[ch]; };
/** Latin text for the standard fonts: known symbols substituted; characters the fonts cannot show become "?" and are counted. */
function latin(s, stats) {
  let out = '';
  for (const ch of s.replace(EMOJI, '')) {
    if (SUBST[ch] !== undefined) { out += SUBST[ch]; continue; }
    if (winByte(ch) !== undefined) out += ch; else { out += '?'; stats.missing++; }
  }
  return out;
}
const hexWin = (s) => `<${[...s].map((ch) => (winByte(ch) ?? 63).toString(16).padStart(2, '0')).join('')}>`;
const utf16Hex = (s) => `<FEFF${[...String(s)].map((ch) => { const c = ch.codePointAt(0); return c > 0xffff ? [0xd800 + ((c - 0x10000) >> 10), 0xdc00 + ((c - 0x10000) & 0x3ff)].map((x) => x.toString(16).padStart(4, '0')).join('') : c.toString(16).padStart(4, '0'); }).join('')}>`;
const n2 = (v) => (Math.round(v * 100) / 100).toString();

/** Shape one Arabic-script run (logical order) → glyphs in visual (left-to-right) order: [{ g, adv, xo, yo }] in font units. */
export function shapeArabic(s) {
  const T = naskh(); const chars = [...s];
  const info = chars.map((ch) => T.chars[ch.codePointAt(0)] || null);
  const isMark = chars.map((ch, i) => MARK.test(ch) || (info[i] && info[i].i.every((g) => g[1] === 0)));
  const prevBase = (i) => { for (let k = i - 1; k >= 0; k--) if (!isMark[k]) return k; return -1; };
  const nextBase = (i) => { for (let k = i + 1; k < chars.length; k++) if (!isMark[k]) return k; return -1; };
  const joinsNext = (k) => k >= 0 && info[k]?.j === 'D';
  const joinsPrev = (k) => k >= 0 && (info[k]?.j === 'D' || info[k]?.j === 'R');
  const clusters = [];
  for (let i = 0; i < chars.length; i++) {
    if (!info[i]) continue;
    if (isMark[i]) { const c = clusters[clusters.length - 1]; if (c) c.marks.push(...info[i].i); continue; }
    const p = prevBase(i); const n = nextBase(i);
    const jp = joinsNext(p) && joinsPrev(i);
    const lig = chars[i] === '\u0644' && n === i + 1 && T.lig[`1604,${chars[n].codePointAt(0)}`];
    if (lig) { clusters.push({ glyphs: lig[jp ? 'f' : 'i'], marks: [] }); i = n; continue; }
    const jn = joinsNext(i) && joinsPrev(n);
    clusters.push({ glyphs: info[i][jp && jn ? 'm' : jp ? 'f' : jn ? 'n' : 'i'], marks: [] });
  }
  const out = [];
  for (const c of clusters.reverse()) {
    const adv = c.glyphs.reduce((a, g) => a + g[1], 0);
    for (const m of c.marks) out.push({ g: m[0], adv: 0, xo: adv / 2 + m[2], yo: m[3] });   // diacritics: centred over the letter
    for (const g of c.glyphs) out.push({ g: g[0], adv: g[1], xo: g[2], yo: g[3] });
  }
  return out;
}

const A4 = { w: 595.28, h: 841.89, m: 56 };
const STYLE = { h1: { size: 20, bold: true, before: 10, after: 6 }, h2: { size: 16, bold: true, before: 10, after: 4 }, h3: { size: 13, bold: true, before: 8, after: 3 }, p: { size: 11, after: 7 }, li: { size: 11, after: 3 }, quote: { size: 11, after: 7 }, cell: { size: 9.5 } };
const LH = 1.45;

/** Markdown → PDF (Buffer). Returns a Buffer; `.stats` on the result says how many characters had no font. */
export function markdownToPdf({ title = 'Document', markdown = '', subtitle = '' } = {}) {
  const stats = { missing: 0, arabic: false };
  const pages = []; let ops = []; let y = 0;
  const newPage = () => { ops = []; pages.push(ops); y = A4.h - A4.m; };
  newPage();
  const W = A4.w - 2 * A4.m;

  // --- tokens: a text run of one script; spaces are separate tokens.
  const tokenize = (spans) => {
    const toks = [];
    for (const sp of spans) {
      const txt = sp.text.replace(/\s+/g, ' ');
      for (const m of txt.matchAll(/ +|[\u0600-\u06FF\u0750-\u077F]+(?:[ ][\u0600-\u06FF\u0750-\u077F]+)*|[^ \u0600-\u06FF\u0750-\u077F]+/g)) {
        const t = m[0];
        if (/^ +$/.test(t)) { toks.push({ space: true }); continue; }
        if (ARABIC.test(t)) { for (const [k, w] of t.split(' ').entries()) { if (k) toks.push({ space: true }); toks.push({ ...sp, text: w, ar: true }); } stats.arabic = true; }
        else { const lt = latin(t, stats); if (lt) toks.push({ ...sp, text: lt, ar: false }); }
      }
    }
    return toks;
  };
  const measure = (tok, size) => {
    if (tok.space) return size * 0.278;
    if (tok.ar) { tok.glyphs ??= shapeArabic(tok.text); return tok.glyphs.reduce((a, g) => a + g.adv, 0) * size / naskh().upm; }
    return tok.code ? tok.text.length * size * 0.6 : textWidth(tok.text, size, tok.b);
  };
  const wrap = (toks, size, width) => {
    const lines = []; let cur = []; let w = 0;
    const push = () => { while (cur.length && cur[cur.length - 1].space) cur.pop(); if (cur.length) lines.push(cur); cur = []; w = 0; };
    for (const t of toks) {
      const tw = measure(t, size);
      if (t.space) { if (cur.length) { cur.push(t); w += tw; } continue; }
      if (w + tw > width && cur.length) push();
      if (tw > width && !t.ar) {   // a very long word: split it by characters
        let piece = '';
        for (const ch of t.text) { if (measure({ ...t, text: piece + ch }, size) > width && piece) { cur.push({ ...t, text: piece }); push(); piece = ''; } piece += ch; }
        t.text = piece;
      }
      cur.push(t); w += measure(t, size);
    }
    push();
    return lines;
  };
  // Visual order of one line's tokens (word-level bidi: runs of the other direction keep their own order).
  const visual = (line, rtl) => {
    const runs = [];
    for (const t of line) {
      const dir = t.space ? null : t.ar ? 'r' : (/[A-Za-z]/.test(t.text) ? 'l' : null);
      const last = runs[runs.length - 1];
      if (last && (dir === null || last.dir === dir || last.dir === null)) { last.toks.push(t); if (dir) last.dir ??= dir; } else runs.push({ dir, toks: [t] });
    }
    const base = rtl ? 'r' : 'l';
    for (const r of runs) { r.dir ??= base; if (r.dir === 'r') r.toks.reverse(); }
    if (rtl) runs.reverse();
    return runs.flatMap((r) => r.toks);
  };
  const drawLine = (line, size, x0, width, rtl, color = '0.1 0.1 0.1') => {
    const toks = visual(line, rtl);
    const total = toks.reduce((a, t) => a + measure(t, size), 0);
    let x = rtl ? x0 + width - total : x0;
    const base = y - size;
    for (const t of toks) {
      const tw = measure(t, size);
      if (!t.space) {
        if (t.ar) {
          const k = size / naskh().upm; let pen = x;
          // ActualText: copy, search and screen readers get the real word (one glyph shape serves several letters in this font).
          ops.push(`/Span << /ActualText ${utf16Hex(t.text)} >> BDC BT /F4 ${n2(size)} Tf ${color} rg`);
          for (const g of t.glyphs) { ops.push(`1 0 0 1 ${n2(pen + g.xo * k)} ${n2(base + g.yo * k)} Tm <${g.g.toString(16).padStart(4, '0')}> Tj`); pen += g.adv * k; }
          ops.push('ET EMC');
        } else {
          const font = t.code ? 'F3' : t.b ? 'F2' : 'F1';
          const c = t.href ? '0.05 0.33 0.75' : t.code ? '0.35 0.1 0.1' : color;
          ops.push(`BT /${font} ${n2(size)} Tf ${c} rg 1 0 0 1 ${n2(x)} ${n2(base)} Tm ${hexWin(t.text)} Tj ET`);
          if (t.i && !t.code) ops.push(`${c} RG 0.4 w ${n2(x)} ${n2(base - 1.5)} m ${n2(x + tw)} ${n2(base - 1.5)} l S`);   // italic shown as a thin underline (standard italic fonts would need more font objects)
        }
      }
      x += tw;
    }
  };
  const ensure = (h) => { if (y - h < A4.m) newPage(); };
  const rtlOf = (s) => { const m = /[A-Za-z\u0600-\u06FF\u0750-\u077F]/.exec(s); return !!m && ARABIC.test(m[0]); };
  const paragraph = (text, st, { indent = 0, marker = null, spans = null, color } = {}) => {
    const sp = spans || inlineSpans(text).map((s) => ({ ...s, b: s.b || st.bold }));
    const rtl = rtlOf(text);
    const lines = wrap(tokenize(sp), st.size, W - indent);
    const lh = st.size * LH;
    lines.forEach((ln, k) => {
      ensure(lh);
      if (k === 0 && marker) {
        const mt = tokenize([{ text: marker, b: false }]);
        const mw = mt.reduce((a, t) => a + measure(t, st.size), 0);
        drawLine(mt, st.size, rtl ? A4.m + W - indent + 4 : A4.m + indent - mw - 4, mw, false);
      }
      drawLine(ln, st.size, rtl ? A4.m : A4.m + indent, W - indent, rtl, color);
      y -= lh;
    });
    y -= st.after || 0;
  };

  // --- title
  paragraph(title, { size: 22, bold: true, after: 2 });
  if (subtitle) paragraph(subtitle, { size: 9, after: 4 }, { color: '0.45 0.45 0.45' });
  ops.push(`0.8 0.8 0.8 RG 0.6 w ${A4.m} ${n2(y)} m ${A4.m + W} ${n2(y)} l S`); y -= 12;

  for (const b of parseBlocks(markdown)) {
    if (b.t === 'h') { const st = STYLE[`h${Math.min(3, b.level)}`]; y -= st.before; ensure(st.size * LH * 2); paragraph(b.text, st); }
    else if (b.t === 'p') paragraph(b.text, STYLE.p);
    else if (b.t === 'li') paragraph(b.text, STYLE.li, { indent: 16 + b.depth * 14, marker: b.marker });
    else if (b.t === 'quote') { const y0 = y; paragraph(b.text, STYLE.quote, { indent: 14, color: '0.35 0.35 0.35' }); if (pages[pages.length - 1] === ops && y0 > y) ops.push(`0.75 0.75 0.75 RG 2 w ${A4.m + 4} ${n2(y0)} m ${A4.m + 4} ${n2(y + STYLE.quote.after)} l S`); }
    else if (b.t === 'hr') { ensure(12); ops.push(`0.8 0.8 0.8 RG 0.6 w ${A4.m} ${n2(y - 5)} m ${A4.m + W} ${n2(y - 5)} l S`); y -= 12; }
    else if (b.t === 'code') {
      const size = 9; const lh = size * 1.35; const per = Math.floor((W - 12) / (size * 0.6));
      const rows = b.lines.flatMap((l) => { const s = l.replace(/\t/g, '    '); const out = []; for (let k = 0; k < Math.max(1, s.length); k += per) out.push(s.slice(k, k + per)); return out; });
      y -= 2;
      for (const r of rows) {
        ensure(lh);
        ops.push(`0.96 0.96 0.96 rg ${A4.m} ${n2(y - lh)} ${n2(W)} ${n2(lh)} re f`);
        const toks = ARABIC.test(r) ? tokenize([{ text: r, code: true }]) : [{ text: latin(r, stats), code: true }];
        drawLine(toks, size, A4.m + 6, W - 12, false);
        y -= lh;
      }
      y -= 8;
    } else if (b.t === 'table') {
      const cols = Math.max(...b.rows.map((r) => r.length)); const cw = W / cols; const st = STYLE.cell; const lh = st.size * LH;
      b.rows.forEach((row, ri) => {
        const cellLines = Array.from({ length: cols }, (_, c) => { const t = row[c] ?? ''; return { rtl: rtlOf(t), lines: wrap(tokenize(inlineSpans(t).map((s) => ({ ...s, b: s.b || ri === 0 }))), st.size, cw - 8) }; });
        const h = Math.max(1, ...cellLines.map((c) => c.lines.length)) * lh + 6;
        ensure(h);
        if (ri === 0) ops.push(`0.94 0.94 0.94 rg ${A4.m} ${n2(y - h)} ${n2(W)} ${n2(h)} re f`);
        ops.push(`0.8 0.8 0.8 RG 0.5 w ${A4.m} ${n2(y - h)} ${n2(W)} ${n2(h)} re S`);
        for (let c = 1; c < cols; c++) ops.push(`${n2(A4.m + c * cw)} ${n2(y)} m ${n2(A4.m + c * cw)} ${n2(y - h)} l S`);
        const y0 = y;
        cellLines.forEach((cl, c) => { y = y0 - 3; for (const ln of cl.lines) { drawLine(ln, st.size, A4.m + c * cw + 4, cw - 8, cl.rtl); y -= lh; } });
        y = y0 - h;
      });
      y -= 10;
    }
  }

  // --- assemble
  const objs = []; const add = (o) => { objs.push(o); return objs.length; };
  const stream = (dict, data) => Buffer.concat([Buffer.from(`<< ${dict} /Length ${data.length} >>\nstream\n`, 'latin1'), data, Buffer.from('\nendstream', 'latin1')]);
  const catalog = add(null); const pagesObj = add(null);
  const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const f3 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>');
  let f4 = null;
  if (stats.arabic) {
    const T = naskh(); const k = 1000 / T.upm;
    const widths = new Map(); const uni = new Map();
    for (const [cp, e] of Object.entries(T.chars)) for (const f of ['i', 'n', 'm', 'f']) for (const g of e[f]) { widths.set(g[0], g[1]); if (g[1] > 0 && !uni.has(g[0])) uni.set(g[0], Number(cp)); }
    for (const v of Object.values(T.lig)) for (const f of ['i', 'f']) for (const g of v[f]) widths.set(g[0], g[1]);
    const file = add(stream(`/Length1 ${T.ttf.length} /Filter /FlateDecode`, zlib.deflateSync(T.ttf)));
    const desc = add(`<< /Type /FontDescriptor /FontName /AAAAAA+NotoNaskhArabic /Flags 4 /FontBBox [-600 -900 2000 1600] /ItalicAngle 0 /Ascent ${Math.round(T.asc * k)} /Descent ${Math.round(T.desc * k)} /CapHeight 700 /StemV 80 /FontFile2 ${file} 0 R >>`);
    const w = [...widths].sort((a, b) => a[0] - b[0]).map(([g, a]) => `${g} [${Math.round(a * k)}]`).join(' ');
    const cid = add(`<< /Type /Font /Subtype /CIDFontType2 /BaseFont /AAAAAA+NotoNaskhArabic /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${desc} 0 R /DW 0 /W [${w}] /CIDToGIDMap /Identity >>`);
    const entries = [...uni].map(([g, cp]) => `<${g.toString(16).padStart(4, '0')}> <${cp.toString(16).padStart(4, '0')}>`);
    let cmap = '/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def /CMapName /Adobe-Identity-UCS def /CMapType 2 def 1 begincodespacerange <0000> <FFFF> endcodespacerange\n';
    for (let i = 0; i < entries.length; i += 100) { const part = entries.slice(i, i + 100); cmap += `${part.length} beginbfchar\n${part.join('\n')}\nendbfchar\n`; }
    cmap += 'endcmap CMapName currentdict /CMap defineresource pop end end';
    const toUni = add(stream('/Filter /FlateDecode', zlib.deflateSync(Buffer.from(cmap, 'latin1'))));
    f4 = add(`<< /Type /Font /Subtype /Type0 /BaseFont /AAAAAA+NotoNaskhArabic /Encoding /Identity-H /DescendantFonts [${cid} 0 R] /ToUnicode ${toUni} 0 R >>`);
  }
  const info = add(`<< /Title ${utf16Hex(title.slice(0, 200))} /Producer (Approx AI) /Creator (Approx AI) >>`);
  const kids = [];
  pages.forEach((p, i) => {
    p.push(`BT /F1 8 Tf 0.55 0.55 0.55 rg 1 0 0 1 ${n2(A4.w / 2 - 14)} 28 Tm ${hexWin(`${i + 1} / ${pages.length}`)} Tj ET`);
    const content = add(stream('/Filter /FlateDecode', zlib.deflateSync(Buffer.from(p.join('\n'), 'latin1'))));
    kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${A4.w} ${A4.h}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R /F3 ${f3} 0 R${f4 ? ` /F4 ${f4} 0 R` : ''} >> >> /Contents ${content} 0 R >>`));
  });
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objs[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  const chunks = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')]; let len = chunks[0].length; const offsets = [];
  objs.forEach((o, i) => { offsets.push(len); const b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`, 'latin1'), Buffer.isBuffer(o) ? o : Buffer.from(o, 'latin1'), Buffer.from('\nendobj\n', 'latin1')]); chunks.push(b); len += b.length; });
  chunks.push(Buffer.from(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${len}\n%%EOF\n`, 'latin1'));
  const out = Buffer.concat(chunks);
  out.stats = stats;
  return out;
}

// ============================================================ XLSX
const xml = (s) => String(s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const colName = (i) => { let s = ''; let n = i + 1; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };
// Functions both the Approx sheet engine and Excel know, so a formula can stay a live Excel formula.
const EXCEL_FN = new Set('SUM AVERAGE MIN MAX COUNT COUNTA COUNTIF SUMIF AVERAGEIF ROUND ROUNDUP ROUNDDOWN ABS SQRT POWER MOD INT IF AND OR NOT IFERROR CONCATENATE CONCAT LEN UPPER LOWER TRIM LEFT RIGHT MID PRODUCT MEDIAN TODAY NOW TEXT VALUE'.split(' '));

/**
 * sheets: [{ name, rows: [[cell]] }] where a cell is a string, number, boolean, null, or { v, f } (value + Excel
 * formula). The first row of each sheet is bold. Returns a Buffer (.xlsx).
 */
export function rowsToXlsx(sheets, { title = 'Workbook' } = {}) {
  const used = new Set();
  const names = sheets.map((s, i) => {
    let n = String(s.name || `Sheet${i + 1}`).replace(/[[\]:*?/\\]/g, ' ').trim().slice(0, 31) || `Sheet${i + 1}`;
    let k = 2; while (used.has(n.toLowerCase())) n = `${n.slice(0, 28)} ${k++}`;
    used.add(n.toLowerCase()); return n;
  });
  const files = [];
  sheets.forEach((s, si) => {
    const widths = [];
    const rowsXml = s.rows.map((row, r) => `<row r="${r + 1}">${row.map((cell, c) => {
      if (cell === null || cell === undefined || cell === '') return '';
      const ref = `${colName(c)}${r + 1}`; const st = r === 0 && s.header !== false ? ' s="1"' : '';
      const { v, f } = typeof cell === 'object' ? cell : { v: cell };
      widths[c] = Math.max(widths[c] || 8, Math.min(60, String(v ?? '').length + 2));
      const fx = f ? `<f>${xml(f)}</f>` : '';
      if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}"${st}>${fx}<v>${v}</v></c>`;
      if (typeof v === 'boolean') return `<c r="${ref}"${st} t="b">${fx}<v>${v ? 1 : 0}</v></c>`;
      if (f) return `<c r="${ref}"${st} t="str">${fx}<v>${xml(v ?? '')}</v></c>`;
      return `<c r="${ref}"${st} t="inlineStr"><is><t xml:space="preserve">${xml(v)}</t></is></c>`;
    }).join('')}</row>`).join('');
    const cols = widths.length ? `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w || 8}" customWidth="1"/>`).join('')}</cols>` : '';
    const freeze = s.header !== false && s.rows.length > 1 ? '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' : '';
    files.push({ name: `xl/worksheets/sheet${si + 1}.xml`, data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${freeze}${cols}<sheetData>${rowsXml}</sheetData></worksheet>` });
  });
  const ct = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`;
  return zip([
    { name: '[Content_Types].xml', data: ct },
    { name: '_rels/.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>' },
    { name: 'docProps/core.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${xml(title)}</dc:title><dc:creator>Approx AI</dc:creator></cp:coreProperties>` },
    { name: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${names.map((n, i) => `<sheet name="${xml(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
    { name: 'xl/styles.xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>' },
    ...files,
  ]);
}

/** An Approx sheet (stored JSON) → .xlsx with computed values; formulas Excel also understands stay live formulas. */
export function sheetToXlsx(content, { title = 'Sheet' } = {}) {
  const s = normalizeSheet(content);
  const { get } = evaluateSheet(s.cells);
  let maxR = 0; let maxC = 0;
  for (const k of Object.keys(s.cells)) { const p = parseRef(k); maxR = Math.max(maxR, p.r + 1); maxC = Math.max(maxC, p.c + 1); }
  const rows = [];
  for (let r = 0; r < maxR; r++) {
    const row = [];
    for (let c = 0; c < maxC; c++) {
      const ref = refName(c, r); const raw = s.cells[ref]; const v = get(ref);
      const val = v && typeof v === 'object' ? v.code : v;   // errors show their code (#DIV/0! …)
      const fns = typeof raw === 'string' && raw.startsWith('=') ? [...raw.toUpperCase().matchAll(/([A-Z][A-Z0-9.]*)\s*\(/g)].map((m) => m[1]) : null;
      row.push(fns && fns.every((f) => EXCEL_FN.has(f)) && !(v && typeof v === 'object') ? { v: val, f: raw.slice(1) } : val);
    }
    rows.push(row);
  }
  return rowsToXlsx([{ name: title, rows, header: false }], { title });
}

/** RFC 4180 CSV → rows (numbers stay numbers). */
export function parseCsv(text) {
  const rows = []; let row = []; let cur = ''; let q = false; const s = String(text ?? '').replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) { if (ch === '"') { if (s[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; continue; }
    if (ch === '"' && cur === '') q = true;
    else if (ch === ',') { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && s[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; }
    else cur += ch;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows.map((r) => r.map((v) => (/^-?\d+(\.\d+)?$/.test(v.trim()) && v.trim().length < 16 ? Number(v) : v)));
}
export const csvToXlsx = (text, { title = 'Data' } = {}) => rowsToXlsx([{ name: title, rows: parseCsv(text) }], { title });

/** Markdown tables → one sheet each (for "export as Excel" of a document or chat). Null if there are none. */
export function markdownTablesToXlsx(markdown, { title = 'Tables' } = {}) {
  const tables = parseBlocks(markdown).filter((b) => b.t === 'table');
  if (!tables.length) return null;
  return rowsToXlsx(tables.map((t, i) => ({ name: tables.length > 1 ? `Table ${i + 1}` : title, rows: t.rows.map((r) => r.map((c) => { const p = plain(c); return /^-?\d+(\.\d+)?$/.test(p) && p.length < 16 ? Number(p) : p; })) })), { title });
}

// ============================================================ shared download helper
export const MIME = {
  pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  zip: 'application/zip', csv: 'text/csv; charset=utf-8', json: 'application/json; charset=utf-8', md: 'text/markdown; charset=utf-8',
  html: 'text/html; charset=utf-8', txt: 'text/plain; charset=utf-8',
};
/** Send a file as an attachment with the right type; the sandbox CSP keeps an HTML export inert if opened from here. */
export function sendFile(res, data, name, ext) {
  const body = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    // A plain ASCII name for older clients, and the exact UTF-8 name (Urdu titles) for everyone else (RFC 6266).
    'Content-Disposition': `attachment; filename="${name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`,
    'Content-Length': body.length, 'Cache-Control': 'private, no-store',
    'Content-Security-Policy': "default-src 'none'; sandbox", 'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}
export { zip };
