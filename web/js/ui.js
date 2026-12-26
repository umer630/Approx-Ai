// DOM helpers + icon set (inline SVG built via DOM, CSP-safe).
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v; // only used with sanitized markdown output
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

const P = {
  plus: 'M12 5v14M5 12h14',
  send: 'M12 19V5M6 11l6-6 6 6',
  stop: 'M7 7h10v10H7z',
  pause: 'M9 5v14M15 5v14',
  video: 'M3 6h12v12H3zM15 10l6-3v10l-6-3',
  film: 'M4 4h16v16H4zM8 4v16M16 4v16M4 8h4M4 12h4M4 16h4M16 8h4M16 12h4M16 16h4',
  fastfwd: 'M4 6l8 6-8 6zM12 6l8 6-8 6z',
  devices: 'M3 5h14v10H3zM7 19h6M10 15v4M17 9h4v11h-4z',
  skills: 'M12 3l2.5 5 5.5.8-4 3.9.9 5.5L12 15.6 7.1 18.2l.9-5.5-4-3.9 5.5-.8z',
  brain: 'M9 4a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 2 5 3 3 0 0 0 3 3h1V4zM15 4a3 3 0 0 1 3 3 3 3 0 0 1 2 5 3 3 0 0 1-2 5 3 3 0 0 1-3 3h-1V4z',
  chat: 'M4 5h16v11H8l-4 4z',
  history: 'M12 8v4l3 2M3.05 11a9 9 0 1 1 .5 4M3 4v4h4',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z',
  file: 'M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM14 3v6h6',
  image: 'M4 5h16v14H4zM8 11a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM20 15l-5-5L5 19',
  pdf: 'M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM14 3v6h6M8 13h2a1.5 1.5 0 0 1 0 3H8v-5M14 13v5M17 13h-2',
  doc: 'M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM14 3v6h6M8 13h8M8 17h6',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM21 21l-5-5',
  globe: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z',
  wand: 'M5 19L15 9M14 4v3M19 9h-3M17.5 5.5l-2 2M10 4.5l.7 1.6M18.5 13l1.6.7',
  tool: 'M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4z',
  code: 'M8 7l-5 5 5 5M16 7l5 5-5 5M14 4l-4 16',
  data: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  slides: 'M3 4h18v12H3zM12 16v4M8 20h8M7 8h6M7 11h10',
  arrowup: 'M12 19V5M5 12l7-7 7 7',
  arrowdown: 'M12 5v14M19 12l-7 7-7-7',
  plug: 'M9 7V2M15 7V2M6 7h12v4a6 6 0 0 1-12 0zM12 17v5',
  camera: 'M4 7h3l2-3h6l2 3h3v12H4zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  folder: 'M3 6h6l2 2h10v11H3z',
  layers: 'M12 3l9 5-9 5-9-5zM3 13l9 5 9-5',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  refresh: 'M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7',
  save: 'M5 3h11l3 3v15H5zM8 3v5h7M8 21v-7h8v7',
  trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  archive: 'M3 4h18v4H3zM5 8v12h14V8M10 12h4',
  edit: 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4',
  close: 'M6 6l12 12M18 6L6 18',
  chevron: 'M6 9l6 6 6-6',
  chevronr: 'M9 6l6 6-6 6',
  back: 'M15 6l-6 6 6 6',
  shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z',
  restore: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  morev: 'M12 5h.01M12 12h.01M12 19h.01',
  speaker: 'M4 9.5h3.5L12 6v12l-4.5-3.5H4zM15.5 9.5a3.5 3.5 0 0 1 0 5M18 7a7 7 0 0 1 0 10',
  speakeroff: 'M4 9.5h3.5L12 6v12l-4.5-3.5H4zM16 9.5l5 5M21 9.5l-5 5',
  cc: 'M3.5 6h17v12h-17zM10.5 10.3a2.2 2.2 0 1 0 0 3.4M17 10.3a2.2 2.2 0 1 0 0 3.4',
  ccoff: 'M3.5 6h17v12h-17zM10.5 10.3a2.2 2.2 0 1 0 0 3.4M17 10.3a2.2 2.2 0 1 0 0 3.4M3 3l18 18',
  mic: 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM19 11a7 7 0 0 1-14 0M12 18v3',
  micoff: 'M3 3l18 18M9 9v3a3 3 0 0 0 5.1 2.1M15 9.3V6a3 3 0 0 0-5.7-1.3M19 11a7 7 0 0 1-1.2 3.9M5 11a7 7 0 0 0 10.6 6M12 18v3',
  share: 'M4 12v7a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-7M16 6l-4-4-4 4M12 2v14',
  download: 'M12 3v12M7 10l5 5 5-5M5 21h14',
  up: 'M7 10v11H4V10zM7 10l4-7a2 2 0 0 1 3 2l-1 5h6a2 2 0 0 1 2 2.3l-1.3 7A2 2 0 0 1 17.7 21H7',
  down: 'M17 14V3h3v11zM17 14l-4 7a2 2 0 0 1-3-2l1-5H5a2 2 0 0 1-2-2.3l1.3-7A2 2 0 0 1 6.3 3H17',
  flag: 'M5 21V4M5 4h11l-2 4 2 4H5',
  menu: 'M4 9h16M4 15h10',
  ghostfill: 'M5 21V10a7 7 0 0 1 14 0v11l-2.3-1.8-2.4 1.8-2.3-1.8-2.3 1.8-2.4-1.8zM9.5 10.5v1.5M14.5 10.5v1.5',
  projects: 'M7 4h10M5 7.5h14M4 11h16v8.5a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 19.5z',
  codebr: 'M9 8l-4 4 4 4M15 8l4 4-4 4',
  waveform: 'M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4',
  play2: 'M8 5l11 7-11 7z',
  ext: 'M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
  sunrise: 'M4 18h16M7 14a5 5 0 0 1 10 0M12 4v3M5.6 7.6l1.4 1.4M18.4 7.6L17 9M3 21h18',
  moonclock: 'M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5zM14 4v4l2 1',
  upload: 'M12 15V4M7 9l5-5 5 5M5 15v4a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-4',
  sliders: 'M4 8h10M18 8h2M14 6v4M4 16h2M10 16h10M10 14v4',
  blocks: 'M4 10h6V4H4zM4 20h6v-6H4zM14 20h6v-6h-6zM14 4h6v6',
  vibrate: 'M8 4h8v16H8zM4 8v8M20 8v8',
  tab: 'M4 6h16v12H4zM4 14h16',
  moon: 'M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5z',
  typeT: 'M4 7V5h9v2M8.5 5v12M13 11V9.5h7V11M16.5 9.5V19',
  updown: 'M8 9l4-4 4 4M8 15l4 4 4-4',
  chevr: 'M9 6l6 6-6 6',
  checkbadge: 'M12 3l2.4 1.7 2.9-.1.9 2.8 2.3 1.8-.9 2.8.9 2.8-2.3 1.8-.9 2.8-2.9-.1L12 21l-2.4-1.7-2.9.1-.9-2.8-2.3-1.8.9-2.8-.9-2.8 2.3-1.8.9-2.8 2.9.1zM9 12l2 2 4-4',
  mail: 'M4 6h16v12H4zM4 7l8 6 8-6',
  arrowleft: 'M20 12H4M10 6l-6 6 6 6',
  ghost: 'M6 20V10a6 6 0 0 1 12 0v10l-2-1.6-2 1.6-2-1.6-2 1.6-2-1.6zM10 11.5v.5M14 11.5v.5',
  filter: 'M4 7h16M7 12h10M10 17h4',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
  cloud: 'M7 18h10a4 4 0 0 0 .5-7.97A6 6 0 0 0 6.1 9.1 4.5 4.5 0 0 0 7 18z',
  warn: 'M12 4l9 16H3zM12 10v4M12 17h.01',
  home: 'M4 11l8-7 8 7v9H4zM10 20v-6h4v6',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0',
  card: 'M3 6h18v12H3zM3 10h18M7 15h3',
  gauge: 'M12 14l4-4M4 18a9 9 0 1 1 16 0',
  spark: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z',
  bell: 'M6 9a6 6 0 1 1 12 0c0 6 2 7 2 7H4s2-1 2-7zM10 20a2 2 0 0 0 4 0',
  lock: 'M6 11h12v10H6zM8 11V8a4 4 0 0 1 8 0v3',
  palette: 'M12 3a9 9 0 1 0 0 18c1.1 0 1.5-.8 1.2-1.6-.4-1 .3-2.4 1.6-2.4H17a4 4 0 0 0 4-4c0-5.5-4-10-9-10zM7.5 12h.01M9.5 8h.01M14.5 8h.01',
  help: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.5 9a2.5 2.5 0 0 1 4.9.7c0 1.7-2.4 2-2.4 3.5M12 17h.01',
  info: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v6M12 7h.01',
  pin: 'M9 4h6l-1 6 3 3H7l3-3-1-6zM12 13v8',
  play: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM10 8.5v7l6-3.5z',
  calendar: 'M4 6h16v15H4zM4 10h16M8 3v4M16 3v4',
  work: 'M4 8h16v12H4zM9 8V5h6v3M4 13h16',
  branch: 'M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a9 9 0 0 1-9 9',
  tasks: 'M9 6h11M9 12h11M9 18h11M4 6l1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2',
  check: 'M5 12l5 5 9-10',
  hand: 'M8 13V5.5a1.5 1.5 0 0 1 3 0V11M11 10V4.5a1.5 1.5 0 0 1 3 0V11M14 10.5V6a1.5 1.5 0 0 1 3 0v8a7 7 0 0 1-7 7h-.5a6 6 0 0 1-5-2.7L2.3 15a1.6 1.6 0 0 1 2.6-1.8L8 16',
  account: 'M3 5h18v14H3zM7 15a3 3 0 0 1 6 0M10 11a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM15 9h3M15 13h3',
  logout: 'M15 4h4v16h-4M10 16l-4-4 4-4M6 12h11',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  sigma: 'M18 5H6l6 7-6 7h12',
  flask: 'M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.7 3h10.6a2 2 0 0 0 1.7-3l-5-9V3M7.5 15h9',
  school: 'M2 9l10-5 10 5-10 5zM6 11v5c3 2 9 2 12 0v-5M22 9v6',
  people: 'M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM3 20c0-3 3-5 6-5s6 2 6 5M16 11a3 3 0 1 0 0-6M18 15c2 .5 3 2.5 3 5',
  meet: 'M3 7h12v10H3zM15 11l6-4v10l-6-4',
  chart: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  kanban: 'M4 4h4v16H4zM10 4h4v10h-4zM16 4h4v13h-4z',
  phone: 'M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM11 18h2',
  arrowright: 'M5 12h14M13 6l6 6-6 6',
  bot: 'M5 9h14v10H5zM12 5v4M9 13h.01M15 13h.01M9 16h6M3 13v2M21 13v2M12 3.5a1 1 0 1 0 0 .1',
  research: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4',
};
export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', P[name] || P.file);
  svg.append(p);
  return svg;
}

export function toast(msg, ms = 2600) {
  const t = h('div', { class: 'toast', role: 'status' }, msg);
  document.body.append(t);
  setTimeout(() => t.remove(), ms);
}

export function sheet(title, build, { onClose } = {}) {
  const close = () => { scrim.remove(); document.removeEventListener('keydown', onKey); onClose?.(); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  const body = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('div', { class: 'grab' }),
    h('div', { class: 'row' }, h('h2', { class: 'grow' }, title), h('button', { class: 'icon-btn', 'aria-label': 'Close', onclick: close }, icon('close'))));
  const scrim = h('div', { class: 'scrim', onclick: (e) => { if (e.target === scrim) close(); } }, body);
  document.addEventListener('keydown', onKey);
  document.body.append(scrim);
  build(body, close);
  return close;
}

export function confirmDialog(title, message, actionLabel = 'Confirm', danger = false) {
  return new Promise((resolve) => {
    let done = false;
    const close = sheet(title, (s, c) => {
      s.append(h('p', { class: 'muted' }, message), h('div', { class: 'row' },
        h('button', { class: 'btn grow', onclick: () => { done = true; resolve(false); c(); } }, 'Cancel'),
        h('button', { class: `btn grow ${danger ? 'danger' : 'primary'}`, onclick: () => { done = true; resolve(true); c(); } }, actionLabel)));
    }, { onClose: () => { if (!done) resolve(false); } });
    void close;
  });
}

export function promptDialog(title, label, value = '') {
  return new Promise((resolve) => {
    let done = false;
    sheet(title, (s, c) => {
      const inp = h('input', { class: 'input', value, 'aria-label': label, maxlength: '120' });
      const ok = () => { done = true; resolve(inp.value.trim() || null); c(); };
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') ok(); });
      s.append(h('div', { class: 'field' }, h('label', {}, label), inp), h('button', { class: 'btn primary block', onclick: ok }, 'Save'));
      setTimeout(() => inp.focus(), 50);
    }, { onClose: () => { if (!done) resolve(null); } });
  });
}

export const fmtTime = (t) => {
  const d = new Date(t); const now = new Date();
  return d.toDateString() === now.toDateString() ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString([], { month: 'short', day: 'numeric', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
};
export const fmtBytes = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);

/** Plain-language text for an OAuth connector failure (?connector_error=…&reason=… set by the server callback). */
export function connectorErrorText(params) {
  const step = params.get('connector_error'); const reason = params.get('reason') || '';
  if (!step) return null;
  const why = {
    invalid_client: "The provider rejected this server's app credentials (client ID / secret). An administrator must fix the server configuration.",
    unauthorized_client: "This app is not allowed to use this sign-in method. An administrator must check the provider's app settings.",
    invalid_grant: 'The provider refused the sign-in code (it expired, was already used, or the security check did not match). Please try again.',
    redirect_uri_mismatch: "The return address is not registered in the provider's app settings. An administrator must add it.",
    access_denied: 'Permission was not granted.',
    denied: 'Permission was not granted.',
    expired: 'The sign-in took too long or was already used. Please start again.',
  };
  if (reason === 'api_disabled') {
    const apis = (params.get('apis') || '').split(',').filter(Boolean).join(', ') || 'A required Google API';
    return `The sign-in worked, but ${apis} ${apis.includes(',') ? 'are' : 'is'} not enabled in the server’s Google Cloud project, so nothing was saved as connected. An administrator must enable ${apis.includes(',') ? 'them' : 'it'} (Google Cloud console → APIs & Services → Library), then connect again.`;
  }
  const text = why[reason] || why[step] || 'Please try again.';
  return `The connection did not complete (${step}${reason && reason !== step ? `: ${reason}` : ''}). ${text}`;
}

// Official brand marks for built-in connectors (web/img/brands, openly licensed sources listed in SOURCES.json).
export const BRAND_LOGOS = new Set(['google-drive', 'gmail', 'google-calendar', 'google-meet', 'github', 'slack', 'google-docs', 'google-sheets', 'google-slides', 'outlook', 'onedrive',
  'teams', 'sharepoint', 'microsoft-365', 'microsoft-365-suite', 'google-workspace', 'discord', 'zoom', 'telegram', 'gitlab', 'bitbucket', 'jira', 'linear', 'notion', 'trello', 'asana',
  'monday', 'clickup', 'airtable', 'figma', 'canva', 'wordpress', 'hubspot', 'salesforce', 'pipedrive', 'shopify', 'dropbox', 'box']);
/** A logo when there is one, otherwise a lettered tile with the connector's initial, so no row is ever blank. */
export function brandMark(id, name, { size = 22 } = {}) {
  const tile = () => h('span', { class: `brand-tile s${size >= 30 ? 34 : size >= 24 ? 26 : 22}`, 'aria-hidden': 'true' }, String(name || id || '?').trim().charAt(0).toUpperCase());
  return brandLogo(id, { size, fallback: tile }) || tile();
}
/** The connector's logo as an <img>, or null when there is none. A failed load falls back to `fallback()` (if given). */
export function brandLogo(id, { size = 24, fallback } = {}) {
  if (!BRAND_LOGOS.has(id)) return null;
  const img = h('img', { class: 'brand-logo', src: `/img/brands/${id}.svg`, alt: '', width: String(size), height: String(size), decoding: 'async', draggable: 'false' });
  img.addEventListener('error', () => { const f = fallback?.(); if (f) img.replaceWith(f); else img.remove(); }, { once: true });
  return img;
}
