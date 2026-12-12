// Splits extracted pages into chunks for search. Text chunks are ~1,400 characters with a short
// overlap. Tables are split by rows and every table chunk repeats the header row, so a row that
// lands in the third chunk of a long table still says what its columns mean.
import type { Page } from './extract.js';

export interface Chunk {
  content: string;
  kind: 'text' | 'table';
  pageStart: number | null;
  pageEnd: number | null;
}

const TARGET = 1400;
const MAX = 2000;
const OVERLAP = 250;

interface Unit { text: string; page: number | null }

export function chunkPages(pages: Page[]): Chunk[] {
  const chunks: Chunk[] = [];
  let buf: Unit[] = [];
  let bufLen = 0;
  let lastText = '';

  const emitText = (keepOverlap: boolean) => {
    if (!buf.length) return;
    const content = buf.map((u) => u.text).join(' ').trim();
    if (content) chunks.push({ content, kind: 'text', ...range(buf) });
    if (keepOverlap) {
      // Carry the last sentences into the next chunk so an answer that spans the cut is not lost.
      const keep: Unit[] = [];
      let n = 0;
      for (let i = buf.length - 1; i >= 0 && n + buf[i].text.length <= OVERLAP; i--) {
        keep.unshift(buf[i]);
        n += buf[i].text.length + 1;
      }
      buf = keep;
      bufLen = n;
    } else {
      buf = [];
      bufLen = 0;
    }
  };

  for (const p of pages) {
    for (const b of p.blocks) {
      if (b.kind === 'text') {
        for (const s of splitSentences(b.text)) {
          if (bufLen + s.length > TARGET && bufLen > 0) emitText(true);
          buf.push({ text: s, page: p.page });
          bufLen += s.length + 1;
        }
        lastText = b.text;
      } else {
        emitText(false);
        const caption = lastText.split('\n').pop()?.slice(-160) ?? '';
        chunks.push(...chunkTable(b.rows, p.page, caption));
      }
    }
  }
  emitText(false);
  return chunks.filter((c) => c.content.replace(/[\s|]/g, '').length >= 20);
}

function range(units: Unit[]) {
  const pages = units.map((u) => u.page).filter((p): p is number => p !== null);
  return { pageStart: pages.length ? Math.min(...pages) : null, pageEnd: pages.length ? Math.max(...pages) : null };
}

function splitSentences(text: string): string[] {
  const parts = text.replace(/\s+/g, ' ').trim().split(/(?<=[.!?;:])\s+(?=[A-Z0-9("'])/);
  const out: string[] = [];
  for (const p of parts) {
    if (p.length <= MAX) { if (p) out.push(p); continue; }
    // A "sentence" longer than a chunk (lists without punctuation): cut on word boundaries.
    let rest = p;
    while (rest.length > TARGET) {
      const cut = rest.lastIndexOf(' ', TARGET);
      const at = cut > TARGET / 2 ? cut : TARGET;
      out.push(rest.slice(0, at));
      rest = rest.slice(at).trim();
    }
    if (rest) out.push(rest);
  }
  return out;
}

function chunkTable(rows: string[], page: number | null, caption: string): Chunk[] {
  const header = rows[0];
  const where = page !== null ? ` (page ${page})` : '';
  const intro = `Table${where}${caption ? ` after: "${caption}"` : ''}\n`;
  const out: Chunk[] = [];
  let cur: string[] = [header];
  let len = intro.length + header.length;
  for (const row of rows.slice(1)) {
    if (len + row.length > MAX && cur.length > 1) {
      out.push({ content: intro + cur.join('\n'), kind: 'table', pageStart: page, pageEnd: page });
      cur = [header];
      len = intro.length + header.length;
    }
    cur.push(row.length > MAX ? row.slice(0, MAX) : row);
    len += row.length + 1;
  }
  out.push({ content: intro + cur.join('\n'), kind: 'table', pageStart: page, pageEnd: page });
  return out;
}
