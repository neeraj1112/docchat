import pg from 'pg';
import { config } from './config.js';

// Vectors are sent as text with an explicit ::vector cast and never read back, so no custom
// type parser is needed.
export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 10 });

export async function withTx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

// Vectors from different embedding models (or different input lengths) are not comparable. The
// setting the stored vectors were made with is remembered; when it changes, every current document
// is queued to be indexed again on start (its passages are removed first, so a document never
// answers from a mix of old and new vectors). Chat history keeps its quoted sources.
async function reindexIfEmbeddingChanged(client: pg.PoolClient) {
  const signature = `${config.embed.provider}:${config.embed.model}:${config.embed.maxChars}:${config.embed.docPrefix}`;
  await client.query(`CREATE TABLE IF NOT EXISTS app_meta (key text PRIMARY KEY, value text NOT NULL)`);
  const r = await client.query(`SELECT value FROM app_meta WHERE key = 'embedding'`);
  const stored: string | undefined = r.rows[0]?.value;
  if (stored === signature) return;
  // No record but passages exist: they were made with an unknown setting, so they are redone too.
  const hasChunks = stored === undefined && (await client.query('SELECT 1 FROM chunks LIMIT 1')).rowCount;
  if (stored !== undefined || hasChunks) {
    await client.query('BEGIN');
    try {
      const v = await client.query(
        `UPDATE document_versions SET status = 'processing', progress = 0, error = NULL
         WHERE status = 'ready' AND storage_path IS NOT NULL RETURNING id`,
      );
      await client.query(`DELETE FROM chunks WHERE version_id = ANY($1::uuid[])`, [v.rows.map((x) => x.id)]);
      await client.query(
        `INSERT INTO app_meta (key, value) VALUES ('embedding', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
        [signature],
      );
      await client.query('COMMIT');
      console.log(`[start] embedding setting changed (${stored ?? 'unknown'} -> ${signature}): re-indexing ${v.rowCount} document(s)`);
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    }
  } else {
    await client.query(`INSERT INTO app_meta (key, value) VALUES ('embedding', $1)`, [signature]);
  }
}

// Schema is created on start. The embedding size is part of the schema, so changing the
// embedding model to one with another size needs a fresh database (see README).
export async function migrate(): Promise<void> {
  const dim = Math.trunc(config.embed.dim);
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock(424242)');
    await client.query(`
      CREATE EXTENSION IF NOT EXISTS vector;
      CREATE EXTENSION IF NOT EXISTS pgcrypto;

      CREATE TABLE IF NOT EXISTS users (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        email text NOT NULL UNIQUE,
        password_hash text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS documents (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title text NOT NULL,
        current_version int NOT NULL DEFAULT 1,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS documents_user_idx ON documents(user_id);

      CREATE TABLE IF NOT EXISTS document_versions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        version int NOT NULL,
        filename text NOT NULL,
        mime text NOT NULL,
        size_bytes int NOT NULL,
        sha256 text NOT NULL,
        storage_path text,
        status text NOT NULL CHECK (status IN ('processing','ready','failed','superseded')),
        error text,
        page_count int,
        chunk_count int,
        warnings text[] NOT NULL DEFAULT '{}',
        created_at timestamptz NOT NULL DEFAULT now(),
        processed_at timestamptz,
        UNIQUE (document_id, version)
      );

      CREATE TABLE IF NOT EXISTS chunks (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        version_id uuid NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
        ordinal int NOT NULL,
        page_start int,
        page_end int,
        kind text NOT NULL CHECK (kind IN ('text','table')),
        content text NOT NULL,
        suspicious boolean NOT NULL DEFAULT false,
        embedding vector(${dim}) NOT NULL,
        tsv tsvector GENERATED ALWAYS AS (to_tsvector('english', content)) STORED
      );
      CREATE INDEX IF NOT EXISTS chunks_user_idx ON chunks(user_id);
      CREATE INDEX IF NOT EXISTS chunks_version_idx ON chunks(version_id);
      CREATE INDEX IF NOT EXISTS chunks_tsv_idx ON chunks USING gin(tsv);

      CREATE TABLE IF NOT EXISTS messages (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role text NOT NULL CHECK (role IN ('user','assistant')),
        content text NOT NULL,
        status text NOT NULL DEFAULT 'answered' CHECK (status IN ('answered','not_found','redacted','error')),
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS messages_user_idx ON messages(user_id, created_at);
      -- true when any passage given to the model for this answer looked like instructions to an AI
      ALTER TABLE messages ADD COLUMN IF NOT EXISTS flagged boolean NOT NULL DEFAULT false;
      -- 0-100 while a version is being processed (embedding is the slow part)
      ALTER TABLE document_versions ADD COLUMN IF NOT EXISTS progress int NOT NULL DEFAULT 0;
      -- the question as the app understood it (follow-ups, Hinglish, typos), shown to the user
      ALTER TABLE messages ADD COLUMN IF NOT EXISTS understood_as text;
      -- for "not found" answers: the closest passages, offered for the user to read (contains text
      -- taken from documents, so it is cleared when a document is deleted or replaced)
      ALTER TABLE messages ADD COLUMN IF NOT EXISTS related jsonb;
      -- true when the answer is an overview built from a document's opening pages (labelled in the UI)
      ALTER TABLE messages ADD COLUMN IF NOT EXISTS overview boolean NOT NULL DEFAULT false;
      -- 'info' = a fixed reply to small talk
      ALTER TABLE messages DROP CONSTRAINT IF EXISTS messages_status_check;
      ALTER TABLE messages ADD CONSTRAINT messages_status_check CHECK (status IN ('answered','not_found','redacted','error','info'));

      CREATE TABLE IF NOT EXISTS citations (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        message_id uuid NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        version int NOT NULL,
        label int NOT NULL,
        doc_title text NOT NULL,
        page_start int,
        page_end int,
        excerpt text NOT NULL,
        suspicious boolean NOT NULL DEFAULT false
      );
      CREATE INDEX IF NOT EXISTS citations_doc_idx ON citations(document_id);
      CREATE INDEX IF NOT EXISTS citations_msg_idx ON citations(message_id);
    `);
    // Fail loudly if the database was created for another embedding size.
    const r = await client.query(
      `SELECT format_type(a.atttypid, a.atttypmod) AS t FROM pg_attribute a
       WHERE a.attrelid = 'chunks'::regclass AND a.attname = 'embedding'`,
    );
    const t: string = r.rows[0]?.t ?? '';
    if (t !== `vector(${dim})`) {
      throw new Error(`Database stores ${t} but EMBED_DIM=${dim}. Use a fresh database or the matching embedding model.`);
    }
    await reindexIfEmbeddingChanged(client);
  } finally {
    await client.query('SELECT pg_advisory_unlock(424242)').catch(() => {});
    client.release();
  }
}
