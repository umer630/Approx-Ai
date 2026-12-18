// Native Word (.docx) export for documents: Markdown → Office Open XML, with no external library.
// Supports headings, paragraphs, bold/italic/strike/inline code, links (http/https/mailto only), bullet and numbered
// lists (nested by indentation), block quotes, fenced code blocks, horizontal rules and pipe tables (as real Word
// tables). Urdu/Arabic-script paragraphs are written right-to-left.
import { zip } from './slidesexport.js';

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const esc = (s) => String(s).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const RTL = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/;
export const MAX_DOCX_SOURCE = 2_000_000;

/** Inline Markdown → runs. `links` collects hyperlink targets (relationship ids are assigned by the caller). */
function runs(text, ctx, base = {}) {
  const out = [];
  const re = /(\*\*|__)(.+?)\1|~~(.+?)~~|`([^`]+)`|\[([^\]]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)|(\*|_)([^*_]+?)\7/g;
  let last = 0; let m;
  const plain = (t, st) => { if (t) out.push(run(t, st)); };
  while ((m = re.exec(text))) {
    plain(text.slice(last, m.index), base);
    if (m[2] !== undefined) out.push(...runs(m[2], ctx, { ...base, b: true }));
    else if (m[3] !== undefined) out.push(...runs(m[3], ctx, { ...base, strike: true }));
    else if (m[4] !== undefined) out.push(run(m[4], { ...base, code: true }));
    else if (m[5] !== undefined) {
      const url = m[6];
      if (/^(https?:|mailto:)/i.test(url)) {
        const id = `rIdL${ctx.links.length + 1}`;
        ctx.links.push({ id, url });
        out.push(`<w:hyperlink r:id="${id}">${runs(m[5], ctx, { ...base, link: true }).join('')}</w:hyperlink>`);
      } else out.push(...runs(m[5], ctx, base));   // anything else (javascript:, file:, relative) stays plain text
    } else if (m[8] !== undefined) out.push(...runs(m[8], ctx, { ...base, i: true }));
    last = re.lastIndex;
  }
  plain(text.slice(last), base);
  return out;
}

function run(t, st) {
  const pr = [st.b && '<w:b/>', st.i && '<w:i/>', st.strike && '<w:strike/>', st.code && '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:shd w:val="clear" w:color="auto" w:fill="F1F5F2"/>',
    st.link && '<w:rStyle w:val="Hyperlink"/>', RTL.test(t) && '<w:rtl/>'].filter(Boolean).join('');
  return `<w:r>${pr ? `<w:rPr>${pr}</w:rPr>` : ''}<w:t xml:space="preserve">${esc(t)}</w:t></w:r>`;
}

function para(content, { style, numId, ilvl = 0, rtl, keep } = {}) {
  const pr = [style && `<w:pStyle w:val="${style}"/>`, keep && '<w:keepNext/>', numId != null && `<w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="${numId}"/></w:numPr>`, rtl && '<w:bidi/>'].filter(Boolean).join('');
  return `<w:p>${pr ? `<w:pPr>${pr}</w:pPr>` : ''}${content}</w:p>`;
}

const cells = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());

function table(rows, ctx) {
  const cols = Math.max(...rows.map((r) => r.length));
  const width = Math.floor(9000 / cols);
  const tr = rows.map((r, i) => `<w:tr>${i === 0 ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}${Array.from({ length: cols }, (_, j) => {
    const t = r[j] || '';
    return `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${i === 0 ? '<w:shd w:val="clear" w:color="auto" w:fill="E6F4EA"/>' : ''}</w:tcPr>${para(runs(t, ctx, i === 0 ? { b: true } : {}).join(''), { rtl: RTL.test(t) })}</w:tc>`;
  }).join('')}</w:tr>`).join('');
  return `<w:tbl><w:tblPr><w:tblStyle w:val="ApproxTable"/><w:tblW w:w="0" w:type="auto"/><w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr><w:tblGrid>${Array.from({ length: cols }, () => `<w:gridCol w:w="${width}"/>`).join('')}</w:tblGrid>${tr}</w:tbl>`;
}

/** Markdown → document.xml body, plus the hyperlinks and numbered-list instances it needs. */
export function markdownBody(md) {
  const ctx = { links: [], numbered: [] };
  const lines = String(md || '').replace(/\r\n?/g, '\n').split('\n');
  const body = [];
  let listNum = null;          // numId of the numbered list in progress
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let m;
    if (/^\s*```/.test(line)) {                              // fenced code block
      const code = [];
      while (++i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i]);
      for (const c of code.length ? code : ['']) body.push(para(run(c || ' ', { code: true }), { style: 'Code' }));
      listNum = null; continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {   // pipe table
      const rows = [cells(line)]; i++;
      while (i + 1 < lines.length && /^\s*\|.*\|\s*$/.test(lines[i + 1])) rows.push(cells(lines[++i]));
      body.push(table(rows, ctx), para('')); listNum = null; continue;
    }
    if ((m = /^(#{1,6})\s+(.*)$/.exec(line))) { body.push(para(runs(m[2], ctx).join(''), { style: `Heading${m[1].length}`, rtl: RTL.test(m[2]), keep: true })); listNum = null; continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { body.push('<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="BFD8C6"/></w:pBdr></w:pPr></w:p>'); listNum = null; continue; }
    if ((m = /^(\s*)[-*+]\s+(?:\[([ xX])\]\s+)?(.*)$/.exec(line))) {
      const box = m[2] === undefined ? '' : m[2].trim() ? '☑ ' : '☐ ';
      body.push(para(runs(box + m[3], ctx).join(''), { style: 'ListParagraph', numId: 1, ilvl: Math.min(8, Math.floor(m[1].replace(/\t/g, '  ').length / 2)), rtl: RTL.test(m[3]) }));
      continue;
    }
    if ((m = /^(\s*)\d+[.)]\s+(.*)$/.exec(line))) {
      const ilvl = Math.min(8, Math.floor(m[1].replace(/\t/g, '  ').length / 2));
      if (listNum == null) { listNum = 2 + ctx.numbered.length; ctx.numbered.push(listNum); }   // a new list starts at 1
      body.push(para(runs(m[2], ctx).join(''), { style: 'ListParagraph', numId: listNum, ilvl, rtl: RTL.test(m[2]) }));
      continue;
    }
    if ((m = /^\s*>\s?(.*)$/.exec(line))) { body.push(para(runs(m[1], ctx).join(''), { style: 'Quote', rtl: RTL.test(m[1]) })); listNum = null; continue; }
    if (!line.trim()) continue;   // blank lines between list items keep the numbering going
    // A paragraph: consecutive plain lines are joined (Markdown soft breaks).
    const textLines = [line.trim()];
    while (i + 1 < lines.length && lines[i + 1].trim() && !/^(#{1,6}\s|\s*[-*+]\s|\s*\d+[.)]\s|\s*>|\s*```|\s*\|)/.test(lines[i + 1])) textLines.push(lines[++i].trim());
    const t = textLines.join(' ');
    body.push(para(runs(t, ctx).join(''), { rtl: RTL.test(t) }));
    listNum = null;
  }
  return { xml: body.join(''), links: ctx.links, numbered: ctx.numbered };
}

const STYLES = `${HEAD}<w:styles ${W_NS}>
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Arial"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-US" w:bidi="ur-PK"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:spacing w:after="240"/></w:pPr><w:rPr><w:b/><w:color w:val="0B6B3A"/><w:sz w:val="48"/></w:rPr></w:style>
${[1, 2, 3, 4, 5, 6].map((n) => `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="${n < 3 ? 280 : 200}" w:after="100"/><w:outlineLvl w:val="${n - 1}"/></w:pPr><w:rPr><w:b/><w:color w:val="${n < 3 ? '0B6B3A' : '1F3A2A'}"/><w:sz w:val="${[36, 30, 26, 24, 22, 22][n - 1]}"/></w:rPr></w:style>`).join('\n')}
<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="60"/><w:ind w:left="720"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:pPr><w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="2E9E5B"/></w:pBdr><w:ind w:left="360"/></w:pPr><w:rPr><w:i/><w:color w:val="44544A"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/><w:shd w:val="clear" w:color="auto" w:fill="F1F5F2"/></w:pPr><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:sz w:val="19"/></w:rPr></w:style>
<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="0B6B3A"/><w:u w:val="single"/></w:rPr></w:style>
<w:style w:type="table" w:styleId="ApproxTable"><w:name w:val="Approx Table"/><w:tblPr><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((s) => `<w:${s} w:val="single" w:sz="4" w:space="0" w:color="BFD8C6"/>`).join('')}</w:tblBorders><w:tblCellMar><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>
</w:styles>`;

function numbering(numbered) {
  const lvl = (i, fmt) => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${fmt}"/><w:lvlText w:val="${fmt === 'bullet' ? ['•', '◦', '▪'][i % 3] : `%${i + 1}.`}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${720 + i * 360}" w:hanging="360"/></w:pPr></w:lvl>`;
  const levels = (fmt) => Array.from({ length: 9 }, (_, i) => lvl(i, fmt === 'decimal' ? ['decimal', 'lowerLetter', 'lowerRoman'][i % 3] : 'bullet')).join('');
  return `${HEAD}<w:numbering ${W_NS}><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>${levels('bullet')}</w:abstractNum>`
    + `<w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>${levels('decimal')}</w:abstractNum>`
    + '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>'
    + numbered.map((id) => `<w:num w:numId="${id}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>`).join('')
    + '</w:numbering>';
}

/** { title, markdown } → .docx bytes (Buffer). */
export function markdownToDocx({ title = 'Document', markdown = '', author = 'Approx AI', updatedAt = Date.now() } = {}) {
  const src = String(markdown).slice(0, MAX_DOCX_SOURCE);
  const { xml, links, numbered } = markdownBody(src);
  // Don't repeat the title when the document already starts with the same heading.
  const firstHeading = /^\s*#\s+(.+)$/m.exec(src.split('\n').find((l) => l.trim()) || '')?.[1]?.trim();
  const titlePara = firstHeading && firstHeading === String(title).trim() ? '' : para(run(String(title), {}), { style: 'Title', rtl: RTL.test(title) });
  const doc = `${HEAD}<w:document ${W_NS}><w:body>${titlePara}${xml || para('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1300" w:bottom="1440" w:left="1300" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  const iso = new Date(updatedAt || Date.now()).toISOString().replace(/\.\d+Z$/, 'Z');
  const relsXml = (items) => `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.join('')}</Relationships>`;
  return zip([
    { name: '[Content_Types].xml', data: `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>` },
    { name: '_rels/.rels', data: relsXml([`<Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/>`, '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>', `<Relationship Id="rId3" Type="${REL}/extended-properties" Target="docProps/app.xml"/>`]) },
    { name: 'word/document.xml', data: doc },
    { name: 'word/styles.xml', data: STYLES },
    { name: 'word/numbering.xml', data: numbering(numbered) },
    { name: 'word/_rels/document.xml.rels', data: relsXml([`<Relationship Id="rIdS" Type="${REL}/styles" Target="styles.xml"/>`, `<Relationship Id="rIdN" Type="${REL}/numbering" Target="numbering.xml"/>`,
      ...links.map((l) => `<Relationship Id="${l.id}" Type="${REL}/hyperlink" Target="${esc(l.url)}" TargetMode="External"/>`)]) },
    { name: 'docProps/core.xml', data: `${HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${esc(title)}</dc:title><dc:creator>${esc(author)}</dc:creator><dcterms:modified xsi:type="dcterms:W3CDTF">${iso}</dcterms:modified></cp:coreProperties>` },
    { name: 'docProps/app.xml', data: `${HEAD}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Approx AI</Application></Properties>` },
  ]);
}
