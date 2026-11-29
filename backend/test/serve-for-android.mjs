// Starts the real backend (with the Supabase test double) for the Android Robolectric end-to-end test and prints
// {"base","token","email","password"} for a fresh signed-in account on the first line. Runs until killed.
process.env.APPROX_TEST_KEEPALIVE = '1';
const { makeUser, BASE, db } = await import('./helpers.js');
const u = await makeUser();
// A temporary registry entry (as an administrator would add it): the Android test checks that the picker shows it
// with the server's labels without any app change.
await db.run("INSERT INTO models (id, name, family, tier, description, history_training_allowed, meta, source) VALUES ('nova-2.0', 'Nova 2.0', 'nova', 'default', 'Registry test model', 0, ?, 'admin')",
  JSON.stringify({ training_status: 'training', runtime_type: 'openai-compatible', selector_visibility: true, router_enabled: true }));
console.log(JSON.stringify({ base: BASE, token: u.token, email: u.email, password: u.password }));
setInterval(() => {}, 1 << 30);
