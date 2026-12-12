import { Router, type Response } from 'express';
import multer from 'multer';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pool, withTx } from './db.js';
import { config } from './config.js';
import { requireUser, type AuthedRequest } from './auth.js';
import { detectKind } from './ingest/extract.js';
import { enqueue } from './ingest/worker.js';

const MIME = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain',
  md: 'text/markdown',
} as const;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 1 },
});

export const documentsRouter = Router();
documentsRouter.use(requireUser);

// Browsers send file names as UTF-8 but busboy reads them as latin1.
function fileName(raw: string): string {
  let name = raw;
  try {
    const decoded = Buffer.from(raw, 'latin1').toString('utf8');
    if (!decoded.includes('�')) name = decoded;
  } catch { /* keep raw */ }
  return path.basename(name).replace(/[\u0000-\u001f]/g, '').slice(0, 200) || 'document';
}

interface Incoming { name: string; kind: keyof typeof MIME; buf: Buffer; sha256: string }

function readUpload(req: AuthedRequest, res: Response): Incoming | null {
  const file = req.file;
  if (!file) { res.status(400).json({ error: 'No file received' }); return null; }
  const name = fileName(file.originalname);
  const kind = detectKind(name, file.buffer);
  if (!kind) {
    res.status(415).json({ error: 'Unsupported file. Upload a PDF, Word (.docx), text (.txt) or Markdown (.md) file.' });
    return null;
  }
  return { name, kind, buf: file.buffer, sha256: crypto.createHash('sha256').update(file.buffer).digest('hex') };
}

async function store(userId: string, buf: Buffer, kind: string): Promise<string> {
  // Files are stored under random names in a per-user folder and are never served back.
  const dir = path.resolve(config.uploadDir, userId);
  await fs.mkdir(dir, { recursive: true });
  const p = path.join(dir, `${crypto.randomUUID()}.${kind}`);
  await fs.writeFile(p, buf);
  return p;
}

const LIST_SQL = `
  SELECT d.id, d.title, d.current_version AS version, d.created_at, d.updated_at,
         v.filename, v.status, v.error, v.page_count, v.chunk_count, v.warnings, v.size_bytes, v.progress, v.created_at AS version_created_at
  FROM documents d
  JOIN document_versions v ON v.document_id = d.id AND v.version = d.current_version
  WHERE d.user_id = $1`;

documentsRouter.get('/', async (req: AuthedRequest, res) => {
  const r = await pool.query(`${LIST_SQL} ORDER BY d.updated_at DESC`, [req.userId]);
  res.json({ documents: r.rows });
});

documentsRouter.post('/', upload.single('file'), async (req: AuthedRequest, res) => {
  const inc = readUpload(req, res);
  if (!inc) return;
  const storagePath = await store(req.userId!, inc.buf, inc.kind);
  try {
    const { docId, versionId } = await withTx(async (c) => {
      const d = await c.query('INSERT INTO documents (user_id, title) VALUES ($1, $2) RETURNING id', [req.userId, inc.name]);
      const v = await c.query(
        `INSERT INTO document_versions (document_id, user_id, version, filename, mime, size_bytes, sha256, storage_path, status)
         VALUES ($1, $2, 1, $3, $4, $5, $6, $7, 'processing') RETURNING id`,
        [d.rows[0].id, req.userId, inc.name, MIME[inc.kind], inc.buf.length, inc.sha256, storagePath],
      );
      return { docId: d.rows[0].id as string, versionId: v.rows[0].id as string };
    });
    enqueue(versionId);
    const r = await pool.query(`${LIST_SQL} AND d.id = $2`, [req.userId, docId]);
    res.status(201).json({ document: r.rows[0] });
  } catch (e) {
    await fs.rm(storagePath, { force: true });
    throw e;
  }
});

// A new version replaces the old one at once: the old version's passages and file are deleted
// in the same transaction, so no answer can come from the old version, even while the new one
// is still being processed.
documentsRouter.post('/:id/versions', upload.single('file'), async (req: AuthedRequest, res) => {
  const inc = readUpload(req, res);
  if (!inc) return;
  const docId = String(req.params.id);
  if (!/^[0-9a-f-]{36}$/i.test(docId)) return res.status(404).json({ error: 'Document not found' });
  const storagePath = await store(req.userId!, inc.buf, inc.kind);
  let oldFiles: string[] = [];
  let versionId: string;
  try {
    const result = await withTx(async (c) => {
      const d = await c.query('SELECT id, current_version FROM documents WHERE id = $1 AND user_id = $2 FOR UPDATE', [docId, req.userId]);
      if (!d.rowCount) return { error: 404 as const };
      // Re-uploading the same file is refused, except to retry a version that failed to process.
      const cur = await c.query('SELECT sha256, status FROM document_versions WHERE document_id = $1 AND version = $2', [docId, d.rows[0].current_version]);
      if (cur.rows[0]?.sha256 === inc.sha256 && cur.rows[0]?.status !== 'failed') return { error: 409 as const };
      const next = d.rows[0].current_version + 1;
      const old = await c.query('SELECT storage_path FROM document_versions WHERE document_id = $1 AND storage_path IS NOT NULL', [docId]);
      await c.query('DELETE FROM chunks WHERE document_id = $1', [docId]);
      await c.query(`UPDATE document_versions SET status = 'superseded', storage_path = NULL WHERE document_id = $1`, [docId]);
      // "Closest matches" shown with earlier not-found answers quote the old version: drop them.
      await c.query(
        `UPDATE messages SET related = NULL WHERE user_id = $2 AND related @> jsonb_build_array(jsonb_build_object('document_id', $1::text))`,
        [docId, req.userId],
      );
      const v = await c.query(
        `INSERT INTO document_versions (document_id, user_id, version, filename, mime, size_bytes, sha256, storage_path, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'processing') RETURNING id`,
        [docId, req.userId, next, inc.name, MIME[inc.kind], inc.buf.length, inc.sha256, storagePath],
      );
      await c.query('UPDATE documents SET current_version = $2, updated_at = now() WHERE id = $1', [docId, next]);
      return { versionId: v.rows[0].id as string, oldFiles: old.rows.map((r) => r.storage_path as string) };
    });
    if ('error' in result) {
      await fs.rm(storagePath, { force: true });
      return result.error === 404
        ? res.status(404).json({ error: 'Document not found' })
        : res.status(409).json({ error: 'This file is identical to the current version.' });
    }
    versionId = result.versionId;
    oldFiles = result.oldFiles;
  } catch (e) {
    await fs.rm(storagePath, { force: true });
    throw e;
  }
  await Promise.all(oldFiles.map((p) => fs.rm(p, { force: true })));
  enqueue(versionId);
  const r = await pool.query(`${LIST_SQL} AND d.id = $2`, [req.userId, docId]);
  res.status(201).json({ document: r.rows[0] });
});

// Delete means gone: the file, every version, every passage, and every chat answer that quoted
// the document (answers are replaced by a note, because they contain text taken from it).
documentsRouter.delete('/:id', async (req: AuthedRequest, res) => {
  const docId = String(req.params.id);
  if (!/^[0-9a-f-]{36}$/i.test(docId)) return res.status(404).json({ error: 'Document not found' });
  const files = await withTx(async (c) => {
    const d = await c.query('SELECT title FROM documents WHERE id = $1 AND user_id = $2 FOR UPDATE', [docId, req.userId]);
    if (!d.rowCount) return null;
    const f = await c.query('SELECT storage_path FROM document_versions WHERE document_id = $1 AND storage_path IS NOT NULL', [docId]);
    const msgs = await c.query('SELECT DISTINCT message_id FROM citations WHERE document_id = $1', [docId]);
    const ids = msgs.rows.map((m) => m.message_id);
    if (ids.length) {
      await c.query('DELETE FROM citations WHERE message_id = ANY($1::uuid[])', [ids]);
      await c.query(
        `UPDATE messages SET content = 'This answer was removed because a document it was based on was deleted.', status = 'redacted',
                understood_as = NULL, related = NULL
         WHERE id = ANY($1::uuid[]) AND user_id = $2`,
        [ids, req.userId],
      );
    }
    // Not-found answers may show passages of this document as "closest matches": remove them too.
    await c.query(
      `UPDATE messages SET related = NULL WHERE user_id = $2 AND related @> jsonb_build_array(jsonb_build_object('document_id', $1::text))`,
      [docId, req.userId],
    );
    await c.query('DELETE FROM documents WHERE id = $1 AND user_id = $2', [docId, req.userId]);
    return f.rows.map((r) => r.storage_path as string);
  });
  if (!files) return res.status(404).json({ error: 'Document not found' });
  await Promise.all(files.map((p) => fs.rm(p, { force: true })));
  res.json({ ok: true });
});
