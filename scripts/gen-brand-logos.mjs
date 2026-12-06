// Regenerates web/img/brands/*.svg from openly licensed logo sets (run in a scratch dir with
// @iconify-json/logos, @iconify-json/vscode-icons, @iconify-json/simple-icons and simple-icons installed):
//   node scripts/gen-brand-logos.mjs web/img/brands
import fs from 'node:fs';
import { createRequire } from 'node:module';
import * as si from 'simple-icons';
const require = createRequire(import.meta.url);
const sets = { logos: require('@iconify-json/logos/icons.json'), vscode: require('@iconify-json/vscode-icons/icons.json'), sis: require('@iconify-json/simple-icons/icons.json') };
// Simple Icons removed some Microsoft marks from its current release; the archived CC0 glyph is used with Microsoft's brand blue.
const HEX = { microsoftsharepoint: '#0078D4', canva: '#00C4CC', pipedrive: '#017737' };
const out = process.argv[2]; fs.mkdirSync(out, { recursive: true });
const fromSet = (set, name) => { const S = sets[set]; const i = S.icons[name]; if (!i) throw new Error(`${set}:${name} missing`); const w = i.width || S.width || 16, h = i.height || S.height || 16; return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${i.left || 0} ${i.top || 0} ${w} ${h}">${i.body}</svg>`; };
const fromSi = (key) => { const x = si[key]; if (!x) throw new Error(`si ${key} missing`); return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><title>${x.title}</title><path fill="#${x.hex}" d="${x.path}"/></svg>`; };
const MAP = {
  'google-drive': ['logos', 'google-drive-2020'], gmail: ['logos', 'google-gmail-2020'], 'google-calendar': ['logos', 'google-calendar-2020'], 'google-meet': ['logos', 'google-meet-2020'],
  github: ['logos', 'github-icon'], slack: ['logos', 'slack-icon'], 'google-docs': ['si', 'siGoogledocs'], 'google-sheets': ['si', 'siGooglesheets'], 'google-slides': ['si', 'siGoogleslides'],
  outlook: ['vscode', 'file-type-outlook'], onedrive: ['logos', 'microsoft-onedrive'], teams: ['logos', 'microsoft-teams'], sharepoint: ['sis', 'microsoftsharepoint'],
  'microsoft-365': ['logos', 'microsoft-icon'], 'microsoft-365-suite': ['logos', 'microsoft-icon'], 'google-workspace': ['logos', 'google-icon'],
  discord: ['logos', 'discord-icon'], zoom: ['logos', 'zoom-icon'], telegram: ['logos', 'telegram'], gitlab: ['logos', 'gitlab-icon'], bitbucket: ['logos', 'bitbucket'],
  jira: ['logos', 'jira'], linear: ['logos', 'linear-icon'], notion: ['logos', 'notion-icon'], trello: ['logos', 'trello'], asana: ['logos', 'asana-icon'],
  monday: ['logos', 'monday-icon'], clickup: ['logos', 'clickup-icon'], airtable: ['logos', 'airtable'], figma: ['logos', 'figma'], canva: ['sis', 'canva'],
  wordpress: ['logos', 'wordpress-icon'], hubspot: ['si', 'siHubspot'], salesforce: ['logos', 'salesforce'], pipedrive: ['pd', 'pipedrive'],
  shopify: ['logos', 'shopify'], dropbox: ['logos', 'dropbox'], box: ['si', 'siBox'],
};
// Pipedrive: its app-icon form — the "p" glyph of the CC0 Pipedrive wordmark, in white on Pipedrive green.
function pipedriveMark() {
  const body = sets.logos.icons.pipedrive.body; const p = /<path fill="#231f1f" d="(M44\.138[^"]+)"/.exec(body)[1];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><rect width="128" height="128" rx="28" fill="#017737"/><path fill="#fff" transform="translate(32.5 4.95) scale(.85)" d="${p}"/></svg>`;
}
const src = {};
for (const [id, [set, name]] of Object.entries(MAP)) {
  const svg = set === 'pd' ? pipedriveMark() : set === 'si' ? fromSi(name) : set === 'sis' ? fromSet('sis', name).replace(/currentColor/g, HEX[name]) : fromSet(set, name);
  fs.writeFileSync(`${out}/${id}.svg`, svg + '\n'); src[id] = set === 'pd' ? 'Pipedrive wordmark glyph from SVG Logos (CC0), app-icon form' : `${set === 'si' || set === 'sis' ? 'Simple Icons (CC0)' : set === 'logos' ? 'SVG Logos by Gil Barbara (CC0)' : 'VS Code Icons (MIT)'}: ${name}`;
}
fs.writeFileSync(`${out}/SOURCES.json`, JSON.stringify(src, null, 2) + '\n');
console.log(Object.keys(MAP).length, 'logos');
