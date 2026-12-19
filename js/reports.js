// Shareable reports: PDF (jsPDF), Word (.docx, built here), and CSV for spreadsheets.

import { makeZip } from './zip.js';
import { scaledJpeg } from './images.js';
import { fmtMoney, fmtDate, totalValue, tagSummary } from './model.js';

// Report photos are re-sized copies, so a 100-item report stays small enough to email.
const LIST_PHOTO_PX = 640;   // "List" layout (about 4 items per page)
const PAGE_PHOTO_PX = 1024;  // "One per page" layout: the stored photo as-is

const bytesOf = async (blob) => new Uint8Array(typeof blob.arrayBuffer === 'function' ? await blob.arrayBuffer() : await new Response(blob).arrayBuffer());

async function reportPhoto(getPhoto, rec, layout) {
  if (!rec.photoInfo) return null;
  try {
    const blob = await getPhoto(rec.id);
    if (!blob) return null;
    const max = layout === 'page' ? PAGE_PHOTO_PX : LIST_PHOTO_PX;
    const s = await scaledJpeg(blob, max, 0.74);
    return { bytes: await bytesOf(s.blob), w: s.w, h: s.h };
  } catch (err) {
    console.warn('Report photo failed for', rec.title, err);
    return null;
  }
}

function subtitle(items, filterNote) {
  const n = items.length;
  const parts = [`Prepared ${fmtDate(new Date().toISOString())}`, `${n} item${n === 1 ? '' : 's'}`, `Total approx. value ${fmtMoney(totalValue(items))}`];
  return { line: parts.join('  ·  '), filter: filterNote ? `Showing: ${filterNote}` : '' };
}

// ---------------------------------------------------------------------------
// PDF
// ---------------------------------------------------------------------------

let jsPdfPromise = null;
function loadJsPdf() {
  if (window.jspdf && window.jspdf.jsPDF) return Promise.resolve(window.jspdf.jsPDF);
  if (!jsPdfPromise) {
    jsPdfPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = new URL('../vendor/jspdf.umd.min.js', import.meta.url).href;
      s.onload = () => (window.jspdf && window.jspdf.jsPDF ? resolve(window.jspdf.jsPDF) : reject(new Error('PDF maker didn’t load.')));
      s.onerror = () => { jsPdfPromise = null; reject(new Error('Couldn’t load the PDF maker. Check your connection and try again.')); };
      document.head.appendChild(s);
    });
  }
  return jsPdfPromise;
}

// The built-in PDF fonts cover Western European text (Windows-1252). Anything else is
// simplified (accents stripped) or replaced, rather than coming out as garbage.
const CP1252_EXTRA = new Set('€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ');
const pdfOk = (ch) => {
  const c = ch.codePointAt(0);
  return c === 10 || (c >= 0x20 && c <= 0x7e) || (c >= 0xa0 && c <= 0xff) || CP1252_EXTRA.has(ch);
};
function pdfText(s) {
  let out = '';
  for (const ch of String(s ?? '').replace(/\r\n?/g, '\n').replace(/\t/g, '    ')) {
    if (pdfOk(ch)) { out += ch; continue; }
    const simple = ch.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
    out += simple && [...simple].every(pdfOk) ? simple : '?';
  }
  return out;
}

const C = {
  ink: [28, 29, 27],
  muted: [107, 106, 100],
  accent: [47, 93, 80],
  line: [220, 214, 203],
  box: [236, 232, 224],
};

export async function makePdf({ items, title, layout, filterNote, getPhoto, onProgress = () => {} }) {
  const JsPDF = await loadJsPdf();
  const doc = new JsPDF({ unit: 'pt', format: 'letter', compress: true });
  doc.setProperties({ title: pdfText(title), creator: 'Inventory app' });

  const PW = doc.internal.pageSize.getWidth();
  const PH = doc.internal.pageSize.getHeight();
  const M = 44;
  const W = PW - 2 * M;
  const BOTTOM = PH - M - 18; // leave room for the footer
  let y = M;

  const font = (size, style = 'normal', color = C.ink) => {
    doc.setFont('helvetica', style);
    doc.setFontSize(size);
    doc.setTextColor(...color);
  };
  const lh = (size) => size * 1.28;
  const newPage = () => { doc.addPage(); y = M; };
  const ensure = (h) => { if (y + h > BOTTOM) newPage(); };
  const rule = (yy, color = C.line) => { doc.setDrawColor(...color); doc.setLineWidth(0.6); doc.line(M, yy, M + W, yy); };
  const lines = (text, width) => doc.splitTextToSize(pdfText(text), width);

  /** Write wrapped text at x, flowing onto new pages if needed. */
  const flow = (text, x, width, size, style, color) => {
    font(size, style, color);
    for (const ln of lines(text, width)) {
      ensure(lh(size));
      doc.text(ln, x, y + size);
      y += lh(size);
    }
  };

  // ----- Title block -----
  const sub = subtitle(items, filterNote);
  flow(title, M, W, 22, 'bold');
  y += 2;
  flow(sub.line, M, W, 10, 'normal', C.muted);
  if (sub.filter) flow(sub.filter, M, W, 10, 'normal', C.muted);
  y += 14;

  // ----- Summary by tag -----
  const rows = tagSummary(items);
  if (rows.length) {
    ensure(60);
    font(12, 'bold');
    doc.text('Summary by tag', M, y + 12);
    y += 22;
    const colCount = M + W - 130;
    const colValue = M + W;
    const head = () => {
      font(8.5, 'bold', C.muted);
      doc.text('TAG', M, y + 9);
      doc.text('ITEMS', colCount, y + 9, { align: 'right' });
      doc.text('APPROX. VALUE', colValue, y + 9, { align: 'right' });
      y += 14;
      rule(y);
      y += 3;
    };
    head();
    for (const r of rows) {
      if (y + 16 > BOTTOM) { newPage(); head(); }
      font(10, 'normal');
      doc.text(lines(r.tag, colCount - M - 60)[0] || '', M, y + 11);
      doc.text(String(r.count), colCount, y + 11, { align: 'right' });
      doc.text(fmtMoney(r.value), colValue, y + 11, { align: 'right' });
      y += 16;
    }
    rule(y + 1);
    y += 6;
    font(8.5, 'normal', C.muted);
    if (rows.some((r) => r.tag !== '(no tag)') && items.some((it) => it.tags.length > 1)) {
      doc.text('Items with several tags are counted under each of them.', M, y + 9);
      y += 14;
    }
    y += 12;
  }

  // ----- Items -----
  if (layout === 'page') {
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const photo = await reportPhoto(getPhoto, it, 'page');
      newPage();
      flow(it.title, M, W, 18, 'bold');
      y += 2;
      flow(it.value !== null ? fmtMoney(it.value) : 'No value given', M, W, 13, 'bold', it.value !== null ? C.accent : C.muted);
      if (it.tags.length) flow(`Tags: ${it.tags.join(', ')}`, M, W, 9.5, 'normal', C.muted);
      y += 10;
      if (photo) {
        const maxH = Math.min(400, BOTTOM - y - 80);
        const s = Math.min(W / photo.w, maxH / photo.h);
        const w = photo.w * s;
        const h = photo.h * s;
        doc.addImage(photo.bytes, 'JPEG', M + (W - w) / 2, y, w, h, `p${i}`, 'NONE');
        y += h + 14;
      }
      if (it.description) {
        flow(it.description, M, W, 10.5, 'normal');
        y += 6;
      }
      flow(metaLine(it), M, W, 8.5, 'normal', C.muted);
      onProgress(i + 1, items.length);
    }
  } else {
    const BOX_W = 150;
    const BOX_H = 112;
    const TX = M + BOX_W + 16;
    const TW = W - BOX_W - 16;

    // Each item's text as a list of lines, so a long description can carry on to the next page.
    const textLines = (it) => {
      const out = [];
      const add = (list, size, style, color, gap = 0) => list.forEach((t, k) => out.push({ t, size, style, color, gap: k ? 0 : gap }));
      font(12, 'bold');
      add(lines(it.title, TW), 12, 'bold', C.ink);
      add([it.value !== null ? fmtMoney(it.value) : 'No value given'], it.value !== null ? 11 : 10, it.value !== null ? 'bold' : 'normal', it.value !== null ? C.accent : C.muted);
      font(8.5, 'normal');
      if (it.tags.length) add(lines(`Tags: ${it.tags.join(', ')}`, TW), 8.5, 'normal', C.muted, 4);
      font(9.5, 'normal');
      if (it.description) add(lines(it.description, TW), 9.5, 'normal', C.ink, 4);
      add([pdfText(metaLine(it))], 8, 'normal', C.muted, 4);
      return out;
    };
    const height = (ls) => ls.reduce((h, l) => h + l.gap + lh(l.size), 0);

    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const photo = await reportPhoto(getPhoto, it, 'list');
      const tls = textLines(it);
      const rowH = Math.max(BOX_H, height(tls));
      // Start the item where at least its photo (or the whole item, if shorter) fits.
      const need = Math.min(rowH, BOX_H + 4) + 14;

      if (i === 0) { // keep the "Items" heading with the first item
        ensure(30 + (rowH + 14 <= BOTTOM - M - 30 ? rowH + 14 : need));
        font(12, 'bold');
        doc.text('Items', M, y + 12);
        y += 20;
        rule(y);
        y += 10;
      }
      if (y + rowH + 14 > BOTTOM && (y + need > BOTTOM || rowH <= BOTTOM - M)) newPage();

      // Photo
      const top = y;
      if (photo) {
        const s = Math.min(BOX_W / photo.w, BOX_H / photo.h);
        const w = photo.w * s;
        const h = photo.h * s;
        doc.addImage(photo.bytes, 'JPEG', M + (BOX_W - w) / 2, top, w, h, `p${i}`, 'NONE');
      } else {
        doc.setFillColor(...C.box);
        doc.roundedRect(M, top, BOX_W, BOX_H, 6, 6, 'F');
        font(9, 'normal', C.muted);
        doc.text('No photo', M + BOX_W / 2, top + BOX_H / 2 + 3, { align: 'center' });
      }
      let photoBottom = top + BOX_H;

      // Text, continuing on the next page if it runs long
      let ty = top;
      for (const l of tls) {
        ty += l.gap;
        if (ty + lh(l.size) > BOTTOM) {
          newPage();
          ty = y;
          photoBottom = 0;
        }
        font(l.size, l.style, l.color);
        doc.text(l.t, TX, ty + l.size);
        ty += lh(l.size);
      }

      y = Math.max(ty, photoBottom) + 7;
      rule(y);
      y += 7;
      onProgress(i + 1, items.length);
    }
  }

  // ----- Footer on every page -----
  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    font(8, 'normal', C.muted);
    doc.text(lines(title, W - 120)[0] || '', M, PH - M + 6);
    doc.text(`Page ${p} of ${pages}`, M + W, PH - M + 6, { align: 'right' });
  }

  return doc.output('blob');
}

function metaLine(it) {
  const edited = it.updatedAt && fmtDate(it.updatedAt) !== fmtDate(it.createdAt) ? ` · Updated ${fmtDate(it.updatedAt)}` : '';
  return `Added ${fmtDate(it.createdAt)}${edited}`;
}

// ---------------------------------------------------------------------------
// Word (.docx)
// ---------------------------------------------------------------------------

const xmlEsc = (s) => String(s ?? '')
  // eslint-disable-next-line no-control-regex
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
  + 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
  + 'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" '
  + 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
  + 'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';

const EMU_PER_IN = 914400;
const TW_PER_IN = 1440;
const ACCENT = '2F5D50';
const MUTED = '6B6A64';

/** A run of text. Newlines become line breaks. */
function run(text, { b = false, color = null, sz = null } = {}) {
  const rPr = (b ? '<w:b/><w:bCs/>' : '') + (color ? `<w:color w:val="${color}"/>` : '') + (sz ? `<w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/>` : '');
  const pieces = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  return pieces.map((p, i) =>
    `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ''}${i ? '<w:br/>' : ''}<w:t xml:space="preserve">${xmlEsc(p)}</w:t></w:r>`
  ).join('');
}

function para(runs, { style = null, jc = null, after = null, before = null, keepNext = false, pageBreakBefore = false } = {}) {
  const spacing = after !== null || before !== null
    ? `<w:spacing${before !== null ? ` w:before="${before}"` : ''}${after !== null ? ` w:after="${after}"` : ''}/>` : '';
  const pPr = (style ? `<w:pStyle w:val="${style}"/>` : '') + (keepNext ? '<w:keepNext/>' : '')
    + (pageBreakBefore ? '<w:pageBreakBefore/>' : '') + spacing + (jc ? `<w:jc w:val="${jc}"/>` : '');
  return `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}${runs}</w:p>`;
}

function picture(rid, id, wIn, hIn) {
  const cx = Math.round(wIn * EMU_PER_IN);
  const cy = Math.round(hIn * EMU_PER_IN);
  return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">`
    + `<wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/>`
    + `<wp:docPr id="${id}" name="Photo ${id}"/>`
    + `<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>`
    + `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">`
    + `<pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="photo${id}.jpeg"/><pic:cNvPicPr/></pic:nvPicPr>`
    + `<pic:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>`
    + `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>`
    + `</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
}

const border = (side, val = 'single', sz = 4, color = 'DCD6CB') => `<w:${side} w:val="${val}" w:sz="${sz}" w:space="0" w:color="${color}"/>`;

function table(cols, rowsXml, { borders = 'rows' } = {}) {
  const b = borders === 'rows'
    ? border('top', 'nil') + border('left', 'nil') + border('bottom', 'single') + border('right', 'nil') + border('insideH', 'single') + border('insideV', 'nil')
    : border('top', 'nil') + border('left', 'nil') + border('bottom', 'nil') + border('right', 'nil') + border('insideH', 'nil') + border('insideV', 'nil');
  const total = cols.reduce((a, c) => a + c, 0);
  return `<w:tbl><w:tblPr><w:tblW w:w="${total}" w:type="dxa"/><w:tblBorders>${b}</w:tblBorders><w:tblLayout w:type="fixed"/>`
    + `<w:tblCellMar><w:top w:w="100" w:type="dxa"/><w:left w:w="80" w:type="dxa"/><w:bottom w:w="100" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tblCellMar></w:tblPr>`
    + `<w:tblGrid>${cols.map((c) => `<w:gridCol w:w="${c}"/>`).join('')}</w:tblGrid>${rowsXml}</w:tbl>`;
}

const cell = (width, content, { shade = null, vAlign = null } = {}) =>
  `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${shade ? `<w:shd w:val="clear" w:color="auto" w:fill="${shade}"/>` : ''}${vAlign ? `<w:vAlign w:val="${vAlign}"/>` : ''}</w:tcPr>${content || '<w:p/>'}</w:tc>`;

const row = (cells, { header = false, cantSplit = false } = {}) =>
  `<w:tr>${header || cantSplit ? `<w:trPr>${cantSplit ? '<w:cantSplit/>' : ''}${header ? '<w:tblHeader/>' : ''}</w:trPr>` : ''}${cells}</w:tr>`;

export async function makeDocx({ items, title, layout, filterNote, getPhoto, onProgress = () => {} }) {
  const CONTENT_TW = 12240 - 2 * 1080; // Letter, 0.75" margins → 10080 twips (7")
  const media = [];   // { name, bytes }
  const rels = [];    // { id, target }
  let picId = 0;

  const addImage = (photo) => {
    picId++;
    const name = `photo${picId}.jpeg`;
    const rid = `rIdImg${picId}`;
    media.push({ name, bytes: photo.bytes });
    rels.push({ id: rid, target: `media/${name}` });
    return { rid, id: picId };
  };

  const sub = subtitle(items, filterNote);
  let body = para(run(title), { style: 'Title' })
    + para(run(sub.line, { color: MUTED }), { after: sub.filter ? 0 : 240 });
  if (sub.filter) body += para(run(sub.filter, { color: MUTED }), { after: 240 });

  // Summary by tag
  const sums = tagSummary(items);
  if (sums.length) {
    body += para(run('Summary by tag'), { style: 'Heading1' });
    const cols = [5880, 1700, 2500];
    const hdr = row(
      cell(cols[0], para(run('Tag', { b: true, color: MUTED, sz: 18 })), { shade: 'ECE8E0' })
      + cell(cols[1], para(run('Items', { b: true, color: MUTED, sz: 18 }), { jc: 'right' }), { shade: 'ECE8E0' })
      + cell(cols[2], para(run('Approx. value', { b: true, color: MUTED, sz: 18 }), { jc: 'right' }), { shade: 'ECE8E0' }),
      { header: true },
    );
    const body2 = sums.map((r) => row(
      cell(cols[0], para(run(r.tag)))
      + cell(cols[1], para(run(String(r.count)), { jc: 'right' }))
      + cell(cols[2], para(run(fmtMoney(r.value)), { jc: 'right' })),
      { cantSplit: true },
    )).join('');
    body += table(cols, hdr + body2);
    if (items.some((it) => it.tags.length > 1)) {
      body += para(run('Items with several tags are counted under each of them.', { color: MUTED, sz: 17 }), { before: 80 });
    }
  }

  if (layout === 'page') {
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const photo = await reportPhoto(getPhoto, it, 'page');
      body += para(run(it.title), { style: 'Heading1', pageBreakBefore: true });
      body += para(run(it.value !== null ? fmtMoney(it.value) : 'No value given', { b: it.value !== null, color: it.value !== null ? ACCENT : MUTED, sz: 28 }), { after: 40 });
      if (it.tags.length) body += para(run(`Tags: ${it.tags.join(', ')}`, { color: MUTED, sz: 18 }), { after: 160 });
      if (photo) {
        const s = Math.min(7 / photo.w, 5.2 / photo.h); // fit 7" x 5.2"
        const { rid, id } = addImage(photo);
        body += para(picture(rid, id, photo.w * s, photo.h * s), { jc: 'center', after: 200 });
      }
      if (it.description) body += para(run(it.description), { after: 160 });
      body += para(run(metaLine(it), { color: MUTED, sz: 17 }));
      onProgress(i + 1, items.length);
    }
  } else if (items.length) {
    body += para(run('Items'), { style: 'Heading1', before: 360 });
    const cols = [3000, CONTENT_TW - 3000];
    const imgMaxW = 1.95;   // inches (column is ~2.08" incl. cell padding)
    const imgMaxH = 1.6;
    let rowsXml = '';
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const photo = await reportPhoto(getPhoto, it, 'list');
      let left;
      if (photo) {
        const s = Math.min(imgMaxW / photo.w, imgMaxH / photo.h);
        const { rid, id } = addImage(photo);
        left = para(picture(rid, id, photo.w * s, photo.h * s));
      } else {
        left = para(run('No photo', { color: MUTED, sz: 18 }));
      }
      let right = para(run(it.title, { b: true, sz: 24 }), { after: 20 })
        + para(run(it.value !== null ? fmtMoney(it.value) : 'No value given', { b: it.value !== null, color: it.value !== null ? ACCENT : MUTED, sz: 22 }), { after: 40 });
      if (it.tags.length) right += para(run(`Tags: ${it.tags.join(', ')}`, { color: MUTED, sz: 17 }), { after: 60 });
      if (it.description) right += para(run(it.description, { sz: 19 }), { after: 60 });
      right += para(run(metaLine(it), { color: MUTED, sz: 16 }), { after: 0 });
      rowsXml += row(cell(cols[0], left) + cell(cols[1], right), { cantSplit: true });
      onProgress(i + 1, items.length);
    }
    body += table(cols, rowsXml);
  }

  const sectPr = '<w:sectPr><w:footerReference w:type="default" r:id="rIdFooter"/>'
    + '<w:pgSz w:w="12240" w:h="15840"/>'
    + '<w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080" w:header="576" w:footer="576" w:gutter="0"/></w:sectPr>';

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document ${NS}><w:body>${body}${sectPr}</w:body></w:document>`;

  const footerXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:ftr ${NS}>`
    + '<w:p><w:pPr><w:tabs><w:tab w:val="right" w:pos="10080"/></w:tabs></w:pPr>'
    + run(title, { color: MUTED, sz: 16 })
    + `<w:r><w:rPr><w:color w:val="${MUTED}"/><w:sz w:val="16"/></w:rPr><w:tab/><w:t xml:space="preserve">Page </w:t></w:r>`
    + `<w:fldSimple w:instr=" PAGE "><w:r><w:rPr><w:color w:val="${MUTED}"/><w:sz w:val="16"/></w:rPr><w:t>1</w:t></w:r></w:fldSimple>`
    + `<w:r><w:rPr><w:color w:val="${MUTED}"/><w:sz w:val="16"/></w:rPr><w:t xml:space="preserve"> of </w:t></w:r>`
    + `<w:fldSimple w:instr=" NUMPAGES "><w:r><w:rPr><w:color w:val="${MUTED}"/><w:sz w:val="16"/></w:rPr><w:t>1</w:t></w:r></w:fldSimple>`
    + '</w:p></w:ftr>';

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="21"/><w:szCs w:val="21"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault>
<w:pPrDefault><w:pPr><w:spacing w:after="80" w:line="264" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:after="60"/></w:pPr><w:rPr><w:rFonts w:ascii="Georgia" w:hAnsi="Georgia"/><w:b/><w:color w:val="1C1D1B"/><w:sz w:val="48"/><w:szCs w:val="48"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:rFonts w:ascii="Georgia" w:hAnsi="Georgia"/><w:b/><w:color w:val="1C1D1B"/><w:sz w:val="30"/><w:szCs w:val="30"/></w:rPr></w:style>
<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>
</w:styles>`;

  const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
<Relationship Id="rIdFooter" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>
${rels.map((r) => `<Relationship Id="${r.id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${r.target}"/>`).join('\n')}
</Relationships>`;

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Default Extension="jpeg" ContentType="image/jpeg"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>
<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
</Types>`;

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`;

  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const core = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<dc:title>${xmlEsc(title)}</dc:title><dc:creator>Inventory app</dc:creator>
<dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified>
</cp:coreProperties>`;
  const app = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>Inventory app</Application></Properties>`;

  return makeZip([
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rootRels },
    { name: 'docProps/core.xml', data: core },
    { name: 'docProps/app.xml', data: app },
    { name: 'word/document.xml', data: documentXml },
    { name: 'word/styles.xml', data: stylesXml },
    { name: 'word/footer1.xml', data: footerXml },
    { name: 'word/_rels/document.xml.rels', data: docRels },
    ...media.map((m) => ({ name: `word/media/${m.name}`, data: m.bytes })),
  ], 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
}

// ---------------------------------------------------------------------------
// CSV (opens in Excel, Numbers, Google Sheets). No photos.
// ---------------------------------------------------------------------------

export function makeCsv(items) {
  const q = (v) => {
    const s = String(v ?? '');
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = ['Title', 'Approx. value (USD)', 'Tags', 'Description', 'Has photo', 'Added', 'Updated', 'ID'];
  const day = (iso) => (iso ? iso.slice(0, 10) : '');
  const rowsCsv = items.map((it) => [
    it.title, it.value ?? '', it.tags.join('; '), it.description, it.photoInfo ? 'yes' : 'no',
    day(it.createdAt), day(it.updatedAt), it.id,
  ].map(q).join(','));
  return new Blob(['\uFEFF' + [head.join(','), ...rowsCsv].join('\r\n') + '\r\n'], { type: 'text/csv' });
}
