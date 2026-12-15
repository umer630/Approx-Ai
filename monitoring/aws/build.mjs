// Builds monitoring/aws/approx-monitor.yaml (the CloudFormation template you deploy in your AWS account) from
// index.js + ../error-registry.json.  node monitoring/aws/build.mjs        → write the template
//                                      node monitoring/aws/build.mjs --check → fail if the template is out of date
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const reg = JSON.parse(fs.readFileSync(path.join(here, '../error-registry.json'), 'utf8')).errors;
const regJs = reg.map((e) => `  '${e.code}': ${JSON.stringify({ name: e.name, severity: e.severity, service: e.service, cause: e.cause, action: e.action })},`).join('\n');
export const code = () => fs.readFileSync(path.join(here, 'index.js'), 'utf8').replace('  /*REGISTRY*/', regJs);
const ind = (s, n) => s.split('\n').map((l) => (l ? ' '.repeat(n) + l : l)).join('\n');
export const template = () => fs.readFileSync(path.join(here, 'template.yaml'), 'utf8').replace('__CODE__', ind(code(), 10).trimStart());
const out = path.join(here, 'approx-monitor.yaml');
const main = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (main && process.argv.includes('--check')) { if (fs.readFileSync(out, 'utf8') !== template()) { console.error('approx-monitor.yaml is out of date: run node monitoring/aws/build.mjs'); process.exit(1); } }
else if (main) { fs.writeFileSync(out, template()); console.log(`wrote ${out} (inline code ${code().length} characters)`); }
