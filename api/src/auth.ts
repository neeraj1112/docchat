import { Router, type Request, type Response, type NextFunction } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { rateLimit } from 'express-rate-limit';
import fs from 'node:fs/promises';
import { pool } from './db.js';
import { config } from './config.js';

const COOKIE = 'docchat_session';
const SESSION_DAYS = 7;
const DUMMY_HASH = bcrypt.hashSync('timing-equaliser-not-a-password', 12);

export interface AuthedRequest extends Request {
  userId?: string;
}

function setSession(res: Response, userId: string) {
  const token = jwt.sign({ sub: userId }, config.jwtSecret, { expiresIn: `${SESSION_DAYS}d` });
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure,
    maxAge: SESSION_DAYS * 24 * 3600 * 1000,
    path: '/',
  });
}

export async function requireUser(req: AuthedRequest, res: Response, next: NextFunction) {
  const token = req.cookies?.[COOKIE];
  if (!token) return res.status(401).json({ error: 'Not signed in' });
  try {
    const payload = jwt.verify(token, config.jwtSecret) as { sub?: string };
    if (!payload.sub) throw new Error('bad token');
    // The account must still exist (it may have been deleted in another tab).
    const r = await pool.query('SELECT 1 FROM users WHERE id = $1', [payload.sub]);
    if (!r.rowCount) return res.status(401).json({ error: 'Not signed in' });
    req.userId = payload.sub;
    next();
  } catch {
    return res.status(401).json({ error: 'Not signed in' });
  }
}

const credentials = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(8, 'Password must be at least 8 characters').max(200),
});

// The API sits behind the web server's proxy, which does not pass on the client's IP, and a
// client-sent X-Forwarded-For cannot be trusted. So limits are not keyed on IP:
// - sign-in: per email address (stops password guessing on one account without locking out others);
// - sign-up: one ceiling for the whole app (stops mass account creation).
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `login:${String(req.body?.email ?? '').trim().toLowerCase()}`,
  message: { error: 'Too many sign-in attempts for this email. Try again in 15 minutes.' },
});
const signupLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 200,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: () => 'signup',
  message: { error: 'Too many new accounts right now. Try again later.' },
});

export const authRouter = Router();

authRouter.post('/signup', signupLimiter, async (req, res) => {
  const parsed = credentials.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' });
  const { email, password } = parsed.data;
  const hash = await bcrypt.hash(password, 12);
  try {
    const r = await pool.query('INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id', [email, hash]);
    setSession(res, r.rows[0].id);
    res.status(201).json({ email });
  } catch (e: unknown) {
    if ((e as { code?: string }).code === '23505') return res.status(409).json({ error: 'An account with this email already exists' });
    throw e;
  }
});

authRouter.post('/login', loginLimiter, async (req, res) => {
  const parsed = credentials.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Wrong email or password' });
  const { email, password } = parsed.data;
  const r = await pool.query('SELECT id, password_hash FROM users WHERE email = $1', [email]);
  const row = r.rows[0];
  // Compare against a dummy hash when the user does not exist, so timing does not reveal accounts.
  const ok = await bcrypt.compare(password, row?.password_hash ?? DUMMY_HASH);
  if (!row || !ok) return res.status(401).json({ error: 'Wrong email or password' });
  setSession(res, row.id);
  res.json({ email });
});

authRouter.post('/logout', (_req, res) => {
  res.clearCookie(COOKIE, { path: '/' });
  res.json({ ok: true });
});

authRouter.get('/me', requireUser, async (req: AuthedRequest, res) => {
  const r = await pool.query('SELECT email FROM users WHERE id = $1', [req.userId]);
  res.json({ email: r.rows[0].email });
});

// Deleting the account removes every document, file, chunk, message and citation.
authRouter.delete('/account', requireUser, async (req: AuthedRequest, res) => {
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const r = await pool.query('SELECT password_hash FROM users WHERE id = $1', [req.userId]);
  if (!(await bcrypt.compare(password, r.rows[0].password_hash))) {
    return res.status(401).json({ error: 'Wrong password' });
  }
  const files = await pool.query('SELECT storage_path FROM document_versions WHERE user_id = $1 AND storage_path IS NOT NULL', [req.userId]);
  await pool.query('DELETE FROM users WHERE id = $1', [req.userId]);
  await Promise.all(files.rows.map((f) => fs.rm(f.storage_path, { force: true })));
  res.clearCookie(COOKIE, { path: '/' });
  res.json({ ok: true });
});
