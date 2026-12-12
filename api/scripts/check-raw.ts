// Applies the current finalise() to saved raw model answers, to see what the citation and number
// checks would keep, without calling a model. Usage: npx tsx scripts/check-raw.ts <file.json>
// The file holds [{ q, raw, passages }] as collected from a running API.
import fs from 'node:fs';
import { finalise, numbersIn } from '../src/rag/answer.js';
import type { Passage } from '../src/rag/retrieve.js';

const cases = JSON.parse(fs.readFileSync(process.argv[2], 'utf8').replace(/^﻿/, '')) as { q: string; raw: string; passages: Passage[] }[];
for (const c of cases) {
  const f = finalise(c.raw, c.passages);
  const removed = f.text.includes('(Part of the answer was left out');
  console.log(`\nQ: ${c.q}\n  ${f.status}${removed ? ' [part removed]' : ''}: ${f.text.replace(/\s+/g, ' ').slice(0, 200)}`);
  if (removed || f.status !== 'answered') {
    const missing = numbersIn(c.raw).filter((n) => !c.passages.some((p) => numbersIn(`${p.title} ${p.content}`).includes(n)));
    console.log(`  raw: ${c.raw.replace(/\s+/g, ' ').slice(0, 260)}\n  numbers in raw not in any passage: ${missing.join(', ') || '(none)'}`);
  }
}
