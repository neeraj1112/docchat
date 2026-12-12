import { Router } from 'express';
import { z } from 'zod';
import { rateLimit } from 'express-rate-limit';
import { pool, withTx } from './db.js';
import { config } from './config.js';
import { requireUser, type AuthedRequest } from './auth.js';
import { isOverviewQuestion, openingPassages, retrieveWithNearby, type Passage } from './rag/retrieve.js';
import { answer } from './rag/answer.js';
import { understand, worthShowing, type Turn } from './rag/understand.js';

export const chatRouter = Router();
chatRouter.use(requireUser);

// Chunks are at most ~2,200 characters, so the whole passage is kept: a cut could hide the very
// table row the answer came from.
const EXCERPT_MAX = 4000;
const RELATED_SNIPPET = 280;
const HISTORY_TURNS = 4;

const MESSAGE_COLUMNS = 'id, role, content, status, flagged, understood_as, related, overview, created_at';

chatRouter.get('/messages', async (req: AuthedRequest, res) => {
  const m = await pool.query(
    `SELECT ${MESSAGE_COLUMNS} FROM (
       SELECT * FROM messages WHERE user_id = $1 ORDER BY created_at DESC LIMIT 200
     ) t ORDER BY created_at ASC`,
    [req.userId],
  );
  const ids = m.rows.map((r) => r.id);
  const c = ids.length
    ? await pool.query(
        `SELECT ci.message_id, ci.label, ci.document_id, ci.doc_title, ci.version, ci.page_start, ci.page_end, ci.excerpt, ci.suspicious,
                (d.current_version <> ci.version) AS outdated
         FROM citations ci JOIN documents d ON d.id = ci.document_id
         WHERE ci.message_id = ANY($1::uuid[]) AND d.user_id = $2 ORDER BY ci.label`,
        [ids, req.userId],
      )
    : { rows: [] as Record<string, unknown>[] };
  const byMsg = new Map<string, unknown[]>();
  for (const row of c.rows) {
    const list = byMsg.get(row.message_id as string) ?? [];
    list.push(row);
    byMsg.set(row.message_id as string, list);
  }
  res.json({ messages: m.rows.map((r) => ({ ...r, citations: byMsg.get(r.id) ?? [] })) });
});

chatRouter.delete('/messages', async (req: AuthedRequest, res) => {
  await pool.query('DELETE FROM messages WHERE user_id = $1', [req.userId]);
  res.json({ ok: true });
});

const askLimiter = rateLimit({
  windowMs: 60_000,
  limit: 20,
  keyGenerator: (req) => (req as AuthedRequest).userId ?? 'anon',
  standardHeaders: true,
  legacyHeaders: false,
});

const askBody = z.object({
  question: z.string().trim().min(1, 'Ask a question').max(2000, 'Keep the question under 2,000 characters'),
  documentIds: z.array(z.string().uuid()).max(100).optional(),
});

// The last few turns of this user's chat, oldest first, used only to understand follow-ups.
async function recentTurns(userId: string): Promise<Turn[]> {
  const r = await pool.query(
    `SELECT role, content FROM messages
     WHERE user_id = $1 AND created_at > now() - interval '2 hours' AND status IN ('answered', 'not_found')
     ORDER BY created_at DESC LIMIT $2`,
    [userId, HISTORY_TURNS],
  );
  return r.rows.reverse().map((row) => ({ role: row.role, content: row.content }));
}

function relatedFrom(nearby: Passage[]) {
  // Only reasonably close passages are offered as "closest matches"; they are never presented as answers.
  const floor = config.retrieval.minSimilarity - (config.embed.provider === 'local' ? 0.06 : 0.12);
  const list = nearby
    .filter((p) => p.similarity >= floor)
    .map((p) => ({
      document_id: p.documentId,
      doc_title: p.title,
      version: p.version,
      page_start: p.pageStart,
      page_end: p.pageEnd,
      snippet: p.content.replace(/\s+/g, ' ').slice(0, RELATED_SNIPPET) + (p.content.length > RELATED_SNIPPET ? '…' : ''),
    }));
  return list.length ? list : null;
}

chatRouter.post('/ask', askLimiter, async (req: AuthedRequest, res) => {
  const parsed = askBody.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' });
  const { question, documentIds } = parsed.data;
  const userId = req.userId!;

  const history = await recentTurns(userId);
  const q = await pool.query(`INSERT INTO messages (user_id, role, content) VALUES ($1, 'user', $2) RETURNING ${MESSAGE_COLUMNS}`, [userId, question]);

  let result;
  let understoodAs: string | null = null;
  let related: ReturnType<typeof relatedFrom> = null;
  let isOverview = false;
  try {
    const titles = await pool.query(`SELECT title FROM documents WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 10`, [userId]);
    const u = await understand(question, history, titles.rows.map((r) => r.title as string));
    if (u.kind === 'chitchat') {
      // A fixed reply, not model text: nothing here may look like a claim about the documents.
      const docs = await pool.query(`SELECT 1 FROM documents WHERE user_id = $1 LIMIT 1`, [userId]);
      const reply = docs.rowCount
        ? 'Hi! I answer questions using only the documents you uploaded, and I show the source for every answer. Ask me about anything in them, or try "Summarize this document".'
        : 'Hi! Upload a document on the left, then ask me anything about it. I answer only from your documents and show where each answer comes from.';
      const a = await pool.query(
        `INSERT INTO messages (user_id, role, content, status) VALUES ($1, 'assistant', $2, 'info') RETURNING ${MESSAGE_COLUMNS}`,
        [userId, reply],
      );
      return res.json({ question: q.rows[0], answer: { ...a.rows[0], citations: [] } });
    }
    if (worthShowing(question, u.query)) understoodAs = u.query;

    const scope = documentIds ?? null;
    const overview = u.kind === 'overview' || isOverviewQuestion(question) || isOverviewQuestion(u.query);
    isOverview = overview;
    const found = await retrieveWithNearby(userId, u.query, scope);
    let passages = found.passages;
    if (overview) {
      // Opening passages first, then the best search hits, without duplicates.
      const opening = await openingPassages(userId, scope);
      const seen = new Set(opening.map((p) => p.id));
      // Six passages keep the prompt within free-tier token budgets (opening pages are long).
      passages = [...opening, ...passages.filter((p) => !seen.has(p.id))].slice(0, 6);
    }
    result = await answer(u.query, passages, { overview });
    if (result.status === 'not_found') related = relatedFrom(found.nearby);
  } catch (e) {
    console.error('[ask] failed:', (e as Error).message);
    // Free model tiers (e.g. Groq) answer 429 when their per-minute limit is used up.
    const limited = (e as { status?: number }).status === 429;
    const err = await pool.query(
      `INSERT INTO messages (user_id, role, content, status) VALUES ($1, 'assistant', $2, 'error') RETURNING ${MESSAGE_COLUMNS}`,
      [
        userId,
        limited
          ? 'The AI service is busy right now (its usage limit per minute was reached). Please wait a minute and ask again.'
          : 'Something went wrong while answering. Please try again.',
      ],
    );
    return res.status(502).json({ question: q.rows[0], answer: { ...err.rows[0], citations: [] } });
  }

  const saved = await withTx(async (c) => {
    const a = await c.query(
      `INSERT INTO messages (user_id, role, content, status, flagged, understood_as, related, overview)
       VALUES ($1, 'assistant', $2, $3, $4, $5, $6, $7)
       RETURNING ${MESSAGE_COLUMNS}`,
      [userId, result.text, result.status, result.flagged, understoodAs, related ? JSON.stringify(related) : null,
        isOverview && result.status === 'answered'],
    );
    const citations = [];
    for (const ct of result.citations) {
      const p = ct.passage;
      // The document may have been deleted or replaced while the model was writing. Then the
      // answer is not stored with its sources and is reported as not found instead.
      const ok = await c.query(
        `SELECT 1 FROM documents WHERE id = $1 AND user_id = $2 AND current_version = $3 FOR SHARE`,
        [p.documentId, userId, p.version],
      );
      if (!ok.rowCount) throw new Error('source changed');
      const excerpt = p.content.length > EXCERPT_MAX ? p.content.slice(0, EXCERPT_MAX) + '…' : p.content;
      await c.query(
        `INSERT INTO citations (message_id, document_id, version, label, doc_title, page_start, page_end, excerpt, suspicious)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [a.rows[0].id, p.documentId, p.version, ct.label, p.title, p.pageStart, p.pageEnd, excerpt, p.suspicious],
      );
      citations.push({
        label: ct.label, document_id: p.documentId, doc_title: p.title, version: p.version,
        page_start: p.pageStart, page_end: p.pageEnd, excerpt, suspicious: p.suspicious, outdated: false,
      });
    }
    return { ...a.rows[0], citations };
  }).catch(async (e) => {
    if ((e as Error).message !== 'source changed') throw e;
    const a = await pool.query(
      `INSERT INTO messages (user_id, role, content, status) VALUES ($1, 'assistant', $2, 'not_found') RETURNING ${MESSAGE_COLUMNS}`,
      [userId, 'A document changed while this answer was being written. Please ask again.'],
    );
    return { ...a.rows[0], citations: [] };
  });

  res.json({ question: q.rows[0], answer: saved });
});
