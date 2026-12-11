// Small SVG charts for the admin Load & Performance Center: line chart (crosshair + tooltip + data table), ring
// (one ratio against a limit) and gauge. Colors are CSS custom properties on .lt (light / dark in admin.css); text always
// uses text inks, and status is never shown by color alone (icon + word).
import { h } from '/js/ui.js';

const NS = 'http://www.w3.org/2000/svg';
const s = (tag, attrs = {}, ...kids) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) if (v != null) e.setAttribute(k, v); e.append(...kids.flat().filter((x) => x != null)); return e; };
const t = (txt) => document.createTextNode(txt);
/** Copies each column heading onto its cells (data-label), so the admin's phone layout (rows → cards) keeps the names. */
export function labelCells(table) {
  const heads = [...table.querySelectorAll('thead th')].map((x) => x.textContent);
  for (const tr of table.querySelectorAll('tbody tr')) [...tr.children].forEach((td, i) => td.setAttribute('data-label', heads[i] || ''));
  return table;
}
export const fmtNum = (v, d = 1) => (v == null || !Number.isFinite(v) ? '—' : Math.abs(v) >= 100 ? Math.round(v).toLocaleString() : (Math.round(v * 10 ** d) / 10 ** d).toLocaleString());
export const fmtOffset = (sec) => `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, '0')}`;
function niceMax(v) { if (!(v > 0)) return 1; const p = 10 ** Math.floor(Math.log10(v)); const m = v / p; return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p; }

/**
 * series: [{ name, tone: 's1' | 's2' | 's3', values: [{ x: seconds, y }] }], unit: 'ms' | '%' | '' ,
 * threshold: { y, label } (dashed, critical ink), title, desc (aria).
 */
export function lineChart({ title, desc, series, unit = '', threshold = null, height = 220, yMin = 0 }) {
  const wrap = h('figure', { class: 'lt-chart' });
  const head = h('figcaption', { class: 'lt-chart-head' }, h('span', { class: 'lt-chart-title' }, title));
  const visible = series.filter((x) => x.values.some((p) => p.y != null));
  if (visible.length > 1) head.append(h('span', { class: 'lt-legend' }, visible.map((x) => h('span', { class: 'lt-key' }, h('i', { class: `bg-${x.tone}` }), x.name))));
  wrap.append(head);
  const plot = h('div', { class: 'lt-plot' }); plot.style.height = `${height}px`;   // CSSOM: allowed by the CSP
  const tip = h('div', { class: 'lt-tip', role: 'status', hidden: true });
  plot.append(tip); wrap.append(plot);
  const xs = [...new Set(visible.flatMap((x) => x.values.map((p) => p.x)))].sort((a, b) => a - b);
  if (!xs.length) { plot.append(h('div', { class: 'lt-nodata' }, 'No measurements yet')); return wrap; }

  const draw = () => {
    plot.querySelector('svg')?.remove();
    const W = Math.max(280, plot.clientWidth || 600); const H = height; const L = 46; const Rp = visible.length <= 4 && W > 480 ? 64 : 12; const T = 10; const B = 26;
    const maxY = niceMax(Math.max(...visible.flatMap((x) => x.values.map((p) => p.y ?? 0)), threshold?.y ?? 0) * 1.05);
    const minX = xs[0]; const maxX = Math.max(xs[xs.length - 1], minX + 1);
    const X = (x) => L + ((x - minX) / (maxX - minX)) * (W - L - Rp); const Y = (y) => T + (1 - (y - yMin) / (maxY - yMin)) * (H - T - B);
    const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': `${title}. ${desc || ''}` });
    for (let i = 0; i <= 4; i++) {
      const v = yMin + ((maxY - yMin) * i) / 4; const y = Y(v);
      svg.append(s('line', { x1: L, x2: W - Rp, y1: y, y2: y, class: i ? 'lt-grid' : 'lt-axis' }), s('text', { x: L - 6, y: y + 4, 'text-anchor': 'end', class: 'lt-tick' }, t(`${fmtNum(v)}${unit}`)));
    }
    const ticks = Math.min(6, xs.length);
    for (let i = 0; i < ticks; i++) { const x = minX + ((maxX - minX) * i) / Math.max(1, ticks - 1); svg.append(s('text', { x: X(x), y: H - 8, 'text-anchor': i === 0 ? 'start' : i === ticks - 1 ? 'end' : 'middle', class: 'lt-tick' }, t(fmtOffset(x - minX)))); }
    if (threshold?.y != null && threshold.y <= maxY) {
      const y = Y(threshold.y);
      svg.append(s('line', { x1: L, x2: W - Rp, y1: y, y2: y, class: 'lt-threshold' }), s('text', { x: W - Rp - 4, y: y - 5, 'text-anchor': 'end', class: 'lt-threshold-label' }, t(threshold.label)));
    }
    const ends = [];
    for (const x of visible) {
      const pts = x.values.filter((p) => p.y != null);
      svg.append(s('path', { d: pts.map((p, i) => `${i ? 'L' : 'M'}${X(p.x).toFixed(1)},${Y(p.y).toFixed(1)}`).join(''), class: `lt-line st-${x.tone}` }));
      const last = pts[pts.length - 1];
      if (last) { svg.append(s('circle', { cx: X(last.x), cy: Y(last.y), r: 4, class: `lt-end fl-${x.tone}` })); ends.push({ x, y: Y(last.y), cx: X(last.x) }); }
    }
    // Direct labels at the line ends (≤ 4 series, when there is room), nudged apart so they never overlap.
    if (Rp > 12) {
      ends.sort((a, b) => a.y - b.y); for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 13) ends[i].y = ends[i - 1].y + 13;
      for (const e of ends) svg.append(s('text', { x: e.cx + 8, y: e.y + 4, class: 'lt-direct' }, t(e.x.name)));
    }
    const cross = s('line', { y1: T, y2: H - B, class: 'lt-cross', visibility: 'hidden' });
    const dots = visible.map((x) => s('circle', { r: 5, class: `lt-dot fl-${x.tone}`, visibility: 'hidden' }));
    const hit = s('rect', { x: L, y: T, width: W - L - Rp, height: H - T - B, fill: 'transparent', 'pointer-events': 'all', class: 'lt-hit' });
    svg.append(cross, ...dots, hit);
    const at = (clientX) => {
      const r = svg.getBoundingClientRect(); const px = ((clientX - r.left) / r.width) * W;
      let best = xs[0]; for (const x of xs) if (Math.abs(X(x) - px) < Math.abs(X(best) - px)) best = x;
      return best;
    };
    const show = (x) => {
      cross.setAttribute('x1', X(x)); cross.setAttribute('x2', X(x)); cross.setAttribute('visibility', 'visible');
      tip.replaceChildren(h('div', { class: 'lt-tip-h' }, `at ${fmtOffset(x - minX)}`));
      visible.forEach((ser, i) => {
        const p = ser.values.find((v) => v.x === x);
        if (p?.y == null) { dots[i].setAttribute('visibility', 'hidden'); return; }
        dots[i].setAttribute('cx', X(x)); dots[i].setAttribute('cy', Y(p.y)); dots[i].setAttribute('visibility', 'visible');
        tip.append(h('div', { class: 'lt-tip-row' }, h('i', { class: `bg-${ser.tone}` }), h('span', {}, ser.name), h('b', {}, `${fmtNum(p.y)}${unit}`)));
      });
      tip.hidden = false;
      const left = (X(x) / W) * plot.clientWidth; tip.style.left = `${Math.min(plot.clientWidth - tip.offsetWidth - 4, Math.max(4, left + 12))}px`;
    };
    const hide = () => { cross.setAttribute('visibility', 'hidden'); dots.forEach((d) => d.setAttribute('visibility', 'hidden')); tip.hidden = true; };
    hit.addEventListener('pointermove', (e) => show(at(e.clientX)));
    hit.addEventListener('pointerleave', hide);
    svg.setAttribute('tabindex', '0');
    let ki = xs.length - 1;
    svg.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { ki = Math.max(0, Math.min(xs.length - 1, ki + (e.key === 'ArrowLeft' ? -1 : 1))); show(xs[ki]); e.preventDefault(); } if (e.key === 'Escape') hide(); });
    svg.addEventListener('blur', hide);
    plot.prepend(svg);
  };
  requestAnimationFrame(draw);
  if ('ResizeObserver' in window) { let w = 0; new ResizeObserver(() => { if (plot.clientWidth !== w) { w = plot.clientWidth; draw(); } }).observe(plot); }

  // Table view of the same numbers (accessibility, exact values).
  const rows = xs.map((x) => h('tr', {}, h('td', {}, fmtOffset(x - xs[0])), visible.map((ser) => h('td', {}, `${fmtNum(ser.values.find((p) => p.x === x)?.y)}${unit}`))));
  wrap.append(h('details', { class: 'lt-table' }, h('summary', {}, 'Data table'),
    h('div', { class: 'adm-table-wrap' }, labelCells(h('table', { class: 'adm-table' }, h('thead', {}, h('tr', {}, h('th', {}, 'Time'), visible.map((x) => h('th', {}, x.name)))), h('tbody', {}, rows))))));
  return wrap;
}

const STATUS = [[0.6, 'good', 'Within limits', '✓'], [0.85, 'warning', 'Near the limit', '!'], [Infinity, 'critical', 'Over the limit', '✕']];
const statusOf = (ratio) => STATUS.find(([lim]) => ratio < lim);

/** One ratio against a limit, as a ring. value / max; null value → "Not available". */
export function ring({ title, value, max, valueLabel, note }) {
  const box = h('figure', { class: 'lt-ring' });
  const R = 46; const C = 2 * Math.PI * R;
  const ratio = value == null || !max ? null : Math.max(0, value / max);
  const st = ratio == null ? null : statusOf(ratio);
  const svg = s('svg', { viewBox: '0 0 120 120', width: 132, height: 132, role: 'img', 'aria-label': `${title}: ${ratio == null ? 'not available' : `${valueLabel}, ${st[2]}`}` },
    s('circle', { cx: 60, cy: 60, r: R, class: 'lt-track', 'stroke-width': 12, fill: 'none' }),
    ratio == null ? null : s('circle', { cx: 60, cy: 60, r: R, class: `lt-arc ${st[1]}`, 'stroke-width': 12, fill: 'none', 'stroke-linecap': 'round',
      'stroke-dasharray': `${Math.min(1, ratio) * C} ${C}`, transform: 'rotate(-90 60 60)' }),
    s('text', { x: 60, y: 58, 'text-anchor': 'middle', class: 'lt-ring-v' }, t(ratio == null ? '—' : `${Math.round(ratio * 100)}%`)),
    s('text', { x: 60, y: 76, 'text-anchor': 'middle', class: 'lt-ring-s' }, t(ratio == null ? 'Not available' : valueLabel)));
  box.append(h('figcaption', { class: 'lt-chart-title' }, title), svg, st ? h('div', { class: `lt-status ${st[1]}` }, h('span', { 'aria-hidden': 'true' }, st[3]), st[2]) : null, note ? h('div', { class: 'lt-note' }, note) : null);
  return box;
}

/** Speedometer: value against a limit on a half-circle dial, with a needle. */
export function gauge({ title, value, max, valueLabel, note }) {
  const box = h('figure', { class: 'lt-gauge' });
  const ratio = value == null || !max ? null : Math.max(0, value / max);
  const st = ratio == null ? null : statusOf(ratio);
  const cx = 80; const cy = 80; const R = 62;
  const pt = (f) => { const a = Math.PI * (1 - Math.min(1, f)); return [cx + R * Math.cos(a), cy - R * Math.sin(a)]; };
  const arc = (f0, f1) => { const [x0, y0] = pt(f0); const [x1, y1] = pt(f1); return `M${x0.toFixed(1)},${y0.toFixed(1)} A${R},${R} 0 0 1 ${x1.toFixed(1)},${y1.toFixed(1)}`; };
  const svg = s('svg', { viewBox: '0 0 160 112', width: 190, height: 133, role: 'img', 'aria-label': `${title}: ${ratio == null ? 'not available' : `${valueLabel}, ${st[2]}`}` },
    s('path', { d: arc(0, 1), class: 'lt-track', 'stroke-width': 12, fill: 'none' }),
    s('path', { d: arc(0, 0.6), class: 'lt-zone good', 'stroke-width': 4, fill: 'none' }), s('path', { d: arc(0.605, 0.85), class: 'lt-zone warning', 'stroke-width': 4, fill: 'none' }),
    s('path', { d: arc(0.855, 1), class: 'lt-zone critical', 'stroke-width': 4, fill: 'none' }),
    ratio == null ? null : s('path', { d: arc(0, Math.max(0.005, Math.min(1, ratio))), class: `lt-arc ${st[1]}`, 'stroke-width': 12, fill: 'none', 'stroke-linecap': 'round' }),
    ratio == null ? null : (() => { const [x, y] = pt(Math.min(1.02, ratio)); const k = 0.78; return s('line', { x1: cx, y1: cy, x2: cx + (x - cx) * k, y2: cy + (y - cy) * k, class: 'lt-needle' }); })(),
    s('circle', { cx, cy, r: 5, class: 'lt-hub' }),
    s('text', { x: cx, y: cy + 27, 'text-anchor': 'middle', class: 'lt-ring-v' }, t(ratio == null ? '—' : `${Math.round(ratio * 100)}%`)));
  box.append(h('figcaption', { class: 'lt-chart-title' }, title), svg, h('div', { class: 'lt-ring-s' }, ratio == null ? 'Not available' : valueLabel),
    st ? h('div', { class: `lt-status ${st[1]}` }, h('span', { 'aria-hidden': 'true' }, st[3]), st[2]) : null, note ? h('div', { class: 'lt-note' }, note) : null);
  return box;
}
