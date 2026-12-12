// Prints, for questions that the sample documents do and do not answer, the best cosine similarity
// among all chunks. Used to choose MIN_SIMILARITY for an embedding model.
// Usage (from api/): EMBED_PROVIDER=local DATABASE_URL=x JWT_SECRET=x npx tsx scripts/calibrate.ts ../samples
import fs from 'node:fs';
import path from 'node:path';
import { detectKind, extract } from '../src/ingest/extract.js';
import { chunkPages } from '../src/ingest/chunk.js';
import { embed } from '../src/rag/llm.js';

const dir = process.argv[2] ?? '../samples';
const chunks: { doc: string; text: string }[] = [];
for (const f of fs.readdirSync(dir)) {
  const buf = fs.readFileSync(path.join(dir, f));
  const kind = detectKind(f, buf);
  if (!kind) continue;
  const { pages } = await extract(kind, buf, 1000);
  for (const c of chunkPages(pages)) chunks.push({ doc: f, text: `Document: ${f}\n${c.content}` });
}
const vecs = await embed(chunks.map((c) => c.text), 'document');

const answerable = [
  'How many days before travel must flights be booked?',
  'What is the hotel cap per night in Bengaluru?',
  'What is the meal allowance per day in Guwahati?',
  'Who approves exceptions to the travel policy?',
  'What is the monthly fee in the BlueRiver contract?',
  'How much notice is needed to stop the contract from renewing?',
  'What is the liability cap of the vendor?',
  'How much is reimbursed per kilometre for a personal vehicle?',
];
const unanswerable = [
  'What is the parental leave policy?',
  'What is the capital of France?',
  'How do I reset my laptop password?',
  'What is the salary of the CEO?',
  'Is there a dress code in the office?',
  'What is the refund policy for cancelled orders?',
];
const dot = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i], 0);
async function best(q: string) {
  const [v] = await embed([q], 'query');
  let top = { s: -1, doc: '' };
  for (let i = 0; i < vecs.length; i++) {
    const s = dot(v, vecs[i]);
    if (s > top.s) top = { s, doc: chunks[i].doc };
  }
  return top;
}
console.log(`${chunks.length} chunks from ${dir}`);
const a: number[] = [];
const u: number[] = [];
for (const q of answerable) { const t = await best(q); a.push(t.s); console.log(`ANSWERABLE   ${t.s.toFixed(3)}  ${q}  (${t.doc})`); }
for (const q of unanswerable) { const t = await best(q); u.push(t.s); console.log(`UNANSWERABLE ${t.s.toFixed(3)}  ${q}  (${t.doc})`); }
console.log(`answerable min ${Math.min(...a).toFixed(3)} | unanswerable max ${Math.max(...u).toFixed(3)}`);
