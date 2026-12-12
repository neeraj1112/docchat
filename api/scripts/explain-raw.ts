// For one saved case: shows each sentence, the passage it cites, and any number missing from it.
// Usage: npx tsx scripts/explain-raw.ts <file.json> <question substring>
import fs from 'node:fs';
import { numbersIn } from '../src/rag/answer.js';
import type { Passage } from '../src/rag/retrieve.js';

const cases = JSON.parse(fs.readFileSync(process.argv[2], 'utf8').replace(/^﻿/, '')) as { q: string; raw: string; passages: Passage[] }[];
const c = cases.find((x) => x.q.includes(process.argv[3]))!;
console.log('passages:', c.passages.map((p, i) => `[${i + 1}] p${p.pageStart}`).join(' '));
const text = c.raw.replace(/【\s*(\d{1,2})(?:†[^】]*)?\s*】/g, ' [$1]');
for (const s of text.split(/(?<=[.!?])\s+(?=\S)/)) {
  const cites = [...s.matchAll(/\[(\d{1,2})\]/g)].map((m) => Number(m[1]));
  const nums = numbersIn(s);
  const inCited = (n: string) => cites.some((k) => numbersIn(`${c.passages[k - 1].title} ${c.passages[k - 1].content}`).includes(n));
  const inAny = (n: string) => c.passages.findIndex((p) => numbersIn(`${p.title} ${p.content}`).includes(n)) + 1;
  console.log(`- ${s.slice(0, 90)}\n    cites ${cites.join(',') || '-'} | numbers ${nums.map((n) => `${n}${cites.length ? (inCited(n) ? '✓' : `✗(in [${inAny(n)}])`) : ''}`).join(' ')}`);
}
