# CLAUDE.md

Instructions for AI coding assistants working in this repo.

## What this is

DocChat: people sign up, upload their own documents (PDF, DOCX, TXT, MD) and ask questions. Answers come
only from their documents, with a source for every claim. TypeScript throughout.

- `api/`: Express 5 + TypeScript (ESM), PostgreSQL 17 + pgvector, `pg` driver, no ORM.
- `web/`: Next.js 16 (App Router) + Tailwind 4. It is a client-side app; `/api/*` is rewritten to the API, so
  the browser only talks to one origin.
- Answers: any OpenAI-compatible chat endpoint (Groq by default), chosen by environment variables
  (`.env.example`). Embeddings: in-process (`EMBED_PROVIDER=local`, all-MiniLM-L6-v2 via
  @huggingface/transformers) or an OpenAI-compatible API. Changing the embedding model changes the vector
  size and the similarity scale: re-run `api/scripts/calibrate.ts` and set `MIN_SIMILARITY`.

## Product rules (these are the requirements; do not weaken them)

1. **A wrong answer is worse than no answer.** The model answers only from retrieved passages, must cite
   them as `[n]`, and replies `NOT_FOUND` otherwise. In code (`finalise` in `api/src/rag/answer.ts`), a
   sentence not covered by a valid citation is removed (a citation covers its sentence and the uncited ones
   just before it, across the lines of a block), every number in a sentence must appear in its cited
   passage (`numbersIn`), and an
   answer left with no valid citation is not shown. Weak passages are dropped before the model sees them.
2. **Privacy.** Every SQL statement that reads or changes user data filters by the session's `user_id`
   (chunks carry `user_id` too). An id that belongs to another user returns 404, never 403. Uploaded files
   are stored under random names and are never served back. Never log questions, answers or document text.
3. **New version = old version gone.** Uploading a new version deletes the old version's chunks in the same
   transaction that creates the new version, and its file right after. Retrieval joins on
   `documents.current_version`.
4. **Delete means gone.** Deleting a document deletes its file, versions, chunks and citations, and
   redacts every chat answer that quoted it. Deleting the account deletes everything.
5. **Documents are untrusted input.** Passage text goes into the prompt only through `neutralise()` inside
   `<source>` wrappers; instruction-like passages are flagged (`guard.ts`) and the flag is shown to the
   user. The model gets no tools. Answers are rendered as plain text: no links, no images, no HTML.

## Conventions

- Keep SQL in the route or module that uses it; use `withTx` for anything that must be atomic.
- Validate request bodies with zod. Return `{ error: string }` with a fitting status code.
- State-changing requests need the header `x-requested-with: docchat` (CSRF guard in `index.ts`).
- Comments explain *why*, not what.
- Secrets only in `.env` (git-ignored). Never commit keys or real documents.

## Commands

- Everything: `docker compose up --build` → http://localhost:3000
- API dev: `cd api && npx tsx --env-file=.env.dev src/index.ts` (needs the `db` service: `docker compose up -d db`)
- Web dev: `cd web && API_URL=http://localhost:4000 npm run dev`
- Unit tests: `cd api && npm test`
- Typecheck: `cd api && npm run typecheck`, `cd web && npx tsc --noEmit`
- End-to-end check against the running app: `node scripts/smoke.mjs samples http://localhost:3000`

## Before you say a change is done

Run the unit tests and the typecheck. If you touched retrieval, answers, versions, delete or auth, run the
smoke test too and read its output: it checks isolation between two users, version replacement, prompt
injection and deletion.
