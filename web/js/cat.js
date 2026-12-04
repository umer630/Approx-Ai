// The Approx Code welcome companion: a small line-drawn cat that sleeps (slow breathing, closed eyes, floating "z"s),
// and every so often — or when tapped — wakes, stretches with a yawn, and curls back up to sleep.
// Pure SVG + CSS (styles.css: .ax-cat); the only script is the timer that starts each wake-up. With reduced motion it
// simply sleeps, still. Original artwork drawn for Approx.
import { h } from './ui.js';

const SVG = `<svg viewBox="0 0 120 84" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <g class="cat-tail"><path d="M93 60c13-1 18 8 12 14-4 4-14 4-24 2"/></g>
  <g class="cat-body">
    <path class="cat-fill" d="M38 70c-6-12 2-28 22-30 22-2 38 8 38 20 0 9-8 14-22 14H46c-4 0-7-1-8-4z"/>
    <path d="M64 46c6 2 10 6 11 11"/>
  </g>
  <g class="cat-paws"><path d="M34 74h14M50 75h12"/></g>
  <g class="cat-head">
    <path class="cat-fill" d="M19 47l2-17 10 9c3-1 7-1 10 0l10-9 2 17c2 4 2 9 0 13-3 7-10 11-17 11s-14-4-17-11c-2-4-2-9 0-13z"/>
    <g class="cat-eyes-closed"><path d="M25 52q3.5 3 7 0M40 52q3.5 3 7 0"/></g>
    <g class="cat-eyes-open"><circle cx="28.5" cy="51" r="2.2" fill="currentColor" stroke="none"/><circle cx="43.5" cy="51" r="2.2" fill="currentColor" stroke="none"/></g>
    <path class="cat-nose" d="M34.5 57.5h3l-1.5 2z" fill="currentColor"/>
    <path class="cat-mouth" d="M33 62q3 3 6 0"/>
    <ellipse class="cat-yawn" cx="36" cy="63.5" rx="2.6" ry="3.2" fill="currentColor" stroke="none"/>
    <path class="cat-whisk" d="M14 56l8 1M14 61l8-1M58 56l-8 1M58 61l-8-1"/>
  </g>
</svg>`;

/** A sleeping cat element; it wakes and stretches every ~11 s and when tapped. Cleans up its timer when removed. */
export function sleepingCat() {
  const art = h('span', { class: 'ax-cat-art' });
  art.innerHTML = SVG;
  const el = h('button', { class: 'ax-cat', type: 'button', 'aria-label': 'Sleeping cat — tap to wake it' }, art,
    h('span', { class: 'ax-z z1', 'aria-hidden': 'true' }, 'z'), h('span', { class: 'ax-z z2', 'aria-hidden': 'true' }, 'z'), h('span', { class: 'ax-z z3', 'aria-hidden': 'true' }, 'Z'));
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  let busy = false;
  const wake = () => {
    if (busy || reduce) return;
    busy = true; el.classList.add('waking'); el.setAttribute('aria-label', 'Cat stretching');
    setTimeout(() => { el.classList.remove('waking'); el.setAttribute('aria-label', 'Sleeping cat — tap to wake it'); busy = false; }, 3400);
  };
  el.addEventListener('click', wake);
  const timer = setInterval(() => { if (!el.isConnected) { clearInterval(timer); return; } if (!document.hidden) wake(); }, 11_000);
  return el;
}
