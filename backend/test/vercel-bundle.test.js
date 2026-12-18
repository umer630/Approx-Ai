// Vercel only ships files it can trace from imports, plus vercel.json "includeFiles". A JSON file loaded at runtime
// (createRequire or readFileSync) is not traced, so a missing glob crashes every API call (18 Dec 2026 incident).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
test('vercel.json ships backend/config and every JSON file in backend/src with the API function', () => {
  const inc = JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8')).functions['api/index.js'].includeFiles;
  assert.match(inc, /backend\/config\/\*\*/);
  const json = fs.readdirSync(path.join(root, 'backend/src'), { recursive: true }).filter((f) => String(f).endsWith('.json'));
  if (json.length) assert.match(inc, /backend\/src\/\*\*\/\*\.json/, `runtime JSON in backend/src: ${json.join(', ')}`);
});
