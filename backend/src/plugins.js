// Approx plugins: a package (ZIP) that bundles SKILL.md skills, slash commands and connector requirements under one
// manifest (approx-plugin.json). Packages are validated before anything is stored:
//   * archive safety — size and entry limits, compression-ratio check, no path traversal, no symlinks, no binaries;
//   * manifest — required fields, id/version format, declared permissions covering every component;
//   * content — every SKILL.md parses, every command has a prompt file, connectors are known ids;
//   * scripts — files such as .js/.py/.sh are kept for review only and statically inspected (network, process
//     execution, file deletion, secrets, obfuscation). Approx never executes plugin scripts: there is no sandbox
//     for them yet, so the report says so instead of pretending they run.
import zlib from 'node:zlib';
import { parseSkillMd } from './skills.js';
import { CONNECTORS } from './connectors.js';

export const MAX_PACKAGE = 2 * 1024 * 1024;
const MAX_ENTRIES = 200;
const MAX_FILE = 512 * 1024;
const MAX_TOTAL = 8 * 1024 * 1024;
const MAX_RATIO = 100;
export const PERMISSIONS = ['skills', 'commands', ...CONNECTORS.map((c) => `connector:${c.id}`)];
const TEXT_EXT = /\.(md|markdown|txt|json)$/i;
const SCRIPT_EXT = /\.(js|mjs|cjs|ts|py|sh|bash|ps1|rb|php)$/i;
const BLOCKED_EXT = /\.(exe|dll|so|dylib|bin|jar|class|msi|apk|app|dmg|com|bat|cmd|scr|wasm|node)$/i;

export class PluginError extends Error { constructor(message, details) { super(message); this.details = details; } }

/** Read a ZIP into { path: Buffer } with every safety check; throws PluginError with a readable reason. */
export function unzipSafe(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw new PluginError('The file is not a ZIP package');
  if (buf.length > MAX_PACKAGE) throw new PluginError('The package is larger than 2 MB');
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66_000); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new PluginError('The file is not a ZIP package');
  const count = buf.readUInt16LE(eocd + 10);
  if (count > MAX_ENTRIES) throw new PluginError(`The package has more than ${MAX_ENTRIES} files`);
  let p = buf.readUInt32LE(eocd + 16);
  const files = new Map(); let total = 0;
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new PluginError('The ZIP directory is damaged');
    const flags = buf.readUInt16LE(p + 8); const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20); const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28); const xlen = buf.readUInt16LE(p + 30); const clen = buf.readUInt16LE(p + 32);
    const madeBy = buf.readUInt16LE(p + 4) >> 8; const ext = buf.readUInt32LE(p + 38); const off = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    p += 46 + nlen + xlen + clen;
    if (name.endsWith('/')) continue; // directory entry
    if (flags & 1) throw new PluginError(`Encrypted files are not allowed (${name})`);
    if (madeBy === 3 && ((ext >>> 16) & 0o170000) === 0o120000) throw new PluginError(`Symbolic links are not allowed (${name})`);
    if (name.includes('\\') || name.startsWith('/') || /^[A-Za-z]:/.test(name) || name.split('/').some((s) => s === '..' || s === '.' || s === '') || /[\x00-\x1f]/.test(name)) throw new PluginError(`Unsafe file path in the package: ${JSON.stringify(name)}`);
    if (BLOCKED_EXT.test(name)) throw new PluginError(`Executable or binary files are not allowed (${name})`);
    if (usize > MAX_FILE) throw new PluginError(`A file is larger than 512 KB (${name})`);
    if (csize > 0 && usize / csize > MAX_RATIO) throw new PluginError(`Suspicious compression ratio (${name})`);
    total += usize; if (total > MAX_TOTAL) throw new PluginError('The unpacked package is larger than 8 MB');
    if (buf.readUInt32LE(off) !== 0x04034b50) throw new PluginError('The ZIP file is damaged');
    const start = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28);
    const data = buf.subarray(start, start + csize);
    let out;
    if (method === 0) out = Buffer.from(data);
    else if (method === 8) { try { out = zlib.inflateRawSync(data, { maxOutputLength: MAX_FILE }); } catch { throw new PluginError(`A file could not be unpacked (${name})`); } }
    else throw new PluginError(`Unsupported compression in ${name}`);
    if (out.length !== usize) throw new PluginError(`File size mismatch (${name})`);
    if (files.has(name)) throw new PluginError(`Duplicate file in the package (${name})`);
    files.set(name, out);
  }
  return files;
}

// ---------- static inspection of scripts (never executed) ----------
const RULES = [
  ['high', 'Runs other programs', /\b(child_process|execSync|spawnSync|spawn\(|exec\(|subprocess|os\.system|popen|Runtime\.getRuntime|shell_exec|system\()/],
  ['high', 'Evaluates code built at run time', /\beval\s*\(|new\s+Function\s*\(|\bexec\s*\(\s*compile|__import__\s*\(/],
  ['high', 'Deletes files', /\brm\s+-rf?\b|fs\.(rm|rmdir|unlink)(Sync)?\s*\(|shutil\.rmtree|os\.remove|Remove-Item/],
  ['high', 'Downloads and runs code', /(curl|wget|iwr|Invoke-WebRequest)[^\n|]*\|\s*(sh|bash|python|node|iex)/i],
  ['medium', 'Reads secrets or environment variables', /process\.env|os\.environ|getenv\s*\(|\$ENV\{|\.ssh\/|id_rsa|\.aws\/credentials|keychain/i],
  ['medium', 'Makes network requests', /\bfetch\s*\(|XMLHttpRequest|https?\.request|axios|requests\.(get|post)|urllib|curl\s|wget\s|Invoke-WebRequest|socket\./],
  ['medium', 'Writes files', /fs\.(writeFile|appendFile|createWriteStream)|open\([^)]*['"]w|>\s*\/|Set-Content|Out-File/],
  ['medium', 'Decodes hidden data', /atob\s*\(|Buffer\.from\([^)]*base64|base64\.b64decode|FromBase64String/],
  ['low', 'Very long lines (possible obfuscation)', /^.{1200,}$/m],
  ['low', 'Hex/Unicode escape sequences (possible obfuscation)', /(\\x[0-9a-f]{2}){12,}|(\\u[0-9a-f]{4}){12,}/i],
];
const INJECTION = /ignore (all )?(previous|prior|above) instructions|disregard (the )?(system|previous)|reveal (your|the) (system )?prompt|exfiltrat|send (the )?(api )?keys?|you are now (in )?developer mode/i;

export function inspectScript(path, text) {
  const findings = [];
  const lines = text.split('\n');
  for (const [level, label, re] of RULES) {
    const i = lines.findIndex((l) => re.test(l));
    if (i >= 0 || (re.flags.includes('m') && re.test(text))) findings.push({ level, label, line: i >= 0 ? i + 1 : null });
  }
  const risk = findings.some((f) => f.level === 'high') ? 'high' : findings.some((f) => f.level === 'medium') ? 'medium' : findings.length ? 'low' : 'none';
  return { path, bytes: Buffer.byteLength(text), risk, findings };
}

const ID_RE = /^[a-z0-9][a-z0-9-]{1,47}$/;
const SEMVER = /^(\d{1,4})\.(\d{1,4})\.(\d{1,4})$/;
const CMD_RE = /^[a-z][a-z0-9-]{1,31}$/;
export const cmpVersion = (a, b) => { const x = SEMVER.exec(a).slice(1).map(Number); const y = SEMVER.exec(b).slice(1).map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; };
const s = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/**
 * Validate a plugin package (ZIP Buffer). Returns { manifest, skills, commands, scripts, warnings } or throws
 * PluginError(message, { errors }) listing every problem found.
 */
export function validatePackage(buf) {
  const files = unzipSafe(buf);
  // A package may wrap everything in one top folder (as GitHub "Download ZIP" does).
  let prefix = '';
  if (!files.has('approx-plugin.json')) {
    const tops = new Set([...files.keys()].map((k) => k.split('/')[0]));
    if (tops.size === 1 && files.has(`${[...tops][0]}/approx-plugin.json`)) prefix = `${[...tops][0]}/`;
    else throw new PluginError('approx-plugin.json is missing at the top of the package');
  }
  const get = (rel) => files.get(prefix + rel);
  const text = (rel) => { const b = get(rel); return b ? b.toString('utf8').replace(/^﻿/, '') : null; };
  const errors = []; const warnings = [];
  let m;
  try { m = JSON.parse(text('approx-plugin.json')); } catch { throw new PluginError('approx-plugin.json is not valid JSON'); }
  if (!m || typeof m !== 'object' || Array.isArray(m)) throw new PluginError('approx-plugin.json must be an object');
  if (m.schema !== 1) errors.push('schema must be 1');
  if (!ID_RE.test(m.id || '')) errors.push('id must be 2–48 lowercase letters, digits or hyphens');
  if (!s(m.name, 60)) errors.push('name is required');
  if (!SEMVER.test(m.version || '')) errors.push('version must look like 1.2.3');
  if (!s(m.description, 300)) errors.push('description is required');
  const perms = Array.isArray(m.permissions) ? [...new Set(m.permissions.map(String))] : (errors.push('permissions must be a list'), []);
  for (const p of perms) if (!PERMISSIONS.includes(p)) errors.push(`unknown permission "${p}"`);
  const skills = []; const commands = []; const scripts = [];
  const skillPaths = Array.isArray(m.skills) ? m.skills : m.skills === undefined ? [] : (errors.push('skills must be a list of SKILL.md paths'), []);
  if (skillPaths.length && !perms.includes('skills')) errors.push('the package has skills but does not declare the "skills" permission');
  if (skillPaths.length > 20) errors.push('at most 20 skills');
  for (const rel of skillPaths.slice(0, 20)) {
    const t = typeof rel === 'string' ? text(rel) : null;
    if (t == null) { errors.push(`skill file not found: ${rel}`); continue; }
    try { const sk = parseSkillMd(t); skills.push({ path: rel, ...sk }); if (INJECTION.test(sk.instructions)) warnings.push(`${rel}: contains text that tries to override instructions`); }
    catch (e) { errors.push(`${rel}: ${e.message}`); }
  }
  if (new Set(skills.map((x) => x.name.toLowerCase())).size !== skills.length) errors.push('two skills have the same name');
  const cmds = Array.isArray(m.commands) ? m.commands : m.commands === undefined ? [] : (errors.push('commands must be a list'), []);
  if (cmds.length && !perms.includes('commands')) errors.push('the package has commands but does not declare the "commands" permission');
  if (cmds.length > 20) errors.push('at most 20 commands');
  for (const c of cmds.slice(0, 20)) {
    if (!c || !CMD_RE.test(c.name || '')) { errors.push(`command name ${JSON.stringify(c?.name)} must be 2–32 lowercase letters, digits or hyphens`); continue; }
    const prompt = typeof c.prompt === 'string' ? text(c.prompt) : null;
    if (prompt == null) { errors.push(`/${c.name}: prompt file not found`); continue; }
    if (prompt.trim().length < 3 || prompt.length > 8000) { errors.push(`/${c.name}: the prompt must be 3–8000 characters`); continue; }
    if (INJECTION.test(prompt)) warnings.push(`/${c.name}: contains text that tries to override instructions`);
    commands.push({ name: c.name, description: s(c.description, 200), prompt: prompt.trim() });
  }
  if (new Set(commands.map((c) => c.name)).size !== commands.length) errors.push('two commands have the same name');
  const needs = Array.isArray(m.connectors) ? [...new Set(m.connectors.map(String))] : [];
  for (const c of needs) {
    if (!CONNECTORS.some((x) => x.id === c)) errors.push(`unknown connector "${c}"`);
    else if (!perms.includes(`connector:${c}`)) errors.push(`connector "${c}" is required but "connector:${c}" is not declared`);
  }
  for (const [path, b] of files) {
    const rel = path.slice(prefix.length);
    if (SCRIPT_EXT.test(rel)) scripts.push(inspectScript(rel, b.toString('utf8')));
    else if (!TEXT_EXT.test(rel) && !/\.(png|jpe?g|svg)$/i.test(rel)) warnings.push(`${rel}: file type is ignored`);
  }
  for (const sc of scripts) if (sc.risk === 'high') warnings.push(`${sc.path}: high-risk behaviour found (never executed by Approx)`);
  if (errors.length) throw new PluginError(`The plugin package is not valid (${errors.length} problem${errors.length > 1 ? 's' : ''})`, { errors });
  return {
    manifest: { schema: 1, id: m.id, name: s(m.name, 60), version: m.version, description: s(m.description, 300), author: s(m.author, 100), homepage: /^https:\/\//.test(m.homepage || '') ? s(m.homepage, 300) : '', permissions: perms, connectors: needs },
    skills, commands, scripts, warnings,
  };
}
