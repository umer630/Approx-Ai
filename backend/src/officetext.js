// Text from Office Open XML files (.docx, .pptx, .xlsx) — no dependencies: a minimal ZIP central-directory reader
// (stored + deflate entries) and XML text extraction. Bounded sizes so a crafted archive cannot exhaust memory.
import zlib from 'node:zlib';

const MAX_ENTRY = 20 * 1024 * 1024;
function entries(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66_000); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('not a zip archive');
  const count = buf.readUInt16LE(eocd + 10); let p = buf.readUInt32LE(eocd + 16);
  const out = new Map();
  for (let n = 0; n < count && p + 46 <= buf.length; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10); const csize = buf.readUInt32LE(p + 20); const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28); const xlen = buf.readUInt16LE(p + 30); const clen = buf.readUInt16LE(p + 32); const off = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    out.set(name, { method, csize, usize, off });
    p += 46 + nlen + xlen + clen;
  }
  return out;
}
function read(buf, e) {
  if (!e || e.usize > MAX_ENTRY) return null;
  const lh = e.off; if (buf.readUInt32LE(lh) !== 0x04034b50) return null;
  const start = lh + 30 + buf.readUInt16LE(lh + 26) + buf.readUInt16LE(lh + 28);
  const data = buf.subarray(start, start + e.csize);
  if (e.method === 0) return data.toString('utf8');
  if (e.method === 8) return zlib.inflateRawSync(data, { maxOutputLength: MAX_ENTRY }).toString('utf8');
  return null;
}
const unxml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d))).replace(/&amp;/g, '&');
const runs = (xml, tag) => [...xml.matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?>([^<]*)</${tag}>`, 'g'))].map((m) => unxml(m[1]));

/** → extracted text (≤ 500k chars) or null when the file has no readable text. */
export function officeText(buf, ext) {
  const z = entries(buf);
  let text = '';
  if (ext === 'docx') {
    const xml = read(buf, z.get('word/document.xml')) || '';
    text = xml.split(/<\/w:p>/).map((para) => runs(para, 'w:t').join('')).filter((x) => x.trim()).join('\n');
  } else if (ext === 'pptx') {
    const slides = [...z.keys()].filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k)).sort((a, b) => Number(/(\d+)\.xml/.exec(a)[1]) - Number(/(\d+)\.xml/.exec(b)[1]));
    text = slides.map((k, i) => `--- Slide ${i + 1} ---\n${(read(buf, z.get(k)) || '').split(/<\/a:p>/).map((p) => runs(p, 'a:t').join('')).filter((x) => x.trim()).join('\n')}`).join('\n\n');
  } else if (ext === 'xlsx') {
    const sst = (read(buf, z.get('xl/sharedStrings.xml')) || '').split('</si>').slice(0, -1).map((si) => runs(si, 't').join(''));
    const sheets = [...z.keys()].filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k)).sort();
    for (const [i, k] of sheets.entries()) {
      const xml = read(buf, z.get(k)) || '';
      const rows = xml.split('</row>').slice(0, 5000).map((row) => [...row.matchAll(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)].map((c) => {
        const t = /t="(\w+)"/.exec(c[1])?.[1]; const v = /<v>([^<]*)<\/v>/.exec(c[2] || '')?.[1];
        if (t === 's') return sst[Number(v)] ?? '';
        if (t === 'inlineStr') return runs(c[2] || '', 't').join('');
        return v != null ? unxml(v) : '';
      }).join('\t')).filter((r) => r.trim());
      if (rows.length) text += `${text ? '\n\n' : ''}--- Sheet ${i + 1} ---\n${rows.join('\n')}`;
    }
  }
  text = text.trim();
  return text ? text.slice(0, 500_000) : null;
}
