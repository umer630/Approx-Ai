// Approx Slides editor: thumbnails (add, duplicate, delete, reorder by drag or buttons), a live slide preview drawn
// from the same layout code the exporters use (slides.js), fields for the text, an image and the layout, themes,
// a full-screen presenter, and saving with version-conflict detection.
import { api } from './api.js';
import { h, icon, toast, confirmDialog } from './ui.js';
import { W, H, THEMES, LAYOUTS, LINE, MAX_SLIDES, MAX_IMAGE_BYTES, slideBoxes, normalizeDeck, newSlideId, parseImage } from './slides.js';

const MAX_DECK_CHARS = 3_200_000;
const hex = (c) => `#${c}`;
// Styles go through the CSSOM: the app's Content Security Policy blocks inline style attributes.
const hs = (tag, attrs = {}, ...kids) => { const { style, ...rest } = attrs; const el = h(tag, rest, ...kids); if (style) el.style.cssText = style; return el; };

/** Draw one slide as positioned elements on a 960 × 540 stage, scaled to `width` pixels. */
export function renderSlide(slide, theme, width, { onPick } = {}) {
  const th = THEMES[theme] || THEMES.light;
  const scale = width / W;
  const stage = hs('div', { class: 'slide-stage', style: `width:${W}px;height:${H}px;background:${hex(th.bg)};transform:scale(${scale})` });
  for (const el of slideBoxes(slide, theme)) {
    const pos = `left:${el.x}px;top:${el.y}px;width:${el.w}px;height:${el.h}px`;
    if (el.type === 'rect') stage.append(hs('div', { class: 'slide-rect', style: `${pos};background:${hex(el.color)}` }));
    else if (el.type === 'image') stage.append(hs('img', { class: 'slide-img', src: el.src, alt: el.alt || '', style: pos, draggable: 'false' }));
    else if (el.type === 'placeholder') stage.append(hs('div', { class: 'slide-ph', style: `${pos};color:${hex(th.muted)};border-color:${hex(th.muted)}`, 'data-field': 'image', onclick: onPick ? () => onPick('image') : null }, 'Image'));
    else if (el.type === 'text') {
      const box = hs('div', { class: `slide-text${el.empty ? ' empty' : ''}${onPick ? ' pick' : ''}`, 'data-field': el.role, style: `${pos};font-size:${el.size}px;${el.bold ? 'font-weight:700;' : ''}color:${hex(el.color)}`, onclick: onPick ? () => onPick(el.role) : null });
      if (el.empty) box.append(hs('span', { class: 'slide-hint', style: `color:${hex(th.muted)};font-size:${Math.min(el.size, 22)}px` }, el.role === 'title' ? 'Title' : 'Text'));
      for (const ln of el.lines) {
        const st = `top:${ln.y}px;height:${el.size * LINE}px;line-height:${el.size * LINE}px`;
        if (ln.bullet) box.append(hs('span', { class: 'slide-line', style: `${st};left:0` }, '•'));
        if (ln.text) box.append(hs('span', { class: 'slide-line', style: el.align === 'c' ? `${st};left:0;right:0;text-align:center` : `${st};left:${ln.indent}px` }, ln.text));
      }
      stage.append(box);
    }
  }
  return hs('div', { class: 'slide-frame', style: `width:${width}px;height:${(width * H) / W}px` }, stage);
}

/** Read an image file, scale it to at most 1600 px and return a PNG or JPEG data URL under the size limit. */
async function imageFromFile(file) {
  if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) throw new Error('Choose a PNG, JPEG, WebP or GIF image');
  if (file.size > 20_000_000) throw new Error('Images up to 20 MB can be added');
  const bmp = await createImageBitmap(file);
  let max = 1600;
  for (let attempt = 0; attempt < 5; attempt++, max = Math.round(max * 0.75)) {
    const s = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(bmp.width * s)); c.height = Math.max(1, Math.round(bmp.height * s));
    const g = c.getContext('2d'); g.drawImage(bmp, 0, 0, c.width, c.height);
    let alpha = false;
    if (file.type !== 'image/jpeg') { const px = g.getImageData(0, 0, c.width, c.height).data; for (let i = 3; i < px.length; i += 4) if (px[i] < 255) { alpha = true; break; } }
    const url = c.toDataURL(alpha ? 'image/png' : 'image/jpeg', 0.85);
    if ((url.length - url.indexOf(',') - 1) * 0.75 <= MAX_IMAGE_BYTES * 0.9) { parseImage(url); return url; }
  }
  throw new Error('This image is too large even after resizing');
}

/** Full-screen presenter: arrows, space, click or swipe to move; Esc to leave. */
export function present(deck, start = 0) {
  let i = start;
  const holder = h('div', { class: 'slide-present-stage' });
  const counter = h('span', { class: 'slide-present-count' });
  const draw = () => {
    const vw = window.innerWidth; const vh = window.innerHeight;
    const w = Math.min(vw, (vh * W) / H);
    holder.replaceChildren(renderSlide(deck.slides[i], deck.theme, w));
    counter.textContent = `${i + 1} / ${deck.slides.length}`;
  };
  const go = (d) => { const n = Math.min(deck.slides.length - 1, Math.max(0, i + d)); if (n !== i) { i = n; draw(); } };
  const close = () => { ov.remove(); window.removeEventListener('keydown', key); window.removeEventListener('resize', draw); document.exitFullscreen?.().catch(() => {}); };
  const key = (e) => {
    if (e.key === 'Escape') close();
    else if (['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Enter'].includes(e.key)) { e.preventDefault(); go(1); }
    else if (['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace'].includes(e.key)) { e.preventDefault(); go(-1); }
  };
  let x0 = null;
  const ov = h('div', { class: 'slide-present', role: 'dialog', 'aria-label': 'Presentation',
    onclick: (e) => { if (e.target.closest('button')) return; go(e.clientX > window.innerWidth / 3 ? 1 : -1); },
    ontouchstart: (e) => { x0 = e.touches[0].clientX; }, ontouchend: (e) => { if (x0 == null) return; const dx = e.changedTouches[0].clientX - x0; if (Math.abs(dx) > 40) go(dx < 0 ? 1 : -1); x0 = null; } },
  holder, h('div', { class: 'slide-present-bar' }, counter, h('button', { class: 'btn small', onclick: close }, 'Exit')));
  document.body.append(ov);
  ov.requestFullscreen?.().catch(() => {});
  window.addEventListener('keydown', key); window.addEventListener('resize', draw);
  draw();
}

export function slideEditor(doc, canEdit, onSaved) {
  let deck;
  try { deck = normalizeDeck(doc.content || ''); } catch { deck = normalizeDeck(''); }
  let cur = 0; let version = doc.version; let dirty = false; let saving = false;
  const status = h('span', { class: 'muted small' }, `Version ${version}`);
  const strip = h('div', { class: 'slide-strip', role: 'listbox', 'aria-label': 'Slides' });
  const main = h('div', { class: 'slide-main' });
  const fields = h('div', { class: 'slide-fields' });
  const warn = h('div', { class: 'alert slide-warn hidden', role: 'status' });
  const touch = () => { dirty = true; status.textContent = 'Unsaved changes'; };

  const themeRow = h('div', { class: 'slide-themes', role: 'radiogroup', 'aria-label': 'Theme' });
  const drawThemes = () => themeRow.replaceChildren(...Object.entries(THEMES).map(([k, t]) => h('button', {
    class: `slide-theme${deck.theme === k ? ' on' : ''}`, role: 'radio', 'aria-checked': String(deck.theme === k), title: t.name, disabled: !canEdit || undefined,
    onclick: () => { deck.theme = k; touch(); drawThemes(); drawAll(); },
  }, hs('span', { class: 'slide-swatch', style: `background:${hex(t.bg)};border-color:${hex(t.accent)}` }, hs('span', { style: `background:${hex(t.accent)}` })), t.name)));

  const thumbW = () => (window.innerWidth < 720 ? 120 : 168);
  let dragFrom = null;
  const drawStrip = () => {
    strip.replaceChildren(...deck.slides.map((s, i) => {
      const t = h('div', { class: `slide-thumb${i === cur ? ' on' : ''}`, role: 'option', 'aria-selected': String(i === cur), tabindex: '0', draggable: canEdit ? 'true' : 'false', 'aria-label': `Slide ${i + 1}: ${s.title || 'untitled'}`,
        onclick: () => select(i), onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(i); } },
        ondragstart: (e) => { dragFrom = i; e.dataTransfer.effectAllowed = 'move'; }, ondragover: (e) => { if (dragFrom != null) { e.preventDefault(); t.classList.add('drop'); } },
        ondragleave: () => t.classList.remove('drop'), ondrop: (e) => { e.preventDefault(); t.classList.remove('drop'); if (dragFrom != null && dragFrom !== i) move(dragFrom, i); dragFrom = null; } },
      h('span', { class: 'slide-num' }, String(i + 1)), renderSlide(s, deck.theme, thumbW()));
      return t;
    }));
    strip.querySelector('.slide-thumb.on')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  };
  const focusField = (role) => fields.querySelector(`[data-field="${role}"]`)?.focus();
  const drawMain = () => {
    const w = Math.max(240, Math.min(main.clientWidth || 640, 960));
    main.replaceChildren(renderSlide(deck.slides[cur], deck.theme, w, { onPick: canEdit ? focusField : null }));
    const over = slideBoxes(deck.slides[cur], deck.theme).filter((b) => b.type === 'text' && b.overflow);
    warn.classList.toggle('hidden', !over.length);
    warn.textContent = over.length ? 'Some text is too long for this slide even at the smallest size. It is cut in the PDF; shorten it or split it across slides.' : '';
  };
  const drawAll = () => { drawStrip(); drawMain(); };

  const field = (label, el, hint) => h('label', { class: 'field' }, h('span', { class: 'label' }, label), el, hint ? h('span', { class: 'muted small' }, hint) : null);
  const drawFields = () => {
    const s = deck.slides[cur];
    const bind = (el, key) => { el.value = s[key] || ''; el.addEventListener('input', () => { s[key] = el.value; touch(); drawMain(); drawStripSoon(); }); return el; };
    const layoutSel = h('select', { class: 'input', 'aria-label': 'Layout', disabled: !canEdit || undefined }, Object.entries(LAYOUTS).map(([k, l]) => h('option', { value: k, selected: s.layout === k || undefined }, l.name)));
    layoutSel.addEventListener('change', () => { s.layout = layoutSel.value; touch(); drawAll(); drawFields(); });
    const ro = !canEdit || undefined;
    const kids = [field('Layout', layoutSel),
      field('Title', bind(h('input', { class: 'input', 'data-field': 'title', maxlength: '300', readonly: ro }), 'title'))];
    const bodyLabel = s.layout === 'title' || s.layout === 'section' ? 'Subtitle' : s.layout === 'two' ? 'Left column' : 'Text';
    kids.push(field(bodyLabel, bind(h('textarea', { class: 'input', 'data-field': 'body', rows: '5', maxlength: '5000', readonly: ro }), 'body'), s.layout === 'title' || s.layout === 'section' ? null : 'Start a line with "- " for a bullet point.'));
    if (s.layout === 'two') kids.push(field('Right column', bind(h('textarea', { class: 'input', 'data-field': 'body2', rows: '5', maxlength: '5000', readonly: ro }), 'body2')));
    if (s.layout === 'image') {
      const pick = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif', class: 'hidden' });
      pick.addEventListener('change', async () => {
        const f = pick.files[0]; pick.value = ''; if (!f) return;
        try { const src = await imageFromFile(f); const info = parseImage(src); s.image = { src, w: info.w, h: info.h, alt: s.image?.alt || f.name.replace(/\.[a-z0-9]+$/i, '').slice(0, 300) }; touch(); drawAll(); drawFields(); }
        catch (e) { toast(e.message, 4000); }
      });
      const alt = h('input', { class: 'input', maxlength: '300', placeholder: 'Describe the image', readonly: ro, value: s.image?.alt || '' });
      alt.addEventListener('input', () => { if (s.image) { s.image.alt = alt.value; touch(); } });
      kids.push(h('div', { class: 'field' }, h('span', { class: 'label' }, 'Image'),
        h('div', { class: 'row wrap' }, pick,
          canEdit ? h('button', { class: 'btn small', 'data-field': 'image', onclick: () => pick.click() }, icon('image'), s.image ? 'Replace image' : 'Add image') : null,
          canEdit && s.image ? h('button', { class: 'btn small', onclick: () => { s.image = null; touch(); drawAll(); drawFields(); } }, icon('trash'), 'Remove') : null,
          !s.image ? h('span', { class: 'muted small' }, 'PNG, JPEG, WebP or GIF — resized to fit') : null),
        s.image ? field('Image description', alt) : null));
    }
    fields.replaceChildren(...kids);
  };
  let stripTimer = null;
  const drawStripSoon = () => { clearTimeout(stripTimer); stripTimer = setTimeout(drawStrip, 250); };
  function select(i) { cur = Math.max(0, Math.min(deck.slides.length - 1, i)); drawAll(); drawFields(); }
  function move(from, to) { const [s] = deck.slides.splice(from, 1); deck.slides.splice(to, 0, s); cur = to; touch(); drawAll(); drawFields(); }
  const add = (copy) => {
    if (deck.slides.length >= MAX_SLIDES) { toast(`A presentation has at most ${MAX_SLIDES} slides`); return; }
    const base = deck.slides[cur];
    const s = copy ? { ...structuredClone(base), id: newSlideId() } : { id: newSlideId(), layout: 'content', title: '', body: '', body2: '', image: null };
    deck.slides.splice(cur + 1, 0, s); cur += 1; touch(); drawAll(); drawFields();
    if (!copy) setTimeout(() => focusField('title'), 30);
  };
  const remove = async () => {
    if (deck.slides.length === 1) { toast('A presentation needs at least one slide'); return; }
    if (!(await confirmDialog('Delete slide?', `Slide ${cur + 1} will be removed. You can get it back from Version history after saving.`, 'Delete', true))) return;
    deck.slides.splice(cur, 1); cur = Math.min(cur, deck.slides.length - 1); touch(); drawAll(); drawFields();
  };

  const save = async () => {
    if (!dirty || saving) return;
    const body = JSON.stringify(deck);
    if (body.length > MAX_DECK_CHARS) { toast('This presentation is too large to save (about 3 MB with images). Remove or replace some images.', 5000); return; }
    saving = true; status.textContent = 'Saving…';
    try {
      const r = await api(`/api/docs/${doc.id}`, { method: 'PATCH', body: { content: deck, base_version: version } });
      version = r.doc.version; dirty = false; status.textContent = `Version ${version} · saved just now`; onSaved?.(r.doc); toast('Saved');
    } catch (e) {
      status.textContent = 'Not saved';
      if (e.status === 409) toast('Someone else saved this presentation. Reload to see their version; your changes are still here until you leave.', 6000);
      else toast(e.message, 5000);
    } finally { saving = false; }
  };

  const tools = h('div', { class: 'slide-tools row wrap' },
    canEdit ? h('button', { class: 'btn small', onclick: () => add(false) }, icon('plus'), 'New slide') : null,
    canEdit ? h('button', { class: 'btn small', onclick: () => add(true) }, icon('copy'), 'Duplicate') : null,
    canEdit ? h('button', { class: 'btn small', 'aria-label': 'Move slide earlier', title: 'Move earlier', onclick: () => { if (cur > 0) move(cur, cur - 1); } }, icon('arrowup')) : null,
    canEdit ? h('button', { class: 'btn small', 'aria-label': 'Move slide later', title: 'Move later', onclick: () => { if (cur < deck.slides.length - 1) move(cur, cur + 1); } }, icon('arrowdown')) : null,
    canEdit ? h('button', { class: 'btn small', 'aria-label': 'Delete slide', title: 'Delete slide', onclick: remove }, icon('trash')) : null,
    h('span', { class: 'grow' }),
    h('button', { class: 'btn small', onclick: () => present(deck, cur) }, icon('play'), 'Present'),
    canEdit ? h('button', { class: 'btn primary small', onclick: save }, icon('save'), 'Save') : null);

  const el = h('div', { class: 'slide-doc', tabindex: '-1' },
    h('div', { class: 'slide-top row wrap' }, themeRow, h('span', { class: 'grow' }), status),
    tools, h('div', { class: 'slide-work' }, strip, h('div', { class: 'slide-center' }, main, warn, canEdit || deck.slides.length ? fields : null)));
  el.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); save(); } });
  let ro = null;
  requestAnimationFrame(() => { drawAll(); if ('ResizeObserver' in window) { ro = new ResizeObserver(() => drawMain()); ro.observe(main); } });
  drawThemes(); drawFields();
  return { el, dirty: () => dirty, save };
}
