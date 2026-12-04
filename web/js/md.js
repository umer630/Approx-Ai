// Safe Markdown → HTML. Text is HTML-escaped FIRST; only a whitelist of constructs is produced and links are limited
// to http(s), so model output cannot inject markup. Supports headings (1–6), paragraphs with line breaks, nested
// bullet / numbered / task lists, tables (with alignment), multi-line blockquotes, rules, bold / italic / strike,
// inline code, fenced code blocks (also unclosed while streaming) and maths ($…$, $$…$$, \(…\), \[…\]) rendered by a
// bundled copy of KaTeX that is loaded only when a message contains maths.
export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const RTL = /[؀-ۿ]/;
const SLOT = (kind, n) => `\u0000${kind}${n}\u0000`;
const SLOT_RE = /\u0000([CIMD])(\d+)\u0000/g;

function inline(s) {
  return s
    .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^\w])__(?=\S)([\s\S]*?\S)__(?!\w)/g, '$1<strong>$2</strong>')
    .replace(/(^|[^*\w])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?!\*)/g, '$1<em>$2</em>')
    .replace(/(^|[^\w])_(?=[^\s_])([^_\n]*?[^\s_])_(?!\w)/g, '$1<em>$2</em>')
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, t, u) => `<a href="${u}" target="_blank" rel="noopener noreferrer nofollow">${t}</a>`)
    .replace(/(^|[\s(])(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"])/g, (_, pre, u) => `${pre}<a href="${u}" target="_blank" rel="noopener noreferrer nofollow">${u}</a>`);
}

// ---------- block parsing ----------
const LIST_RE = /^(\s*)([-*+•]|\d{1,9}[.)])\s+(.*)$/;
const indentOf = (s) => s.replace(/\t/g, '    ').length;

function renderList(lines) {
  // lines: [{ indent, ordered, start, text }]; builds nested lists from indentation.
  const root = { children: [] };
  const stack = [{ indent: -1, node: root }];
  for (const l of lines) {
    if (l.cont != null) {   // continuation text of the previous item
      const top = stack[stack.length - 1].node; const last = top.items?.[top.items.length - 1];
      if (last) last.text += `<br>${inline(l.cont)}`;
      continue;
    }
    while (stack.length > 1 && l.indent < stack[stack.length - 1].indent) stack.pop();
    let top = stack[stack.length - 1];
    if (l.indent > top.indent && (top.indent === -1 || top.node.items)) {
      const parentItem = top.node.items?.[top.node.items.length - 1];
      const list = { ordered: l.ordered, start: l.start, items: [] };
      (parentItem ? (parentItem.sub ||= []) : root.children).push(list);
      stack.push({ indent: l.indent, node: list }); top = stack[stack.length - 1];
    } else if (top.node.ordered !== l.ordered && l.indent === top.indent) {
      stack.pop();
      const list = { ordered: l.ordered, start: l.start, items: [] };
      const parent = stack[stack.length - 1];
      const parentItem = parent.node.items?.[parent.node.items.length - 1];
      (parentItem ? (parentItem.sub ||= []) : root.children).push(list);
      stack.push({ indent: l.indent, node: list }); top = stack[stack.length - 1];
    }
    let text = inline(l.text); let cls = '';
    const task = /^\[([ xX])\]\s+(.*)$/.exec(l.text);
    if (task) { text = `<input type="checkbox" disabled${task[1] !== ' ' ? ' checked' : ''}> ${inline(task[2])}`; cls = ' class="task"'; }
    top.node.items.push({ text, cls });
  }
  const emit = (list) => {
    const tag = list.ordered ? 'ol' : 'ul';
    const start = list.ordered && list.start !== 1 ? ` start="${list.start}"` : '';
    return `<${tag}${start}>${list.items.map((i) => `<li${i.cls}>${i.text}${(i.sub || []).map(emit).join('')}</li>`).join('')}</${tag}>`;
  };
  return root.children.map(emit).join('');
}

function splitRow(line) {
  let t = line.trim();
  if (t.startsWith('|')) t = t.slice(1);
  if (t.endsWith('|') && !t.endsWith('\\|')) t = t.slice(0, -1);
  return t.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
}
const SEP_RE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

function blocks(text) {
  const lines = text.split('\n');
  const out = [];
  let para = [];
  const flushPara = () => { if (para.length) { const t = para.join('<br>'); out.push(`<p${RTL.test(t) ? ' dir="rtl"' : ''}>${inline(t)}</p>`); para = []; } };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let m;
    if ((m = /^\s*\u0000([CD])(\d+)\u0000\s*$/.exec(line))) { flushPara(); out.push(`\u0000${m[1]}${m[2]}\u0000`); continue; }
    if ((m = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line))) { flushPara(); const n = m[1].length; out.push(`<h${n}>${inline(m[2])}</h${n}>`); continue; }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) { flushPara(); out.push('<hr>'); continue; }
    if (/^\s{0,3}&gt;/.test(line)) {
      flushPara();
      const q = [];
      while (i < lines.length && /^\s{0,3}&gt;/.test(lines[i])) { q.push(lines[i].replace(/^\s{0,3}&gt;\s?/, '')); i++; }
      i--; out.push(`<blockquote>${blocks(q.join('\n'))}</blockquote>`); continue;
    }
    if (line.includes('|') && SEP_RE.test(lines[i + 1] || '') && /\|/.test(lines[i + 1] || '') && (lines[i + 1] || '').includes('-')) {
      flushPara();
      const head = splitRow(line);
      const align = splitRow(lines[i + 1]).map((c) => (/^:-+:$/.test(c) ? 'center' : /-+:$/.test(c) ? 'right' : /^:-+/.test(c) ? 'left' : ''));
      const cell = (tag, c, k) => `<${tag}${align[k] ? ` class="al-${align[k]}"` : ''}>${inline(c)}</${tag}>`;
      let html = `<div class="table-wrap"><table><thead><tr>${head.map((c, k) => cell('th', c, k)).join('')}</tr></thead><tbody>`;
      i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) { html += `<tr>${splitRow(lines[i]).map((c, k) => cell('td', c, k)).join('')}</tr>`; i++; }
      i--; out.push(`${html}</tbody></table></div>`); continue;
    }
    if (LIST_RE.test(line)) {
      flushPara();
      const items = [];
      while (i < lines.length) {
        const l = lines[i];
        const lm = LIST_RE.exec(l);
        if (lm) { const ordered = /\d/.test(lm[2]); items.push({ indent: indentOf(lm[1]), ordered, start: ordered ? parseInt(lm[2], 10) : 1, text: lm[3] }); i++; continue; }
        if (l.trim() && /^\s{2,}/.test(l) && items.length) { items.push({ cont: l.trim() }); i++; continue; }
        // a blank line followed by another item continues the same list
        if (!l.trim() && LIST_RE.test(lines[i + 1] || '')) { i++; continue; }
        break;
      }
      i--; out.push(renderList(items)); continue;
    }
    if (!line.trim()) { flushPara(); continue; }
    para.push(line);
  }
  flushPara();
  return out.join('\n');
}

export function markdown(src) {
  const code = []; const icode = []; const math = [];
  let s = String(src ?? '').replace(/\r\n?/g, '\n');
  // 1) fenced code (``` or ~~~); an unclosed fence while streaming runs to the end
  s = s.replace(/(^|\n)[ \t]*(```|~~~)[ \t]*([\w+#.-]*)[^\n]*\n([\s\S]*?)(?:\n[ \t]*\2[ \t]*(?=\n|$)|$)/g, (_, pre, _f, lang, body) => {
    code.push({ lang, code: body.replace(/\n$/, '') }); return `${pre}${SLOT('C', code.length - 1)}`;
  });
  // 2) inline code (protects $ and markup inside it)
  s = s.replace(/(`+)([^`\n]|[^`\n][\s\S]*?[^`])\1(?!`)/g, (_, _t, c) => { icode.push(c.trim() ? c.replace(/^ (.*) $/, '$1') : c); return SLOT('I', icode.length - 1); });
  // 3) maths: display first, then inline. "$5 and $10" is not maths (a digit follows the closing $ / space after opening $).
  s = s.replace(/\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]/g, (_, a, b) => { math.push({ tex: (a ?? b).trim(), display: true }); return `\n${SLOT('D', math.length - 1)}\n`; });
  s = s.replace(/\\\(([\s\S]+?)\\\)|(^|[^\\$\w])\$(?=[^\s$])((?:\\\$|[^$\n])+?)(?<=[^\s\\])\$(?![\d$\w])/g, (m, a, pre, b) => {
    if (a != null) { math.push({ tex: a.trim(), display: false }); return SLOT('M', math.length - 1); }
    math.push({ tex: b, display: false }); return `${pre}${SLOT('M', math.length - 1)}`;
  });
  const html = blocks(esc(s));
  return html.replace(SLOT_RE, (_, kind, n) => {
    if (kind === 'C') { const b = code[+n]; return `<pre><div class="code-head"><span>${esc(b.lang || 'code')}</span><button type="button" data-copy-code>Copy</button></div><code${b.lang ? ` class="lang-${esc(b.lang)}"` : ''}>${esc(b.code)}</code></pre>`; }
    if (kind === 'I') return `<code>${esc(icode[+n])}</code>`;
    const mth = math[+n];
    return mth.display ? `<div class="math math-display" data-tex="${esc(mth.tex)}">${esc(mth.tex)}</div>` : `<span class="math" data-tex="${esc(mth.tex)}">${esc(mth.tex)}</span>`;
  });
}

// ---------- maths rendering (KaTeX, bundled under /vendor/katex, loaded on first use) ----------
let katexLoad = null;
function loadKatex() {
  if (window.katex) return Promise.resolve(window.katex);
  if (katexLoad) return katexLoad;
  katexLoad = new Promise((resolve, reject) => {
    const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = '/vendor/katex/katex.min.css'; document.head.append(css);
    const js = document.createElement('script'); js.src = '/vendor/katex/katex.min.js'; js.async = true;
    js.onload = () => (window.katex ? resolve(window.katex) : reject(new Error('KaTeX missing')));
    js.onerror = () => { katexLoad = null; reject(new Error('KaTeX failed to load')); };
    document.head.append(js);
  });
  return katexLoad;
}
/** Typesets every not-yet-rendered maths element under `root`. Unrenderable TeX stays visible as source. */
export function renderMath(root) {
  const nodes = root?.querySelectorAll?.('.math:not([data-done])');
  if (!nodes?.length) return Promise.resolve(0);
  return loadKatex().then((k) => {
    for (const el of nodes) {
      if (!el.isConnected && !root.contains(el)) continue;
      try { k.render(el.dataset.tex, el, { displayMode: el.classList.contains('math-display'), throwOnError: false, strict: 'ignore', output: 'htmlAndMathml' }); el.dataset.done = '1'; }
      catch { el.classList.add('math-error'); }
    }
    return nodes.length;
  }).catch(() => 0);
}
