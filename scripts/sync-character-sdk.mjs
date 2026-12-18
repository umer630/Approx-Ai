// Copies the Approx Character SDK (shared/character-sdk/character-sdk.js, the single source of truth) to the places that
// load it: the web app and the backend. Run after editing the SDK: `node scripts/sync-character-sdk.mjs`.
// backend/test/characters.test.js fails if a copy differs from the source.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'shared/character-sdk/character-sdk.js');
const header = '// GENERATED COPY of shared/character-sdk/character-sdk.js — edit the source, then run scripts/sync-character-sdk.mjs.\n';
const body = header + fs.readFileSync(src, 'utf8');
for (const dest of ['web/js/character-sdk.js', 'backend/src/charactersdk.js']) {
  fs.writeFileSync(path.join(root, dest), body);
  console.log('wrote', dest);
}
