// Approx Slides — the presentation model shared by the browser editor and the server exporters (PPTX and PDF).
// One layout function (slideBoxes) places every element on a 960 × 540 pt canvas (16:9, 13.333 × 7.5 in), so the
// editor preview, the PowerPoint file and the PDF all use the same positions, font sizes and line breaks.
// No DOM and no Node APIs, so the same file runs in both places.

export const W = 960;
export const H = 540;
export const MAX_SLIDES = 100;
export const MAX_TEXT = 5000;
export const MAX_TITLE = 300;
export const MAX_IMAGE_BYTES = 1_500_000;

/** Brand themes: green, white and black only. */
export const THEMES = {
  light: { name: 'Light', bg: 'FFFFFF', text: '111111', muted: '4B5563', accent: '0E9F55' },
  paper: { name: 'Soft', bg: 'F3F6F4', text: '0A0A0A', muted: '3F4A44', accent: '0B8547' },
  dark: { name: 'Dark', bg: '0B0F0C', text: 'FFFFFF', muted: 'C8D1CB', accent: '22C55E' },
  green: { name: 'Green', bg: '0A7A41', text: 'FFFFFF', muted: 'DCFCE7', accent: 'FFFFFF' },
};

export const LAYOUTS = {
  title: { name: 'Title', fields: ['title', 'body'] },
  content: { name: 'Title and text', fields: ['title', 'body'] },
  two: { name: 'Two columns', fields: ['title', 'body', 'body2'] },
  image: { name: 'Text and image', fields: ['title', 'body', 'image'] },
  section: { name: 'Section', fields: ['title', 'body'] },
};

export class SlidesError extends Error {}

// ---------- validation ----------
const clean = (v, max) => String(v ?? '').replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').slice(0, max);

function b64bytes(b64) {
  if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(b64, 'base64'));
  const s = atob(b64); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u;
}

/** Image type and pixel size from the file header (PNG IHDR or JPEG SOF); null for anything else. */
export function imageInfo(u) {
  if (u.length > 33 && u[0] === 0x89 && u[1] === 0x50 && u[2] === 0x4e && u[3] === 0x47) {
    const dv = new DataView(u.buffer, u.byteOffset, u.byteLength);
    return { type: 'png', w: dv.getUint32(16), h: dv.getUint32(20), depth: u[24], color: u[25], interlace: u[28] };
  }
  if (u.length > 4 && u[0] === 0xff && u[1] === 0xd8) {
    let i = 2;
    while (i + 9 < u.length) {
      if (u[i] !== 0xff) { i++; continue; }
      const m = u[i + 1];
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
      const len = (u[i + 2] << 8) | u[i + 3];
      if ((m >= 0xc0 && m <= 0xcf) && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        return { type: 'jpeg', h: (u[i + 5] << 8) | u[i + 6], w: (u[i + 7] << 8) | u[i + 8], comps: u[i + 9] };
      }
      i += 2 + len;
    }
  }
  return null;
}

/** Decode and check an image data URL. Only 8-bit, non-interlaced PNG and baseline/progressive JPEG are accepted. */
export function parseImage(src) {
  const m = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(String(src || ''));
  if (!m) throw new SlidesError('Images must be PNG or JPEG');
  const bytes = b64bytes(m[2]);
  if (bytes.length > MAX_IMAGE_BYTES) throw new SlidesError('An image is too large (max 1.5 MB)');
  const info = imageInfo(bytes);
  if (!info || info.type !== m[1] || !info.w || !info.h || info.w > 8000 || info.h > 8000) throw new SlidesError('An image could not be read');
  if (info.type === 'png' && (info.depth !== 8 || info.interlace !== 0 || ![0, 2, 3, 4, 6].includes(info.color))) throw new SlidesError('Use an 8-bit PNG or a JPEG image');
  if (info.type === 'jpeg' && ![1, 3].includes(info.comps)) throw new SlidesError('Use an RGB or greyscale JPEG image');
  return { ...info, bytes };
}

let seq = 0;
export const newSlideId = () => `s${Date.now().toString(36)}${(seq++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export function blankDeck(title = '') {
  return { theme: 'light', slides: [{ id: newSlideId(), layout: 'title', title: clean(title, MAX_TITLE), body: '', body2: '', image: null }] };
}

/** Validate and normalise a deck (object or JSON string). Throws SlidesError with a readable message. */
export function normalizeDeck(input) {
  let d = input;
  if (typeof d === 'string') { if (!d.trim()) return blankDeck(); try { d = JSON.parse(d); } catch { throw new SlidesError('Presentation data is not valid JSON'); } }
  if (!d || typeof d !== 'object' || !Array.isArray(d.slides)) throw new SlidesError('Presentation data must have a list of slides');
  if (d.slides.length > MAX_SLIDES) throw new SlidesError(`A presentation has at most ${MAX_SLIDES} slides`);
  const theme = THEMES[d.theme] ? d.theme : 'light';
  const ids = new Set();
  const slides = d.slides.map((s, i) => {
    if (!s || typeof s !== 'object') throw new SlidesError(`Slide ${i + 1} is not valid`);
    let id = /^[A-Za-z0-9_-]{1,40}$/.test(s.id || '') && !ids.has(s.id) ? s.id : `s${i + 1}x${ids.size}`;
    ids.add(id);
    const layout = LAYOUTS[s.layout] ? s.layout : 'content';
    let image = null;
    if (s.image && s.image.src) {
      const info = parseImage(s.image.src);
      image = { src: s.image.src, w: info.w, h: info.h, alt: clean(s.image.alt, 300) };
    }
    return { id, layout, title: clean(s.title, MAX_TITLE), body: clean(s.body, MAX_TEXT), body2: clean(s.body2, MAX_TEXT), image };
  });
  return { theme, slides };
}

// ---------- text measurement (Helvetica / Arial metrics, 1/1000 em) ----------
const REG = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
const BOLD = [278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584];
const SPECIAL = { '•': 350, '–': 556, '—': 1000, '…': 1000, '‘': 222, '’': 222, '“': 333, '”': 333, '€': 556, '\t': 556 };
export function textWidth(str, size, bold = false) {
  const t = bold ? BOLD : REG; let w = 0;
  for (const ch of str) { const c = ch.codePointAt(0); w += c >= 32 && c <= 126 ? t[c - 32] : SPECIAL[ch] ?? (c > 0x2e7f ? 1000 : 556); }
  return (w / 1000) * size;
}

export const LINE = 1.2; // line height as a multiple of the font size
const PARA_GAP = 0.35; // extra space after a paragraph, × font size
export const BULLET_INDENT = 1.1; // bullet indent, × font size

/** Split body text into paragraphs; "- ", "* " or "• " at the start of a line makes a bullet. */
export function paragraphs(text) {
  return String(text || '').split('\n').map((line) => {
    const m = /^\s*(?:[-*•])\s+(.*)$/.exec(line);
    return m ? { text: m[1], bullet: true } : { text: line.trim(), bullet: false };
  });
}

function wrap(text, width, size, bold) {
  if (!text) return [''];
  const out = []; let cur = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = cur ? `${cur} ${word}` : word;
    if (textWidth(next, size, bold) <= width) { cur = next; continue; }
    if (cur) out.push(cur);
    if (textWidth(word, size, bold) <= width) { cur = word; continue; }
    let piece = ''; // a word wider than the box is broken by characters
    for (const ch of word) { if (textWidth(piece + ch, size, bold) > width && piece) { out.push(piece); piece = ch; } else piece += ch; }
    cur = piece;
  }
  out.push(cur);
  return out;
}

/**
 * The largest font size (from max down to min) at which the text fits the box, with its wrapped lines.
 * Returns { size, lines: [{ text, bullet, first, y }], overflow } — y is the line top relative to the box.
 */
export function fitText(text, w, h, { max = 24, min = 12, bold = false, paras } = {}) {
  const ps = paras || paragraphs(text);
  let best = null;
  for (let size = max; size >= min; size -= size > 28 ? 2 : 1) {
    const lines = []; let y = 0;
    ps.forEach((p, i) => {
      const indent = p.bullet ? size * BULLET_INDENT : 0;
      wrap(p.text, w - indent, size, bold).forEach((t, j) => { lines.push({ text: t, bullet: p.bullet && j === 0, indent, y }); y += size * LINE; });
      if (i < ps.length - 1) y += size * PARA_GAP;
    });
    best = { size, lines, height: y, overflow: y > h + 0.5 };
    if (!best.overflow) return best;
  }
  return best;
}

/** Fit an image of iw × ih inside a box, keeping its proportions, centred. */
export function containBox(iw, ih, x, y, w, h) {
  const s = Math.min(w / iw, h / ih); const cw = iw * s; const ch = ih * s;
  return { x: x + (w - cw) / 2, y: y + (h - ch) / 2, w: cw, h: ch };
}

/**
 * Every element of a slide, positioned on the 960 × 540 canvas:
 *   { type: 'rect', x, y, w, h, color }
 *   { type: 'text', role, x, y, w, h, size, bold, color, align, lines, paras, overflow }
 *   { type: 'image', x, y, w, h, src, alt }
 */
export function slideBoxes(slide, themeKey) {
  const th = THEMES[themeKey] || THEMES.light;
  const out = [];
  const text = (role, value, x, y, w, h, opt) => {
    const paras = role === 'title' ? [{ text: String(value || '').replace(/\n+/g, ' '), bullet: false }] : paragraphs(value);
    const f = fitText(value, w, h, { ...opt, paras });
    out.push({ type: 'text', role, x, y, w, h, size: f.size, bold: !!opt.bold, color: opt.color, align: opt.align || 'l', lines: f.lines, paras, overflow: f.overflow, empty: !String(value || '').trim() });
  };
  const header = () => {
    text('title', slide.title, 60, 40, 840, 74, { max: 36, min: 18, bold: true, color: th.text });
    out.push({ type: 'rect', x: 60, y: 120, w: 64, h: 4, color: th.accent });
  };
  switch (slide.layout) {
    case 'title':
      out.push({ type: 'rect', x: 440, y: 160, w: 80, h: 6, color: th.accent });
      text('title', slide.title, 80, 186, 800, 130, { max: 54, min: 24, bold: true, color: th.text, align: 'c' });
      text('body', slide.body, 120, 330, 720, 110, { max: 24, min: 12, color: th.muted, align: 'c' });
      break;
    case 'section':
      out.push({ type: 'rect', x: 0, y: 0, w: 24, h: H, color: th.accent });
      out.push({ type: 'rect', x: 80, y: 196, w: 80, h: 6, color: th.accent });
      text('title', slide.title, 80, 220, 800, 120, { max: 48, min: 22, bold: true, color: th.text });
      text('body', slide.body, 80, 350, 800, 100, { max: 22, min: 12, color: th.muted });
      break;
    case 'two':
      header();
      text('body', slide.body, 60, 144, 402, 356, { max: 22, min: 11, color: th.text });
      text('body2', slide.body2, 498, 144, 402, 356, { max: 22, min: 11, color: th.text });
      break;
    case 'image': {
      header();
      text('body', slide.body, 60, 144, 390, 356, { max: 22, min: 11, color: th.text });
      const box = { x: 480, y: 144, w: 420, h: 356 };
      if (slide.image) out.push({ type: 'image', ...containBox(slide.image.w, slide.image.h, box.x, box.y, box.w, box.h), src: slide.image.src, alt: slide.image.alt || '' });
      else out.push({ type: 'placeholder', ...box });
      break;
    }
    default:
      header();
      text('body', slide.body, 60, 144, 840, 356, { max: 24, min: 11, color: th.text });
  }
  return out;
}

/** Plain-text outline of a deck (search index and the document assistant). */
export function deckOutline(deck) {
  const d = typeof deck === 'string' ? normalizeDeck(deck) : deck;
  return d.slides.map((s, i) => [`Slide ${i + 1}: ${s.title || '(untitled)'}`, s.body, s.body2, s.image?.alt ? `[Image: ${s.image.alt}]` : ''].filter((x) => x && x.trim()).join('\n')).join('\n\n');
}
