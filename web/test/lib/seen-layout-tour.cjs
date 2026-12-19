// Test-only: browsers launched through this wrapper see `layout_tour_seen: true` in GET /api/settings, so the one-time
// "Welcome to the new look" tour (web/js/sidebar.js layoutTour, added in e3821f8) does not cover the page in suites
// that test other features. The app and the server are unchanged; the stored preference is not written. Suites that
// test the tour itself must not use this wrapper.
const SCRIPT = `(() => {
  const f = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const r = await f(input, init);
    try {
      const url = new URL(typeof input === 'string' ? input : input.url, location.href);
      const method = (init && init.method) || (typeof input !== 'string' && input.method) || 'GET';
      if (url.pathname === '/api/settings' && method.toUpperCase() === 'GET' && r.ok) {
        const j = await r.clone().json();
        if (j && j.settings && j.settings.prefs) {
          j.settings.prefs.layout_tour_seen = true;
          return new Response(JSON.stringify(j), { status: r.status, statusText: r.statusText, headers: r.headers });
        }
      }
    } catch { /* leave the response as it was */ }
    return r;
  };
})();`;
module.exports = (pw) => {
  const launch = pw.chromium.launch.bind(pw.chromium);
  const chromium = Object.create(pw.chromium);
  chromium.launch = async (...a) => {
    const browser = await launch(...a);
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async (...o) => { const c = await newContext(...o); await c.addInitScript(SCRIPT); return c; };
    browser.newPage = async (...o) => (await browser.newContext(...o)).newPage();
    return browser;
  };
  return { ...pw, chromium };
};
