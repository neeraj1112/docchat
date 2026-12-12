// Processes uploaded versions one at a time, in this process. A version is searchable only
// after all of its chunks are stored, in one transaction, so a half-indexed document never
// answers questions. Versions left "processing" by a crash are picked up again on start.
import fs from 'node:fs/promises';
import pgvector from 'pgvector/pg';
import { pool, withTx } from '../db.js';
import { config } from '../config.js';
import { extract, ExtractError, type FileKind } from './extract.js';
import { chunkPages } from './chunk.js';
import { embed } from '../rag/llm.js';
import { looksLikeInstructions } from '../rag/guard.js';

const queue: string[] = [];
let running = false;

export function enqueue(versionId: string) {
  queue.push(versionId);
  void drain();
}

export async function resumePending() {
  const r = await pool.query(`SELECT id FROM document_versions WHERE status = 'processing' ORDER BY created_at`);
  for (const row of r.rows) enqueue(row.id);
}

async function drain() {
  if (running) return;
  running = true;
  try {
    while (queue.length) {
      const id = queue.shift()!;
      try {
        await processVersion(id);
      } catch (e) {
        const msg = e instanceof ExtractError ? e.message : 'Processing failed. Try uploading the file again.';
        if (!(e instanceof ExtractError)) console.error(`[ingest] version ${id} failed:`, (e as Error).message);
        await pool.query(
          `UPDATE document_versions SET status = 'failed', error = $2, processed_at = now() WHERE id = $1 AND status = 'processing'`,
          [id, msg],
        );
      }
    }
  } finally {
    running = false;
  }
}

const KIND_BY_MIME: Record<string, FileKind> = {
  'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'text/plain': 'txt',
  'text/markdown': 'md',
};

async function processVersion(versionId: string) {
  const r = await pool.query(
    `SELECT v.id, v.user_id, v.document_id, v.mime, v.storage_path, d.title
     FROM document_versions v JOIN documents d ON d.id = v.document_id
     WHERE v.id = $1 AND v.status = 'processing'`,
    [versionId],
  );
  const v = r.rows[0];
  if (!v) return; // deleted or replaced while waiting
  const buf = await fs.readFile(v.storage_path);
  const extracted = await extract(KIND_BY_MIME[v.mime], buf, config.maxPages);
  const chunks = chunkPages(extracted.pages);
  if (!chunks.length) throw new ExtractError('No searchable text was found in this file.');

  // The title goes into the embedded text (not the stored text) so that questions naming a
  // document find its passages.
  // Report progress (at most every 2 s) so a long document shows "processing… 40%" instead of
  // looking stuck. Reading the file and extracting text count as the first 5%.
  let lastReport = 0;
  const vectors = await embed(chunks.map((c) => `Document: ${v.title}\n${c.content}`), 'document', async (done, total) => {
    if (Date.now() - lastReport < 2000 && done < total) return;
    lastReport = Date.now();
    const pct = 5 + Math.floor((done / total) * 94);
    await pool.query(`UPDATE document_versions SET progress = $2 WHERE id = $1 AND status = 'processing'`, [versionId, pct]);
  });
  const flagged = chunks.map((c) => looksLikeInstructions(c.content));
  const warnings = [...extracted.warnings];
  const nFlagged = flagged.filter(Boolean).length;
  if (nFlagged) warnings.push(`${nFlagged} passage(s) contain text that reads like instructions to an AI. Answers that use them are marked.`);

  await withTx(async (c) => {
    const still = await c.query(`SELECT 1 FROM document_versions WHERE id = $1 AND status = 'processing' FOR UPDATE`, [versionId]);
    if (!still.rowCount) return; // deleted or replaced while we were embedding
    for (let i = 0; i < chunks.length; i += 100) {
      const slice = chunks.slice(i, i + 100);
      const values: unknown[] = [];
      const rows = slice.map((ch, j) => {
        const n = values.length;
        values.push(v.user_id, v.document_id, versionId, i + j, ch.pageStart, ch.pageEnd, ch.kind, ch.content, flagged[i + j], pgvector.toSql(vectors[i + j]));
        return `($${n + 1}, $${n + 2}, $${n + 3}, $${n + 4}, $${n + 5}, $${n + 6}, $${n + 7}, $${n + 8}, $${n + 9}, $${n + 10}::vector)`;
      });
      await c.query(
        `INSERT INTO chunks (user_id, document_id, version_id, ordinal, page_start, page_end, kind, content, suspicious, embedding) VALUES ${rows.join(',')}`,
        values,
      );
    }
    await c.query(
      `UPDATE document_versions SET status = 'ready', page_count = $2, chunk_count = $3, warnings = $4, processed_at = now() WHERE id = $1`,
      [versionId, extracted.pageCount, chunks.length, warnings],
    );
  });
}
