// December winter atmosphere (no holiday imagery): snow falling behind the conversation, snow settling on the top edge
// of the message box, and a soft frost along the window edges.
// - Runs only in December (local date) and only while Settings → Appearance → "Winter snowfall" is on (default on).
// - Never takes input: the canvas sits behind the chat with pointer-events: none, so typing, scrolling and taps are untouched.
// - Cheap: one canvas, ≤ 70 flakes (≤ 36 on phones), ~30 fps, paused while the tab is hidden; reduced motion → frost only.
const MONTH = 11;   // December
let ctl = null;

export function winterActive(prefs, date = new Date()) {
  return date.getMonth() === MONTH && prefs?.winter_effects !== false;
}

/** Start or stop the effect for the current preferences. Safe to call repeatedly. */
export function applyWinter(prefs) {
  const on = winterActive(prefs);
  document.documentElement.classList.toggle('winter', on);
  if (!on) { ctl?.stop(); ctl = null; return; }
  if (ctl && ctl.canvas.isConnected) return;
  ctl?.stop(); ctl = null;
  const host = document.querySelector('.workspace');
  if (!host) return;
  ctl = snowfall(host);
}

function snowfall(host) {
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  const canvas = document.createElement('canvas');
  canvas.className = 'winter-snow'; canvas.setAttribute('aria-hidden', 'true');
  const top = document.createElement('canvas');
  top.className = 'winter-pile'; top.setAttribute('aria-hidden', 'true');
  host.prepend(canvas); host.append(top);
  const g = canvas.getContext('2d'); const gp = top.getContext('2d');
  let W = 0, H = 0, dpr = 1, flakes = [], raf = 0, last = 0, running = false;
  let pile = [], pileX = 0, pileY = 0, pileW = 0;   // snow settled on the composer's top edge (one height per 4 px)
  const dark = () => document.documentElement.dataset.theme === 'dark' || (document.documentElement.dataset.theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  const phone = () => W < 700;
  const flake = (top) => {
    const z = Math.random();   // depth: far flakes are small, slow and faint
    return { x: Math.random() * W, y: top ? -10 - Math.random() * 40 : Math.random() * H, r: 0.8 + z * 2.4, vy: 14 + z * 34, sway: 8 + z * 18,
      ph: Math.random() * 6.28, a: 0.35 + z * 0.55 };
  };
  const measure = () => {
    const b = host.getBoundingClientRect();
    dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    W = b.width; H = b.height;
    canvas.width = top.width = Math.round(W * dpr); canvas.height = top.height = Math.round(H * dpr);
    const want = Math.round(Math.min(phone() ? 36 : 70, (W * H) / 16000));
    while (flakes.length < want) flakes.push(flake(false));
    flakes.length = want;
    const c = host.querySelector('.composer');
    const cb = c && c.offsetParent ? c.getBoundingClientRect() : null;
    if (cb && cb.width) {
      const nx = cb.left - b.left + 14, nw = cb.width - 28, n = Math.max(1, Math.floor(nw / 4));
      // A light layer is already there (soft drifts), and flakes that land build it up to a small cap.
      if (n !== pile.length) { pile = Array.from({ length: n }, (_, i) => base(i)); }
      pileX = nx; pileY = cb.top - b.top; pileW = nw;
    } else { pile = []; }
  };
  const seed = Math.random() * 100;
  const base = (i) => 2.6 + 1.4 * Math.sin(i * 0.09 + seed) + 0.9 * Math.sin(i * 0.23 + seed * 2) + 0.5 * Math.sin(i * 0.61 + seed * 3);
  const ro = new ResizeObserver(measure);
  ro.observe(host);
  const draw = (t) => {
    raf = requestAnimationFrame(draw);
    if (t - last < 33) return;   // ~30 fps is plenty for snow
    const dt = Math.min(0.05, (t - last) / 1000); last = t;
    const c = dark() ? '255,255,255' : '150,186,214';
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    for (const f of flakes) {
      f.y += f.vy * dt; f.ph += dt * 0.9;
      const x = f.x + Math.sin(f.ph) * f.sway;
      // Lands on the message box: it joins the snow line on its top edge.
      if (pile.length && x > pileX && x < pileX + pileW) {
        const i = Math.min(pile.length - 1, Math.floor((x - pileX) / 4));
        if (f.y >= pileY - pile[i] && f.y < pileY + 6) {
          for (let k = -1; k <= 1; k++) { const j = i + k; if (j >= 0 && j < pile.length) pile[j] = Math.min(10, pile[j] + f.r * (k ? 0.18 : 0.35)); }
          Object.assign(f, flake(true)); continue;
        }
      }
      if (f.y > H + 6) { Object.assign(f, flake(true)); continue; }
      g.beginPath(); g.fillStyle = `rgba(${c},${f.a})`; g.arc(x, f.y, f.r, 0, 6.283); g.fill();
    }
    gp.setTransform(dpr, 0, 0, dpr, 0, 0);
    gp.clearRect(0, 0, W, H);
    if (pile.length) {
      for (let i = 0; i < pile.length; i++) pile[i] = Math.max(base(i), pile[i] - dt * 0.12);   // fresh snow slowly settles back
      const g = gp;
      g.beginPath(); g.moveTo(pileX, pileY + 1);
      for (let i = 0; i < pile.length; i++) {
        const s = (pile[i - 1] ?? pile[i]) * 0.25 + pile[i] * 0.5 + (pile[i + 1] ?? pile[i]) * 0.25;
        g.lineTo(pileX + i * 4 + 2, pileY + 1 - s);
      }
      g.lineTo(pileX + pileW, pileY + 1); g.closePath();
      g.fillStyle = dark() ? 'rgba(240,246,255,.92)' : 'rgba(255,255,255,.98)';
      g.shadowColor = dark() ? 'rgba(0,0,0,.4)' : 'rgba(120,160,195,.45)'; g.shadowBlur = 3; g.shadowOffsetY = -0.5;
      g.fill(); g.shadowBlur = 0; g.shadowOffsetY = 0;
    }
  };
  const start = () => { if (running || reduce.matches || document.hidden) return; running = true; last = performance.now(); raf = requestAnimationFrame(draw); };
  const pause = () => { running = false; cancelAnimationFrame(raf); };
  const onVis = () => (document.hidden ? pause() : start());
  const onMotion = () => { if (reduce.matches) { pause(); g.clearRect(0, 0, canvas.width, canvas.height); gp.clearRect(0, 0, top.width, top.height); } else start(); };
  document.addEventListener('visibilitychange', onVis);
  reduce.addEventListener?.('change', onMotion);
  // The composer is re-rendered on navigation: re-measure where the snow line sits.
  // Keep the snow line on the composer as it is re-rendered (navigation, tabs) and as the textarea grows.
  // Only the composer's own container is watched (never the message list), at most once per frame.
  let mq = 0;
  const remeasure = () => { if (mq) return; mq = requestAnimationFrame(() => { mq = 0; measure(); const c = host.querySelector('.composer'); if (c) ro.observe(c); }); };
  const mo = new MutationObserver(remeasure);
  mo.observe(host, { childList: true });
  for (const el of host.children) if (!el.classList.contains('main') && !el.matches('canvas')) mo.observe(el, { childList: true });
  measure(); const c0 = host.querySelector('.composer'); if (c0) ro.observe(c0); start();
  return {
    canvas,
    stop() { pause(); ro.disconnect(); mo.disconnect(); document.removeEventListener('visibilitychange', onVis); reduce.removeEventListener?.('change', onMotion); canvas.remove(); top.remove(); },
    state: () => ({ running, flakes: flakes.length, pile: pile.length, reduced: reduce.matches }),
  };
}

/** For tests: what the effect is doing right now. */
export const winterState = () => (ctl ? ctl.state() : null);
