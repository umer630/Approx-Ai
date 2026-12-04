// Approx Slides exporters: a real PowerPoint file (Office Open XML, .pptx) and a real PDF, built on the server with
// no dependencies — a small ZIP writer (zlib deflate + CRC-32) and a small PDF writer (Helvetica, JPEG via DCTDecode,
// PNG decoded and re-compressed with an alpha soft mask). Both use slideBoxes() from web/js/slides.js, so positions,
// font sizes and line breaks match the editor preview.
import zlib from 'node:zlib';
import { W, H, THEMES, slideBoxes, parseImage, normalizeDeck, LINE, textWidth } from '../../web/js/slides.js';

// ---------------------------------------------------------------- ZIP
function crc32(buf) {
  if (zlib.crc32) return zlib.crc32(buf) >>> 0;
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) { c = (crc ^ buf[n]) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; }
  return (crc ^ 0xffffffff) >>> 0;
}

/** files: [{ name, data: Buffer|string, store?: boolean }] → a ZIP archive (Buffer). */
export function zip(files) {
  const parts = []; const central = []; let offset = 0;
  const dosTime = 0; const dosDate = (2026 - 1980) << 9 | 1 << 5 | 1; // fixed timestamp → reproducible files
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8');
    const raw = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data, 'utf8');
    const method = f.store ? 0 : 8;
    const body = method ? zlib.deflateRawSync(raw, { level: 6 }) : raw;
    const crc = crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(method, 8);
    local.writeUInt16LE(dosTime, 10); local.writeUInt16LE(dosDate, 12); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28);
    parts.push(local, name, body);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x0800, 8); cen.writeUInt16LE(method, 10);
    cen.writeUInt16LE(dosTime, 12); cen.writeUInt16LE(dosDate, 14); cen.writeUInt32LE(crc, 16); cen.writeUInt32LE(body.length, 20);
    cen.writeUInt32LE(raw.length, 24); cen.writeUInt16LE(name.length, 28); cen.writeUInt32LE(offset, 42);
    central.push(cen, name);
    offset += 30 + name.length + body.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}

// ---------------------------------------------------------------- PPTX
const EMU = 12700; // EMU per point
const e = (pt) => Math.round(pt * EMU);
const xml = (s) => String(s).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f￾￿]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const rels = (items) => `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.map(([id, type, target]) => `<Relationship Id="${id}" Type="${type.startsWith('http') ? type : `${REL}/${type}`}" Target="${xml(target)}"/>`).join('')}</Relationships>`;
const GRP = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
const xfrm = (b) => `<a:xfrm><a:off x="${e(b.x)}" y="${e(b.y)}"/><a:ext cx="${e(b.w)}" cy="${e(b.h)}"/></a:xfrm>`;

function themeXml() {
  const sys = (n, v) => `<a:${n}><a:srgbClr val="${v}"/></a:${n}>`;
  const fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  const ln = '<a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>';
  return `${HEAD}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Approx"><a:themeElements>
<a:clrScheme name="Approx">${sys('dk1', '000000')}${sys('lt1', 'FFFFFF')}${sys('dk2', '0A0A0A')}${sys('lt2', 'F3F6F4')}${sys('accent1', '0E9F55')}${sys('accent2', '0B8547')}${sys('accent3', '22C55E')}${sys('accent4', '0A7A41')}${sys('accent5', '4B5563')}${sys('accent6', '111111')}${sys('hlink', '0B8547')}${sys('folHlink', '0A7A41')}</a:clrScheme>
<a:fontScheme name="Approx"><a:majorFont><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme>
<a:fmtScheme name="Approx"><a:fillStyleLst>${fill}${fill}${fill}</a:fillStyleLst><a:lnStyleLst>${ln}${ln}${ln}</a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst>${fill}${fill}${fill}</a:bgFillStyleLst></a:fmtScheme>
</a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>`;
}

function textShape(id, el) {
  const algn = el.align === 'c' ? 'ctr' : 'l';
  const sz = Math.round(el.size * 100);
  const gap = Math.round(el.size * 0.35 * 100);
  const run = (t) => `<a:r><a:rPr lang="en-US" sz="${sz}"${el.bold ? ' b="1"' : ''} dirty="0"><a:solidFill><a:srgbClr val="${el.color}"/></a:solidFill><a:latin typeface="Arial"/><a:cs typeface="Arial"/></a:rPr><a:t>${xml(t)}</a:t></a:r>`;
  const paras = el.paras.map((p, i) => {
    const bullet = p.bullet
      ? `<a:buFont typeface="Arial"/><a:buChar char="•"/>`
      : '<a:buNone/>';
    const mar = p.bullet ? ` marL="${e(el.size * 1.1)}" indent="${-e(el.size * 1.1)}"` : ' marL="0" indent="0"';
    const spc = i < el.paras.length - 1 ? `<a:spcAft><a:spcPts val="${gap}"/></a:spcAft>` : '';
    return `<a:p><a:pPr algn="${algn}"${mar}><a:lnSpc><a:spcPct val="${Math.round(LINE / 1.15 * 100000)}"/></a:lnSpc><a:spcBef><a:spcPts val="0"/></a:spcBef>${spc}${bullet}</a:pPr>${p.text ? run(p.text) : ''}<a:endParaRPr lang="en-US" sz="${sz}" dirty="0"/></a:p>`;
  }).join('');
  const name = el.role === 'title' ? 'Title' : el.role === 'body2' ? 'Text 2' : 'Text';
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name} ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(el)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" anchor="t" rtlCol="0"><a:noAutofit/></a:bodyPr><a:lstStyle/>${paras}</p:txBody></p:sp>`;
}

/** Build a .pptx (Buffer) from a deck. */
export function deckToPptx(deckIn, { title = 'Presentation', now = Date.now() } = {}) {
  const deck = normalizeDeck(deckIn);
  const th = THEMES[deck.theme];
  const files = []; const media = [];
  const slideIds = deck.slides.map((s, i) => {
    const shapes = []; const srels = [['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml']];
    let id = 2;
    for (const el of slideBoxes(s, deck.theme)) {
      if (el.type === 'rect') shapes.push(`<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Accent ${id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(el)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="${el.color}"/></a:solidFill><a:ln><a:noFill/></a:ln></p:spPr></p:sp>`);
      else if (el.type === 'text') { if (el.empty) continue; shapes.push(textShape(id, el)); }
      else if (el.type === 'image') {
        const img = parseImage(el.src);
        const n = media.length + 1; const ext = img.type === 'png' ? 'png' : 'jpeg';
        media.push({ name: `ppt/media/image${n}.${ext}`, data: Buffer.from(img.bytes), store: true });
        const rid = `rId${srels.length + 1}`; srels.push([rid, 'image', `../media/image${n}.${ext}`]);
        shapes.push(`<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="Picture ${id}" descr="${xml(el.alt)}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${xfrm(el)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`);
      } else continue;
      id++;
    }
    files.push({ name: `ppt/slides/slide${i + 1}.xml`, data: `${HEAD}<p:sld ${NS}><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="${th.bg}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg><p:spTree>${GRP}${shapes.join('')}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>` });
    files.push({ name: `ppt/slides/_rels/slide${i + 1}.xml.rels`, data: rels(srels) });
    return 256 + i;
  });
  const n = deck.slides.length;
  const iso = new Date(now).toISOString().replace(/\.\d+Z$/, 'Z');
  const CT = 'application/vnd.openxmlformats-officedocument';
  const contentTypes = `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/>`
    + `<Override PartName="/ppt/presentation.xml" ContentType="${CT}.presentationml.presentation.main+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="${CT}.presentationml.slideMaster+xml"/><Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="${CT}.presentationml.slideLayout+xml"/><Override PartName="/ppt/theme/theme1.xml" ContentType="${CT}.theme+xml"/>`
    + `<Override PartName="/ppt/presProps.xml" ContentType="${CT}.presentationml.presProps+xml"/><Override PartName="/ppt/viewProps.xml" ContentType="${CT}.presentationml.viewProps+xml"/><Override PartName="/ppt/tableStyles.xml" ContentType="${CT}.presentationml.tableStyles+xml"/>`
    + deck.slides.map((_, i) => `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="${CT}.presentationml.slide+xml"/>`).join('')
    + `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="${CT}.extended-properties+xml"/></Types>`;
  const master = `${HEAD}<p:sldMaster ${NS}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>${GRP}</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle><a:lvl1pPr><a:defRPr sz="3600"/></a:lvl1pPr></p:titleStyle><p:bodyStyle><a:lvl1pPr><a:defRPr sz="2400"/></a:lvl1pPr></p:bodyStyle><p:otherStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:otherStyle></p:txStyles></p:sldMaster>`;
  const layout = `${HEAD}<p:sldLayout ${NS} type="blank" preserve="1"><p:cSld name="Blank"><p:spTree>${GRP}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;
  const presentation = `${HEAD}<p:presentation ${NS} saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${slideIds.map((sid, i) => `<p:sldId id="${sid}" r:id="rId${10 + i}"/>`).join('')}</p:sldIdLst><p:sldSz cx="${e(W)}" cy="${e(H)}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`;
  files.unshift(
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rels([['rId1', 'officeDocument', 'ppt/presentation.xml'], ['rId2', 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties', 'docProps/core.xml'], ['rId3', 'extended-properties', 'docProps/app.xml']]) },
    { name: 'docProps/core.xml', data: `${HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${xml(title)}</dc:title><dc:creator>Approx</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${iso}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${iso}</dcterms:modified></cp:coreProperties>` },
    { name: 'docProps/app.xml', data: `${HEAD}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Approx</Application><Slides>${n}</Slides></Properties>` },
    { name: 'ppt/presentation.xml', data: presentation },
    { name: 'ppt/_rels/presentation.xml.rels', data: rels([['rId1', 'slideMaster', 'slideMasters/slideMaster1.xml'], ['rId2', 'theme', 'theme/theme1.xml'], ['rId3', 'presProps', 'presProps.xml'], ['rId4', 'viewProps', 'viewProps.xml'], ['rId5', 'tableStyles', 'tableStyles.xml'], ...deck.slides.map((_, i) => [`rId${10 + i}`, 'slide', `slides/slide${i + 1}.xml`])]) },
    { name: 'ppt/presProps.xml', data: `${HEAD}<p:presentationPr ${NS}/>` },
    { name: 'ppt/viewProps.xml', data: `${HEAD}<p:viewPr ${NS}><p:normalViewPr><p:restoredLeft sz="15620"/><p:restoredTop sz="94660"/></p:normalViewPr><p:gridSpacing cx="76200" cy="76200"/></p:viewPr>` },
    { name: 'ppt/tableStyles.xml', data: `${HEAD}<a:tblStyleLst xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>` },
    { name: 'ppt/slideMasters/slideMaster1.xml', data: master },
    { name: 'ppt/slideMasters/_rels/slideMaster1.xml.rels', data: rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ['rId2', 'theme', '../theme/theme1.xml']]) },
    { name: 'ppt/slideLayouts/slideLayout1.xml', data: layout },
    { name: 'ppt/slideLayouts/_rels/slideLayout1.xml.rels', data: rels([['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml']]) },
    { name: 'ppt/theme/theme1.xml', data: themeXml() },
  );
  return zip([...files, ...media]);
}

// ---------------------------------------------------------------- PDF
const WIN = { '€': 0x80, '‚': 0x82, 'ƒ': 0x83, '„': 0x84, '…': 0x85, '†': 0x86, '‡': 0x87, 'ˆ': 0x88, '‰': 0x89, 'Š': 0x8a, '‹': 0x8b, 'Œ': 0x8c, 'Ž': 0x8e, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97, '˜': 0x98, '™': 0x99, 'š': 0x9a, '›': 0x9b, 'œ': 0x9c, 'ž': 0x9e, 'Ÿ': 0x9f };
/** Text → WinAnsi bytes as a PDF hex string. Characters outside WinAnsi become "?" (the PPTX keeps them). */
function winAnsiHex(s) {
  let out = '';
  for (const ch of s) {
    const c = ch.codePointAt(0);
    const b = (c >= 32 && c <= 126) || (c >= 160 && c <= 255) ? c : WIN[ch] ?? 63;
    out += b.toString(16).padStart(2, '0');
  }
  return `<${out}>`;
}
const rgb = (hex) => [0, 2, 4].map((i) => (parseInt(hex.slice(i, i + 2), 16) / 255).toFixed(4)).join(' ');
const num = (v) => (Math.round(v * 100) / 100).toString();

/** Decode an 8-bit PNG into raw pixel rows (no filters), split into colour and alpha. */
function decodePng(bytes) {
  const buf = Buffer.from(bytes);
  let pos = 8; let ihdr; const idat = []; let plte = null; let trns = null;
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos); const type = buf.toString('latin1', pos + 4, pos + 8); const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') ihdr = { w: data.readUInt32BE(0), h: data.readUInt32BE(4), depth: data[8], color: data[9], interlace: data[12] };
    else if (type === 'PLTE') plte = data; else if (type === 'tRNS') trns = data; else if (type === 'IDAT') idat.push(data); else if (type === 'IEND') break;
    pos += 12 + len;
  }
  const { w, h, color } = ihdr;
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[color];
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * ch; const px = Buffer.alloc(stride * h); let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)]; const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)); const out = px.subarray(y * stride, (y + 1) * stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= ch ? out[i - ch] : 0; const b = prev[i]; const c = i >= ch ? prev[i - ch] : 0;
      let v = line[i];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c; const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      out[i] = v & 0xff;
    }
    prev = out;
  }
  const n = w * h; let colorBuf; let alpha = null; let comps = 3;
  if (color === 0) { colorBuf = px; comps = 1; }
  else if (color === 2) colorBuf = px;
  else if (color === 3) {
    colorBuf = Buffer.alloc(n * 3);
    if (trns) alpha = Buffer.alloc(n, 255);
    for (let i = 0; i < n; i++) { const k = px[i]; plte.copy(colorBuf, i * 3, k * 3, k * 3 + 3); if (alpha && k < trns.length) alpha[i] = trns[k]; }
  } else if (color === 4) { colorBuf = Buffer.alloc(n); alpha = Buffer.alloc(n); comps = 1; for (let i = 0; i < n; i++) { colorBuf[i] = px[i * 2]; alpha[i] = px[i * 2 + 1]; } }
  else { colorBuf = Buffer.alloc(n * 3); alpha = Buffer.alloc(n); for (let i = 0; i < n; i++) { px.copy(colorBuf, i * 3, i * 4, i * 4 + 3); alpha[i] = px[i * 4 + 3]; } }
  if (alpha && alpha.every((v) => v === 255)) alpha = null;
  return { w, h, comps, color: colorBuf, alpha };
}

/** Build a PDF (Buffer) from a deck: one 960 × 540 pt page per slide. */
export function deckToPdf(deckIn, { title = 'Presentation' } = {}) {
  const deck = normalizeDeck(deckIn);
  const th = THEMES[deck.theme];
  const objs = []; // index = object number - 1; each is a Buffer or string
  const add = (o) => { objs.push(o); return objs.length; };
  const stream = (dict, data) => Buffer.concat([Buffer.from(`<< ${dict} /Length ${data.length} >>\nstream\n`, 'latin1'), data, Buffer.from('\nendstream', 'latin1')]);
  const catalog = add(null); const pages = add(null);
  const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const info = add(`<< /Title ${winAnsiHex(title.slice(0, 200))} /Producer (Approx) /Creator (Approx Slides) >>`);
  const kids = [];
  const imgCache = new Map();
  const imageObj = (src) => {
    if (imgCache.has(src)) return imgCache.get(src);
    const img = parseImage(src);
    let ref;
    if (img.type === 'jpeg') {
      ref = add(stream(`/Type /XObject /Subtype /Image /Width ${img.w} /Height ${img.h} /ColorSpace /${img.comps === 1 ? 'DeviceGray' : 'DeviceRGB'} /BitsPerComponent 8 /Filter /DCTDecode`, Buffer.from(img.bytes)));
    } else {
      const p = decodePng(img.bytes);
      const smask = p.alpha ? add(stream(`/Type /XObject /Subtype /Image /Width ${p.w} /Height ${p.h} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`, zlib.deflateSync(p.alpha))) : null;
      ref = add(stream(`/Type /XObject /Subtype /Image /Width ${p.w} /Height ${p.h} /ColorSpace /${p.comps === 1 ? 'DeviceGray' : 'DeviceRGB'} /BitsPerComponent 8 /Filter /FlateDecode${smask ? ` /SMask ${smask} 0 R` : ''}`, zlib.deflateSync(p.color)));
    }
    const name = `Im${imgCache.size + 1}`; imgCache.set(src, { ref, name });
    return imgCache.get(src);
  };
  for (const s of deck.slides) {
    const ops = [`${rgb(th.bg)} rg 0 0 ${W} ${H} re f`];
    const used = new Map();
    for (const el of slideBoxes(s, deck.theme)) {
      if (el.type === 'rect') ops.push(`${rgb(el.color)} rg ${num(el.x)} ${num(H - el.y - el.h)} ${num(el.w)} ${num(el.h)} re f`);
      else if (el.type === 'image') {
        const im = imageObj(el.src); used.set(im.name, im.ref);
        ops.push(`q ${num(el.w)} 0 0 ${num(el.h)} ${num(el.x)} ${num(H - el.y - el.h)} cm /${im.name} Do Q`);
      } else if (el.type === 'text' && !el.empty) {
        const font = el.bold ? 'F2' : 'F1';
        ops.push(`BT /${font} ${num(el.size)} Tf ${rgb(el.color)} rg`);
        for (const ln of el.lines) {
          if (ln.y + el.size * LINE > el.h + 0.5) break; // the PDF cuts text that does not fit; the editor warns about it
          const base = H - (el.y + ln.y + el.size * 0.93);
          if (ln.bullet) ops.push(`1 0 0 1 ${num(el.x)} ${num(base)} Tm ${winAnsiHex('•')} Tj`);
          if (!ln.text) continue;
          const width = textWidth(ln.text, el.size, el.bold);
          const x = el.align === 'c' ? el.x + (el.w - width) / 2 : el.x + ln.indent;
          ops.push(`1 0 0 1 ${num(x)} ${num(base)} Tm ${winAnsiHex(ln.text)} Tj`);
        }
        ops.push('ET');
      }
    }
    const content = add(stream('/Filter /FlateDecode', zlib.deflateSync(Buffer.from(ops.join('\n'), 'latin1'))));
    const xo = used.size ? ` /XObject << ${[...used].map(([n, r]) => `/${n} ${r} 0 R`).join(' ')} >>` : '';
    kids.push(add(`<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >>${xo} >> /Contents ${content} 0 R >>`));
  }
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pages} 0 R >>`;
  objs[pages - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  const chunks = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')]; let len = chunks[0].length; const offsets = [];
  objs.forEach((o, i) => {
    offsets.push(len);
    const b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`, 'latin1'), Buffer.isBuffer(o) ? o : Buffer.from(o, 'latin1'), Buffer.from('\nendobj\n', 'latin1')]);
    chunks.push(b); len += b.length;
  });
  const xref = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${len}\n%%EOF\n`;
  chunks.push(Buffer.from(xref, 'latin1'));
  return Buffer.concat(chunks);
}

