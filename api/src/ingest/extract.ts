// Turns an uploaded file into pages of blocks. A block is either running text or a table
// (rows of cells). Page numbers are kept so that every answer can point to its page.
import mammoth from 'mammoth';

export type Block = { kind: 'text'; text: string } | { kind: 'table'; rows: string[] };
export interface Page {
  page: number | null; // null for formats without pages (txt, md, docx)
  blocks: Block[];
}
export interface Extracted {
  pages: Page[];
  pageCount: number | null;
  warnings: string[];
}

export class ExtractError extends Error {}

export type FileKind = 'pdf' | 'docx' | 'txt' | 'md';

export function detectKind(filename: string, buf: Buffer): FileKind | null {
  const ext = filename.toLowerCase().split('.').pop() ?? '';
  if (ext === 'pdf') return buf.subarray(0, 5).toString('latin1') === '%PDF-' ? 'pdf' : null;
  if (ext === 'docx') return buf[0] === 0x50 && buf[1] === 0x4b ? 'docx' : null;
  if (ext === 'txt' || ext === 'md' || ext === 'markdown') {
    if (buf.includes(0)) return null; // binary file with a text extension
    return ext === 'txt' ? 'txt' : 'md';
  }
  return null;
}

export async function extract(kind: FileKind, buf: Buffer, maxPages: number): Promise<Extracted> {
  switch (kind) {
    case 'pdf':
      return extractPdf(buf, maxPages);
    case 'docx':
      return extractDocx(buf);
    default:
      return extractPlain(buf.toString('utf8'));
  }
}

// ---------------- PDF ----------------

interface Item { x: number; y: number; w: number; h: number; s: string }
interface Line { y: number; h: number; text: string; cells: string[] }

async function extractPdf(buf: Buffer, maxPages: number): Promise<Extracted> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({
    data: new Uint8Array(buf),
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
  });
  let doc;
  try {
    doc = await task.promise;
  } catch (e) {
    await task.destroy().catch(() => {});
    const msg = (e as Error).message || '';
    if (/password/i.test(msg)) throw new ExtractError('This PDF is password-protected. Remove the password and upload it again.');
    throw new ExtractError('This file could not be read as a PDF.');
  }
  const rawPages: { page: number; lines: Line[] }[] = [];
  try {
    if (doc.numPages > maxPages) {
      throw new ExtractError(`This PDF has ${doc.numPages} pages; the limit is ${maxPages}.`);
    }
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      const items: Item[] = [];
      for (const it of content.items as unknown[]) {
        const t = it as { str?: string; transform?: number[]; width?: number; height?: number };
        if (typeof t.str !== 'string' || !t.transform) continue;
        if (!t.str.trim()) continue;
        items.push({ x: t.transform[4], y: t.transform[5], w: t.width ?? 0, h: Math.abs(t.height || t.transform[3] || 10), s: t.str });
      }
      rawPages.push({ page: p, lines: toLines(items) });
      page.cleanup();
    }
  } finally {
    await task.destroy().catch(() => {});
  }

  const warnings: string[] = [];
  const totalChars = rawPages.reduce((n, p) => n + p.lines.reduce((m, l) => m + l.text.length, 0), 0);
  if (totalChars < 20 * Math.max(1, rawPages.length) && totalChars < 2000) {
    throw new ExtractError('No text layer found: this PDF looks scanned (images of pages). Scanned PDFs need OCR, which this version does not do.');
  }
  const emptyPages = rawPages.filter((p) => p.lines.length === 0).length;
  if (emptyPages > 0) warnings.push(`${emptyPages} page(s) had no readable text (scanned images or blank) and cannot be searched.`);

  removeRepeatedHeaders(rawPages);
  const pages = rawPages.map((p) => ({ page: p.page, blocks: toBlocks(p.lines) }));
  return { pages, pageCount: rawPages.length, warnings };
}

// Group text items into visual lines, then split each line into cells where the horizontal
// gap is much wider than a normal space. Lines with several cells are table rows.
function toLines(items: Item[]): Line[] {
  items.sort((a, b) => b.y - a.y || a.x - b.x);
  const groups: Item[][] = [];
  for (const it of items) {
    const g = groups[groups.length - 1];
    if (g && Math.abs(g[0].y - it.y) <= Math.max(2, Math.min(g[0].h, it.h) * 0.45)) g.push(it);
    else groups.push([it]);
  }
  return groups.map((g) => {
    g.sort((a, b) => a.x - b.x);
    const cells: string[] = [];
    let cur = '';
    for (let i = 0; i < g.length; i++) {
      const it = g[i];
      if (i === 0) { cur = it.s; continue; }
      const prev = g[i - 1];
      const charW = prev.w > 0 && prev.s.length ? prev.w / prev.s.length : prev.h * 0.5;
      const gap = it.x - (prev.x + prev.w);
      if (gap > Math.max(charW * 2.2, prev.h * 1.1, 6)) {
        cells.push(cur.trim());
        cur = it.s;
      } else if (gap > charW * 0.2 && !cur.endsWith(' ') && !it.s.startsWith(' ')) {
        cur += ' ' + it.s;
      } else {
        cur += it.s;
      }
    }
    cells.push(cur.trim());
    const clean = cells.map((c) => c.replace(/\s+/g, ' ')).filter(Boolean);
    return { y: g[0].y, h: g[0].h, text: clean.join(' '), cells: clean };
  });
}

// Page headers / footers ("Company Confidential", "Page 3 of 40") repeat on most pages and
// only add noise to search, so lines that repeat at the top or bottom of many pages are dropped.
function removeRepeatedHeaders(pages: { lines: Line[] }[]) {
  if (pages.length < 3) return;
  const norm = (s: string) => s.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
  const counts = new Map<string, number>();
  for (const p of pages) {
    const edge = new Set([...p.lines.slice(0, 2), ...p.lines.slice(-2)].map((l) => norm(l.text)));
    for (const k of edge) counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const limit = Math.max(3, Math.ceil(pages.length * 0.5));
  const repeated = new Set([...counts].filter(([k, n]) => n >= limit && k.length > 0 && k.length < 120).map(([k]) => k));
  if (!repeated.size) return;
  for (const p of pages) {
    const n = p.lines.length;
    p.lines = p.lines.filter((l, i) => !((i < 2 || i >= n - 2) && repeated.has(norm(l.text))));
  }
}

function toBlocks(lines: Line[]): Block[] {
  // A table is 2+ consecutive lines with 3+ cells, or 3+ consecutive lines with 2+ cells
  // (key / value tables). Everything else is running text.
  const multi = (l: Line) => l.cells.length >= 2;
  const inTable = new Array<boolean>(lines.length).fill(false);
  for (let i = 0; i < lines.length; ) {
    if (!multi(lines[i])) { i++; continue; }
    let j = i;
    while (j < lines.length && multi(lines[j])) j++;
    const run = lines.slice(i, j);
    const rows3 = run.filter((l) => l.cells.length >= 3).length;
    if (run.length >= 3 || (run.length >= 2 && rows3 >= 2)) for (let k = i; k < j; k++) inTable[k] = true;
    i = j;
  }

  const blocks: Block[] = [];
  let para: string[] = [];
  let rows: string[] = [];
  const flushPara = () => {
    if (para.length) blocks.push({ kind: 'text', text: para.join('\n').replace(/([a-z])-\n([a-z])/g, '$1$2').replace(/\n/g, ' ') });
    para = [];
  };
  const flushRows = () => {
    if (rows.length) blocks.push({ kind: 'table', rows });
    rows = [];
  };
  for (let k = 0; k < lines.length; k++) {
    const l = lines[k];
    if (inTable[k]) {
      flushPara();
      rows.push(l.cells.join(' | '));
      continue;
    }
    flushRows();
    const prev = lines[k - 1];
    if (para.length && prev && prev.y - l.y > prev.h * 2.2) flushPara(); // a big vertical gap starts a new paragraph
    para.push(l.text);
  }
  flushPara();
  flushRows();
  return mergeShort(blocks);
}

// ---------------- DOCX ----------------

async function extractDocx(buf: Buffer): Promise<Extracted> {
  let html: string;
  try {
    html = (await mammoth.convertToHtml({ buffer: buf })).value;
  } catch {
    throw new ExtractError('This file could not be read as a Word document.');
  }
  const blocks: Block[] = [];
  const parts = html.split(/(<table[\s\S]*?<\/table>)/i);
  for (const part of parts) {
    if (/^<table/i.test(part)) {
      const rows = [...part.matchAll(/<tr[\s\S]*?<\/tr>/gi)].map((m) =>
        [...m[0].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) => htmlText(c[1]).replace(/\s+/g, ' ').trim()).join(' | '),
      ).filter((r) => r.replace(/[|\s]/g, ''));
      if (rows.length) blocks.push({ kind: 'table', rows });
    } else {
      const text = htmlText(part.replace(/<\/(p|h[1-6]|li)>|<br\s*\/?>/gi, '\n'));
      for (const para of text.split(/\n+/).map((s) => s.trim()).filter(Boolean)) blocks.push({ kind: 'text', text: para });
    }
  }
  if (!blocks.length) throw new ExtractError('This document has no text.');
  return { pages: [{ page: null, blocks: mergeShort(blocks) }], pageCount: null, warnings: [] };
}

function htmlText(s: string): string {
  return s
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

// ---------------- TXT / Markdown ----------------

function extractPlain(raw: string): Extracted {
  const text = raw.replace(/\r\n?/g, '\n');
  if (!text.trim()) throw new ExtractError('This file is empty.');
  const blocks: Block[] = [];
  const lines = text.split('\n');
  let para: string[] = [];
  const flush = () => {
    const t = para.join('\n').trim();
    if (t) blocks.push({ kind: 'text', text: t });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*\|.*\|\s*$/.test(l)) {
      flush();
      const rows: string[] = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
        const cells = lines[i].trim().slice(1, -1).split('|').map((c) => c.trim());
        if (!cells.every((c) => /^:?-{2,}:?$/.test(c) || c === '')) rows.push(cells.join(' | '));
        i++;
      }
      i--;
      if (rows.length) blocks.push({ kind: 'table', rows });
    } else if (!l.trim()) {
      flush();
    } else {
      para.push(l);
    }
  }
  flush();
  return { pages: [{ page: null, blocks: mergeShort(blocks) }], pageCount: null, warnings: [] };
}

// Headings and one-line paragraphs are glued to the following text so they are not
// embedded on their own (a heading alone matches many questions and answers none).
function mergeShort(blocks: Block[]): Block[] {
  const out: Block[] = [];
  let carry = '';
  for (const b of blocks) {
    if (b.kind === 'text') {
      const t = carry ? carry + '\n' + b.text : b.text;
      if (t.length < 120) { carry = t; continue; }
      out.push({ kind: 'text', text: t });
      carry = '';
    } else {
      if (carry) { out.push({ kind: 'text', text: carry }); carry = ''; }
      out.push(b);
    }
  }
  if (carry) out.push({ kind: 'text', text: carry });
  return out;
}
