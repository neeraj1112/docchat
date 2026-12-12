import { describe, expect, it } from 'vitest';
import { chunkPages } from './chunk.js';
import { detectKind, extract } from './extract.js';

describe('chunkPages', () => {
  it('repeats the table header in every table chunk', () => {
    const rows = ['City | Hotel cap | Meals', ...Array.from({ length: 200 }, (_, i) => `City${i} | ${4000 + i} | ${1200 + i}`)];
    const chunks = chunkPages([{ page: 4, blocks: [{ kind: 'text', text: 'The table lists city limits.' }, { kind: 'table', rows }] }]);
    const tables = chunks.filter((c) => c.kind === 'table');
    expect(tables.length).toBeGreaterThan(1);
    for (const t of tables) {
      expect(t.content).toContain('City | Hotel cap | Meals');
      expect(t.pageStart).toBe(4);
    }
    // every row lands in some chunk
    for (let i = 0; i < 200; i++) expect(tables.some((t) => t.content.includes(`City${i} |`))).toBe(true);
  });

  it('keeps page ranges for text that crosses pages', () => {
    const long = 'This is a sentence about the policy. '.repeat(30);
    const chunks = chunkPages([
      { page: 1, blocks: [{ kind: 'text', text: long }] },
      { page: 2, blocks: [{ kind: 'text', text: long }] },
    ]);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks[0].pageStart).toBe(1);
    expect(chunks[chunks.length - 1].pageEnd).toBe(2);
  });
});

describe('extract', () => {
  it('detects file types by content, not only by extension', () => {
    expect(detectKind('a.pdf', Buffer.from('%PDF-1.7 ...'))).toBe('pdf');
    expect(detectKind('a.pdf', Buffer.from('MZ not a pdf'))).toBeNull();
    expect(detectKind('a.txt', Buffer.from([0x68, 0x00, 0x69]))).toBeNull();
    expect(detectKind('a.exe', Buffer.from('hello'))).toBeNull();
  });

  it('reads markdown tables as tables', async () => {
    const md = '# Prices\n\nOur prices are listed below for each plan offered to customers.\n\n| Plan | Price |\n|---|---|\n| Basic | 10 |\n| Pro | 20 |\n';
    const { pages } = await extract('md', Buffer.from(md), 100);
    const table = pages[0].blocks.find((b) => b.kind === 'table');
    expect(table && table.kind === 'table' && table.rows).toEqual(['Plan | Price', 'Basic | 10', 'Pro | 20']);
  });
});
