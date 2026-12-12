// Hybrid search over the asking user's own, current document versions only.
// Vector search finds passages that mean the same thing; keyword search finds exact terms,
// codes and numbers that embeddings blur (clause numbers, product codes, figures in tables).
// The two rankings are merged with reciprocal rank fusion. The search is exact (no ANN index):
// one user's corpus is small enough, and an approximate index can silently drop the one
// passage that holds the answer.
import pgvector from 'pgvector/pg';
import { pool } from '../db.js';
import { config } from '../config.js';
import { embed } from './llm.js';

export interface Passage {
  id: string;
  documentId: string;
  title: string;
  version: number;
  content: string;
  pageStart: number | null;
  pageEnd: number | null;
  kind: 'text' | 'table';
  suspicious: boolean;
  similarity: number;
  keywordRank: number | null;
}

const STOP = new Set(
  'a an and are as at be by can do does for from has have how i in is it its me my of on or our that the their them there these this to was we what when where which who why will with you your about into than then they not no yes any all should would could'.split(' '),
);

// Builds an OR query for to_tsquery from the question. Only letters, digits and the dots /
// commas inside numbers survive ("4.2", "4,80,000"), so the result is always valid tsquery
// syntax. Numbers are kept even when short: clause and row numbers are what people ask about.
// \p{M} keeps combining marks (Hindi and other Indic vowel signs) inside their words.
export function keywordQuery(question: string): string {
  const terms = (question.toLowerCase().match(/[\p{L}\p{M}\p{N}]+(?:[.,]\p{N}+)*/gu) ?? []).filter(
    (t) => (t.length > 1 || /\p{N}/u.test(t)) && !STOP.has(t),
  );
  return [...new Set(terms)].slice(0, 24).join(' | ');
}

// Questions about a whole document ("what is in this file?", "summarise it") match no single
// passage, so search alone returns scattered pieces and the model rightly says it cannot tell.
// For these, the opening passages (title, contents, introduction) are added.
const OVERVIEW = [
  /\b(summar(y|ise|ize|ies|ising|izing)|overview|outline|gist|tl;?dr|table of contents)\b/i,
  /\bwhat('?s| is| are)?\b.{0,25}\b(in|inside|about|covered)\b.{0,15}\b(this|the|that|my|these|uploaded)\b.{0,12}\b(files?|documents?|docs?|pdfs?)\b/i,
  /\b(check|read|open|show|display|go through|explain|describe|review|tell me about)\b.{0,15}\b(this|the|that|my|these)\b.{0,12}\b(files?|documents?|docs?|pdfs?)\b/i,
  /\bwhat (is|are) (this|these|it|they) (all )?about\b/i,
  /\bwhat('?s| is| are)\s+(this|these|the|that|my)\s+(files?|documents?|docs?|pdfs?)\s+(all\s+)?about\b/i,
  /\b(files?|documents?|docs?|pdfs?)\b.{0,25}\b(kya (hai|likha|diya)|ke baare)/i,
];

// A request made only of words like these ("please check", "explain it", "ye file dekho") names no
// topic, so the only sensible reading is "tell me what is in my document".
const FILLER = new Set(
  ('please pls plz kindly check see look read open display review tell show explain describe summarise summarize give me us it its this that ' +
    'these those the a an my our file files document documents doc docs pdf pdfs now again ok okay hi hello hey help can could ' +
    'you what whats is are in about here there just quickly karo kar do dekho batao bhai ye yeh isme kya hai ' +
    'ki ka ke bhi me mein isko iski iske isse dekh kro krdo kardo zara jara sab poora pura')
    .split(' '),
);

export function isOverviewQuestion(question: string): boolean {
  if (OVERVIEW.some((re) => re.test(question))) return true;
  const words = question.toLowerCase().match(/[\p{L}\p{M}\p{N}']+/gu) ?? [];
  return words.length > 0 && words.length <= 8 && words.every((w) => FILLER.has(w.replace(/'/g, '')));
}

// Opening passages of the selected documents, or of the most recently updated ones (at most 3).
export async function openingPassages(userId: string, documentIds: string[] | null): Promise<Passage[]> {
  const docs = await pool.query(
    `SELECT d.id FROM documents d JOIN document_versions v ON v.document_id = d.id AND v.version = d.current_version
     WHERE d.user_id = $1 AND v.status = 'ready' AND ($2::uuid[] IS NULL OR d.id = ANY($2::uuid[]))
     ORDER BY d.updated_at DESC LIMIT 3`,
    [userId, documentIds && documentIds.length ? documentIds : null],
  );
  if (!docs.rowCount) return [];
  const perDoc = docs.rowCount === 1 ? 4 : 2;
  const r = await pool.query(
    `SELECT c.id, c.document_id, c.content, c.page_start, c.page_end, c.kind, c.suspicious, d.title, v.version
     FROM chunks c JOIN documents d ON d.id = c.document_id JOIN document_versions v ON v.id = c.version_id
     WHERE c.user_id = $1 AND d.user_id = $1 AND c.document_id = ANY($2::uuid[]) AND v.version = d.current_version
       AND c.ordinal < $3
     ORDER BY d.updated_at DESC, c.ordinal`,
    [userId, docs.rows.map((d) => d.id), perDoc],
  );
  return r.rows.map((row) => ({
    id: row.id,
    documentId: row.document_id,
    title: row.title,
    version: row.version,
    content: row.content,
    pageStart: row.page_start,
    pageEnd: row.page_end,
    kind: row.kind,
    suspicious: row.suspicious,
    similarity: 0,
    keywordRank: null,
  }));
}

export async function retrieve(userId: string, question: string, documentIds: string[] | null): Promise<Passage[]> {
  return (await retrieveWithNearby(userId, question, documentIds)).passages;
}

// passages: what the model may use. nearby: the best candidates regardless of the threshold, shown
// to the user as "closest matches" when there is no answer (never given to the model as sources).
export async function retrieveWithNearby(
  userId: string,
  question: string,
  documentIds: string[] | null,
): Promise<{ passages: Passage[]; nearby: Passage[] }> {
  const [qvec] = await embed([question], 'query');
  const kw = keywordQuery(question);
  const r = await pool.query(
    `WITH active AS (
       SELECT c.id, c.document_id, c.content, c.page_start, c.page_end, c.kind, c.suspicious, c.embedding, c.tsv,
              d.title, v.version
       FROM chunks c
       JOIN documents d ON d.id = c.document_id
       JOIN document_versions v ON v.id = c.version_id
       WHERE c.user_id = $1 AND d.user_id = $1
         AND v.status = 'ready' AND v.version = d.current_version
         AND ($4::uuid[] IS NULL OR c.document_id = ANY($4::uuid[]))
     ),
     vec AS (
       SELECT id, row_number() OVER (ORDER BY embedding <=> $2::vector) AS rnk
       FROM active ORDER BY embedding <=> $2::vector LIMIT 40
     ),
     kw AS (
       SELECT a.id, row_number() OVER (ORDER BY ts_rank_cd(a.tsv, q) DESC) AS rnk
       FROM active a, to_tsquery('english', $3) q
       WHERE $3 <> '' AND a.tsv @@ q
       ORDER BY ts_rank_cd(a.tsv, q) DESC LIMIT 40
     )
     SELECT a.id, a.document_id, a.title, a.version, a.content, a.page_start, a.page_end, a.kind, a.suspicious,
            1 - (a.embedding <=> $2::vector) AS similarity, kw.rnk AS keyword_rank,
            COALESCE(1.0 / (60 + vec.rnk), 0) + COALESCE(1.0 / (60 + kw.rnk), 0) AS score
     FROM active a
     LEFT JOIN vec ON vec.id = a.id
     LEFT JOIN kw ON kw.id = a.id
     WHERE vec.id IS NOT NULL OR kw.id IS NOT NULL
     ORDER BY score DESC
     LIMIT $5`,
    [userId, pgvector.toSql(qvec), kw, documentIds && documentIds.length ? documentIds : null, config.retrieval.topK * 2],
  );
  const min = config.retrieval.minSimilarity;
  const all: Passage[] = r.rows.map((row) => ({
      id: row.id,
      documentId: row.document_id,
      title: row.title,
      version: row.version,
      content: row.content,
      pageStart: row.page_start,
      pageEnd: row.page_end,
      kind: row.kind,
      suspicious: row.suspicious,
      similarity: Number(row.similarity),
      keywordRank: row.keyword_rank === null ? null : Number(row.keyword_rank),
    }));
  // Weak passages are dropped before the model sees them: a near-miss passage is how a model
  // ends up answering a question the documents do not answer.
  const passages = all
    .filter((p) => p.similarity >= min || (p.keywordRank !== null && p.keywordRank <= 5 && p.similarity >= min - config.retrieval.keywordMargin))
    .slice(0, config.retrieval.topK);
  const nearby = [...all].sort((a, b) => b.similarity - a.similarity).slice(0, 3);
  return { passages, nearby };
}
