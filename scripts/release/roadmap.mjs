#!/usr/bin/env node
// Renders the roadmap documents from the single source of truth, docs/roadmap/updates.json:
//   docs/roadmap/12-month-master-roadmap.md and one docs/roadmap/D<n>.md per update.
// Usage: node scripts/release/roadmap.mjs            (write the files)
//        node scripts/release/roadmap.mjs --check    (exit 1 if the files are out of date)
//        node scripts/release/roadmap.mjs --status D1 ready   (change one update's status, then re-render)
import fs from 'node:fs'; import path from 'node:path';
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const FILE = path.join(ROOT, 'docs/roadmap/updates.json');
const data = JSON.parse(fs.readFileSync(FILE, 'utf8'));
const args = process.argv.slice(2);
if (args[0] === '--status') {
  const [, id, status] = args; const u = data.updates.find((x) => x.id === id);
  if (!u) { console.error(`Unknown update ${id}`); process.exit(2); }
  if (!data.statuses[status]) { console.error(`Unknown status ${status}; use one of ${Object.keys(data.statuses).join(', ')}`); process.exit(2); }
  u.status = status; fs.writeFileSync(FILE, JSON.stringify(data, null, 1) + '\n');
}
const one = (u) => `# ${u.id} — ${u.title}

| | |
|---|---|
| Deployment | **${u.id}** (Deployment ${u.id.slice(1)}) |
| Planned date | ${u.planned_date} |
| Area | ${u.area} |
| Status | **${u.status}** — ${data.statuses[u.status]} |
| Release branch | \`${u.branch}\` |
${u.deployed ? `| Deployed | ${u.deployed.at} · commit \`${u.deployed.commit}\` · [run](${u.deployed.run}) |\n` : ''}
## Purpose
${u.purpose}

## Acceptance criteria
${u.acceptance.map((a) => `- [ ] ${a}`).join('\n')}

Standard criteria for every update:
${data.standard_acceptance.map((a) => `- [ ] ${a}`).join('\n')}

## Tests
${u.tests.length ? u.tests.map((t) => `- \`${t}\``).join('\n') : '- To be added with the implementation (each update ships its own automated test, listed here and run by the deploy workflow).'}

## How it is released
Only on the owner's command "${u.id}": Actions → **Deploy update** → Run workflow → update \`${u.id}\`.
The workflow refuses unless this update's status is \`ready\` and \`${u.branch}\` holds only commits tagged \`[${u.id}]\`.
Rollback: Actions → **Roll back update** → update \`${u.id}\`. See [docs/deployment/README.md](../deployment/README.md).

<!-- generated from docs/roadmap/updates.json by scripts/release/roadmap.mjs — edit the JSON, not this file -->
`;
const byMonth = {};
for (const u of data.updates) (byMonth[u.planned_date.slice(0, 7)] ||= []).push(u);
const counts = data.updates.reduce((a, u) => ((a[u.status] = (a[u.status] || 0) + 1), a), {});
const areas = data.updates.reduce((a, u) => ((a[u.area] = (a[u.area] || 0) + 1), a), {});
const master = `# Approx AI — 12-year release programme (Tuesday/Friday, D1–D1253)

Releases on every Tuesday and Friday for 12 years (2026-12-15 → 2038-12-14: 627 Tuesdays + 626 Fridays = 1,253 slots, D1–D1253). The first ${data.updates.length} slots have proposals below (${data.updates[0].planned_date} → ${data.updates.at(-1).planned_date}); the admin Feature Catalogue (Admin → Feature Catalogue) is where features are approved, prioritised and assigned to a slot. **Nothing here deploys by itself**:
each update goes live only when the owner sends its command (D1, D2, …) and the **Deploy update** workflow passes.

- Updates: **${data.updates.length}** · Status: ${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(' · ')}
- Areas: ${Object.entries(areas).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(' · ')}
- Source of truth: [updates.json](updates.json). Each update has its own page (D1.md … D${data.updates.length}.md).
- Deployment system and rollback: [docs/deployment/README.md](../deployment/README.md). History: [docs/deployment/history.md](../deployment/history.md).

${Object.entries(byMonth).map(([m, us]) => `## ${new Date(m + '-01T00:00:00Z').toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })}

| Update | Date | Area | What it does | Status |
|---|---|---|---|---|
${us.map((u) => `| [${u.id}](${u.id}.md) | ${u.planned_date} | ${u.area} | **${u.title}** — ${u.purpose} | ${u.status} |`).join('\n')}
`).join('\n')}
<!-- generated from docs/roadmap/updates.json by scripts/release/roadmap.mjs — edit the JSON, not this file -->
`;
const out = { '12-month-master-roadmap.md': master, ...Object.fromEntries(data.updates.map((u) => [`${u.id}.md`, one(u)])) };
let stale = 0;
for (const [f, txt] of Object.entries(out)) {
  const p = path.join(ROOT, 'docs/roadmap', f);
  if (args[0] === '--check') { if (!fs.existsSync(p) || fs.readFileSync(p, 'utf8') !== txt) { stale++; console.error(`out of date: ${f}`); } }
  else fs.writeFileSync(p, txt);
}
if (args[0] === '--check') process.exit(stale ? 1 : 0);
console.log(`wrote ${Object.keys(out).length} files`);
