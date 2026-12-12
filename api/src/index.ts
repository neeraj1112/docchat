import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import multer from 'multer';
import { config } from './config.js';
import { migrate, pool } from './db.js';
import { authRouter } from './auth.js';
import { documentsRouter } from './documents.js';
import { chatRouter } from './chat.js';
import { resumePending } from './ingest/worker.js';
import { warmUpEmbeddings } from './rag/llm.js';

const app = express();
app.disable('x-powered-by');
// X-Forwarded-For is not trusted: the web proxy does not set it and a client can forge it.
// Rate limits are keyed on email / user instead of IP (see auth.ts, chat.ts).
app.set('trust proxy', false);
app.use(helmet());
app.use(express.json({ limit: '100kb' }));
app.use(cookieParser());

// The session cookie is SameSite=Lax, and every state-changing request must also carry this
// header, which a form on another site cannot add: together they stop cross-site requests.
app.use((req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.get('x-requested-with') !== 'docchat') return res.status(403).json({ error: 'Missing request header' });
  next();
});

app.get('/api/health', async (_req, res) => {
  await pool.query('SELECT 1');
  res.json({ ok: true });
});
app.use('/api/auth', authRouter);
app.use('/api/documents', documentsRouter);
app.use('/api/chat', chatRouter);
app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

// Errors are logged without request bodies: questions and document text stay out of the logs.
app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof multer.MulterError) {
    const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    const msg = err.code === 'LIMIT_FILE_SIZE' ? `Files can be at most ${config.maxUploadMb} MB.` : 'Upload failed.';
    return res.status(status).json({ error: msg });
  }
  if ((err as { type?: string }).type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' });
  console.error(`[error] ${req.method} ${req.path}:`, (err as Error).message);
  res.status(500).json({ error: 'Something went wrong' });
});

async function start() {
  for (let attempt = 1; ; attempt++) {
    try {
      await migrate();
      break;
    } catch (e) {
      const msg = (e as Error).message;
      if (attempt >= 30 || msg.includes('EMBED_DIM')) throw e;
      console.log(`[start] database not ready (${msg}), retrying...`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  // Load the local embedding model before taking traffic (no-op for API embeddings). A failure is
  // not fatal: the model is loaded again on first use.
  await warmUpEmbeddings().catch((e) => console.error('[start] embedding model not loaded yet:', (e as Error).message));
  await resumePending();
  const server = app.listen(config.port, () => console.log(`[start] API listening on :${config.port}`));
  server.on('error', (e) => {
    console.error(`[start] cannot listen on :${config.port}:`, e.message);
    process.exit(1);
  });
}

start().catch((e) => {
  console.error('[start] failed:', (e as Error).message);
  process.exit(1);
});
