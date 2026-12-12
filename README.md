# DocChat: chat with your documents

Sign up, upload your documents (PDF, Word, text, Markdown) and ask questions in plain language.
DocChat answers **only** from your documents, shows the passage and page behind every statement, and says
"I couldn't find an answer" instead of guessing.

- `web/`: Next.js 16 + Tailwind CSS 4 (TypeScript)
- `api/`: Express 5 (TypeScript), PostgreSQL 17 with pgvector
- Answers: any OpenAI-compatible chat API. The default setup uses **Groq's free tier** (fast); OpenAI or a
  local Ollama work by changing three variables.
- Embeddings: run **inside the API container** (all-MiniLM-L6-v2 on CPU, baked into the image), so no key
  or extra service is needed and document text is never sent anywhere to be indexed.

---

## Run it

Needs Docker and a free Groq API key (https://console.groq.com/keys).

```bash
cp .env.example .env      # set JWT_SECRET and LLM_API_KEY (the Groq key)
docker compose up --build
```

Open http://localhost:3000, create an account, upload a document, ask a question. The first build takes a
few minutes because it downloads the embedding model into the image.

Other setups are in `.env.example`: OpenAI for both answers and embeddings (Option B), or fully local with
[Ollama](https://ollama.com) and no key at all (Option C; works, but a laptop CPU needs a minute or more per answer).

> The embedding size is fixed when the database is created (384 for the built-in model, 1536 for OpenAI).
> After switching between them, start fresh with `docker compose down -v`.

### Tests

```bash
cd api && npm install && npm test          # unit tests: chunking, tables, citation checks, injection guard
node scripts/smoke.mjs samples http://localhost:3000   # end-to-end through the running app (see below)
```

The smoke test signs up two users and checks the promises below against the real API and model: answers
from text and from table rows, "not found" for questions the documents don't answer, that one user can't
see, query, replace or delete another user's documents, that a new version replaces the old one, that an
injected instruction in a document is flagged and ignored, and that deleting a document removes it and the
answers that quoted it. `samples/` holds the synthetic test documents (`scripts/make-test-docs.cjs` makes them).
The similarity threshold for the built-in embedding model (0.36) was measured with `api/scripts/calibrate.ts`:
on the sample documents, questions they answer scored at least 0.41 and questions they don't at most 0.38; the
threshold sits below both so that recall comes first, and the model's NOT_FOUND plus the citation check catch
the rest.
The OpenAI threshold in `.env.example` (0.30) is only a starting value; run the calibration and the smoke test
when switching embedding models.

To call the API directly, run it without Docker: `docker compose up -d db`, then in `api/` create `.env.dev`
(same keys as `.env`, plus `DATABASE_URL=postgres://docchat:docchat-local-only@localhost:5433/docchat`) and
run `npx tsx --env-file=.env.dev src/index.ts`. The web app: `cd web && API_URL=http://localhost:4000 npm run dev`.

---

## How it works

```
upload ─► check type by content ─► extract text with layout ─► chunk ─► embed ─► store (one transaction) ─► "ready"
                                     (pages, tables, headers)   (tables keep
                                                                 their header row)

question ─► embed ─► hybrid search over *this user's current versions only* ─► drop weak passages
         ─► model answers from numbered passages, citing [n] ─► check citations ─► answer + sources, or "not found"
```

**Ingestion** (`api/src/ingest/`)
- File type is checked by content (`%PDF-`, ZIP for .docx, no NUL bytes for text), not by extension.
- PDFs are read with pdf.js. Text items are grouped into lines by position, and a line is split into cells
  where the gap between words is much wider than a space. Runs of multi-cell lines become **tables**.
  Lines that repeat at the top or bottom of most pages (headers, footers, "Page 3") are removed.
- Scanned PDFs (no text layer) are rejected with a clear message instead of being "indexed" as empty.
  Pages without text are reported as a warning on the document.
- Text is cut into ~1,400-character chunks on sentence boundaries with a small overlap. Tables are cut by
  rows and **every table chunk repeats the header row**, so row 180 of a long table still says what its
  columns are. Every chunk keeps its page range.
- The document title is added to the text that gets embedded, so "what does the BlueRiver contract say…"
  finds that contract.
- Passages that read like instructions to an AI are flagged (see "untrusted documents" below).
- All chunks of a version are inserted in one transaction; only then is the version "ready".

**Answering** (`api/src/rag/`)
- Retrieval is hybrid: exact vector search (cosine) plus PostgreSQL full-text search, merged with reciprocal
  rank fusion. Full-text catches what embeddings blur: clause numbers, amounts, codes, names in tables.
- The search runs over `chunks` joined to the user's documents and their **current** version only.
- Questions about a whole document ("what is in this file?", "summarize it") match no single passage, so for
  those the opening passages (title, contents, introduction) of the selected or newest documents are added,
  and the model is told to describe what the document covers, still with citations.
- Passages below a similarity threshold are dropped before the model sees them.
- Before searching, the message is rewritten into a self-contained question using the last few turns (so
  follow-ups and Hinglish work), and small talk is told apart from questions (see Decisions).
- The model (temperature 0) gets the passages as numbered `<source>` blocks and strict rules: use only these
  passages, cite every factual sentence as `[n]`, reply `NOT_FOUND` if they don't contain the answer.
- The reply is checked in code: citations to passages that weren't given are removed, and **an answer with no
  valid citation is not shown**: the user gets "I couldn't find an answer" instead. Links and images are
  stripped and the UI renders plain text.
- **Numbers are checked against the sources.** Amounts, dates, limits and table cells are where a wrong answer
  hurts most, so every number in a sentence (in any common format: "4,80,000" = "480000" = "₹4,80,000") must
  appear in the passage that sentence cites. If the model cited the wrong one of the passages it was given, the
  passage that holds both the number and the sentence's wording becomes the source instead; if none does, the
  sentence is removed and the answer says a part was left out.

---

## What the early users asked for, and what the app does about it

| What users said | What DocChat does |
|---|---|
| "A wrong answer is worse than no answer, and I need to see where each answer came from." | Weak passages are filtered out; the model must cite or say NOT_FOUND. Then, in code, every sentence must be covered by a valid citation (a citation covers its sentence and the uncited ones just before it): a sentence after the last citation is removed and the answer says so, and an answer left with no valid citation is not shown at all. Each answer lists its sources (document, version, page) with a one-line preview of the sentence or table row that supports it; one click opens the whole passage with exactly those sentences highlighted. |
| "My documents are private." | Every query is filtered by the signed-in user (chunks carry `user_id`), and another user's document id returns 404. Files are stored under random names and never served back. httpOnly session cookie, bcrypt passwords, CSRF header check, rate limits on sign-in (per email), sign-up and questions (per user), and no document text or questions in the logs. |
| "I often upload a newer version." | "Upload new version" replaces the document (uploading a file with the same name asks whether to replace it or keep both). The old version's passages are deleted **in the same transaction** that creates the new version (its file right after), so no answer can come from it, even while the new version is still processing. If the new file fails to process, it can be uploaded again. Earlier chat answers that used the old version are marked "old version". |
| "My files are long PDFs full of tables." | Layout-aware PDF extraction with table detection, header rows repeated in every table chunk, page numbers on every passage, keyword search for numbers and codes. Up to 25 MB and 1,000 pages per file. |
| "Half my documents were written by other people." | Document text is treated as data: it is wrapped and neutralised in the prompt, the model is told never to follow instructions inside it, and it has no tools. Passages that look like instructions are flagged on upload, and every answer written from a set of passages that included one carries a warning (whether or not it cites that passage: a planted instruction works by bending how the other passages are used). Retrieval only ever contains the asking user's own passages, so an injected document can't reach anyone else's data, and links/images are never rendered (no data leaks through URLs). |
| "When I delete something, I expect it to be gone." | Deleting a document deletes the file, all versions, all passages and citations, and **replaces every chat answer that quoted it** with a note. Deleting the account deletes everything. |

---

## Decisions and trade-offs

- **Refuse rather than guess.** Two gates: weak passages never reach the model, and an answer that cites
  nothing valid is never shown. The cost is more "not found" replies when a question is phrased very
  differently from the document. For this product that is the right side to err on.
- **PostgreSQL + pgvector instead of a separate vector database.** Documents, versions, passages and chat
  live in one database, so "replace version" and "delete" are single transactions, and the per-user filter is
  plain SQL. One fewer system to run and secure.
- **Exact vector search, no approximate (HNSW) index.** With an approximate index plus a per-user filter, the
  index can return neighbours from other users and the filter then leaves too few, silently missing the
  passage that holds the answer. One person's documents are small enough (tens of thousands of passages) for
  an exact scan. At larger scale: HNSW with pgvector's iterative scans, or partitioning by user.
- **Hybrid search.** Embeddings are weak on exact numbers and identifiers, which is what people ask about in
  contracts and tables.
- **The old version is deleted, not archived.** Simplest way to guarantee "no answers from the old one".
  Trade-off: no version history or diff, and if the new file fails to process, the document has no content
  until a working file is uploaded (the UI shows the error).
- **People ask the way they talk, so the question is rewritten first, visibly.** Follow-ups ("and for Mumbai?",
  "start it from 1"), Hinglish, typos and greetings go through one small model call (a smaller model with its
  own rate budget) that returns a self-contained English question and its kind (question / overview / small
  talk). It never answers. Rewriting is a known source of drift, so when the rewrite adds meaning the answer
  shows "Understood as: …" and a wrong reading is visible at once; spelling fixes are not shown. Small talk
  gets a fixed reply, not model text, so nothing in it can look like a claim about the documents.
- **"Not found" is a normal outcome, not an error.** It is shown calmly, with the closest passages labelled
  "not an answer" for the user to read, and one-click next steps ("Summarize this document").
- **In-process processing queue.** Uploads are processed in the background inside the API process, one at a
  time, and resumed after a restart. Good for one instance; a real job queue is the next step.
- **Embeddings inside the app, answers from a hosted model.** Indexing touches every page of every document,
  so it runs in the API container (all-MiniLM-L6-v2, ~23 MB, CPU): no key, no extra service, nothing sent
  out to be indexed. Writing answers needs a strong model, so that goes to an API; only the few passages behind
  each question leave the server. Groq is the default because its free tier is fast and it does not keep
  inference data by default. Cost: the API image is about 1.7 GB (ONNX runtime) and embedding a long PDF takes
  CPU time in the API process.
- **Indexing speed over multilingual search.** A 241-page PDF (611 passages) took about 90 seconds with
  multilingual-e5-small. Measured options: an English-only model (all-MiniLM-L6-v2) and embedding only the
  first 700 characters of each passage were each about 2x faster, both together about 4x; the same PDF now
  takes about 23 seconds. What it costs: meaning-based search is weak for non-English documents (keyword search
  still works, and questions in Hindi/Hinglish are translated before searching), and the tail of a long passage
  is found by keywords only (it is still stored, quoted and shown in full). For multilingual documents, set
  `EMBED_MODEL=Xenova/multilingual-e5-small` and `EMBED_MAX_CHARS=0`.
- **Changing the embedding setting re-indexes everything.** Vectors from different models are not comparable,
  so the setting used is stored; when it changes, every document is processed again on start (its old
  passages are removed first, so it never answers from mixed vectors).
- **Provider-agnostic models.** OpenAI-compatible endpoints only, configured by environment variables, so
  the same code runs on Groq, OpenAI, other hosted providers or a local Ollama.
- **Sessions are signed cookies (JWT, 7 days).** Simple and stateless; signing out clears the cookie but a
  stolen token stays valid until it expires. A session table would allow revoking.

## What I chose not to build, and why

- **OCR for scanned PDFs**: a heavy dependency with its own accuracy problems. Scanned files are rejected
  with a clear message rather than silently answering nothing.
- **A document viewer that highlights the passage**: the cited passage text and page are shown instead.
- **Streaming answers**: answers are short; nice to have.
- **Email verification and password reset**: need an email provider.
- **Sharing documents with other users or teams**: v1 is strictly single-user, which is the privacy promise.
- **More formats** (Excel, PowerPoint, HTML) and **a reranking model**: next steps after an evaluation set exists.

## Biggest risks

1. **A cited answer that its source doesn't actually support.** The citation check proves a source was
   cited; the number check proves every number is in it. Neither proves the words mean the same thing (a
   number from the right passage but the wrong row or column, or a reversed condition). Next step: a
   sentence-level check against the cited passage, and an evaluation set of real questions.
2. **Table extraction on messy PDFs.** Merged cells, multi-column page layouts and rotated tables can be
   split wrongly by the layout heuristics. Two-column articles are the weakest case today.
3. **Prompt injection is reduced, not solved.** The instruction filter is a heuristic, and a document can
   also simply state false facts ("the fee was later changed to…"), which no filter can tell from real content.
   That is why sources are always visible. The question-rewriting step also reads earlier answers (which
   quote documents); it only produces a search question, and its result is shown as "Understood as".
4. **Passages go to the model provider.** Indexing stays on the server, but the passages behind each answer
   are sent to the LLM API. Customers with sensitive documents need a provider contract with zero data
   retention (Groq offers a setting for it), or the fully local setup.
5. **Free-tier limits.** Groq's free tier caps requests and tokens per minute and changes its model list
   (models get retired). When the limit is hit the user sees "the AI service is busy, try again in a minute";
   a real launch needs a paid tier. The model name is one environment variable.
6. **The similarity threshold depends on the embedding model.** Set too high, everything is "not found"; too
   low, weak passages reach the model. It is configurable (`MIN_SIMILARITY`) and should be tuned on real data.
7. **"Deleted" still exists in backups and provider logs** for their retention period.
8. **Scale limits**: exact search, a single in-process worker and CPU embeddings in the API process are fine
   for a first version, not for thousands of active users. Indexing is the visible cost: a 241-page PDF takes
   about 23 seconds on a laptop CPU (the document list shows the percentage). A hosted embedding API or a GPU
   would be much faster.

---

## AI setup

Built with **Claude Code**. The project instructions it worked from are in [`CLAUDE.md`](CLAUDE.md): the five
product rules above stated as invariants, conventions, and the rule to run the unit and smoke tests before
calling a change done. The main runtime prompt is the system prompt in `api/src/rag/answer.ts`.

**Places where the AI was wrong, and how they were caught:**

- **Keyword search dropped clause numbers.** The first version of the keyword-query builder split "clause 4.2"
  into "4" and "2" and then dropped both as too short, so the questions where keyword search matters most
  (clause numbers, amounts like 4,80,000) lost it. A unit test for that exact input failed; the tokenizer now
  keeps numbers with their dots and commas (`api/src/rag/guard.test.ts`).
- **Retries made a slow model slower.** The model client was created with 2 retries and a 2-minute timeout.
  Against a slow local model, every timed-out request was sent again and queued behind itself, and one
  question hung for over five minutes. Caught by the smoke test timing out; now one retry and a configurable
  timeout.
- **A 30-second limit nobody had set.** Questions worked against the API directly but failed with a 500 in the
  browser. The API log showed no error: Next.js rewrites to another server time out after 30 seconds by
  default, and a slow model took longer. Caught by a scripted browser run (Playwright screenshots, not part of this repo); fixed with
  `experimental.proxyTimeout` in `web/next.config.ts`.
- **Uploads over 10 MB silently broke.** The app promised 25 MB, but Next.js buffers request bodies only up to
  10 MB by default and cuts the rest, so a 20 MB PDF hung for four minutes and failed. Neither I nor the coding
  assistant had noticed; a second, independent AI review of the code (a separate agent given only the code
  and the brief) pointed at the Next.js setting, and uploading a 20 MB file through the app confirmed it.
  Fixed with `experimental.proxyClientMaxBodySize` plus a size check in the browser.
- **Correct answers shown as "not found" on the real provider.** After switching to Groq, the smoke test
  failed 5 table questions. The model's raw output (printed from inside the container) was right, but
  gpt-oss writes citations as `【1】`, not `[1]`, so the citation gate found none and refused the answer.
  The parser now accepts those brackets too (unit test added); all 28 checks pass on Groq.
- **A safety check that cut a correct answer.** The first number check treated each line as its own
  paragraph, so a 14-day plan written one day per line, with the citation only on the last line, lost days
  1-13 although every number was in the cited table. Caught by replaying real model answers through the new
  check offline (`api/scripts/check-raw.ts`); a citation now covers the lines of its block, and each line
  still has to pass the number check.
- **A re-index that did not happen.** The first version of the "embedding setting changed → re-index" check
  treated a missing record as "nothing changed" and just stored the new setting, so existing documents kept
  vectors from the old model. Caught by checking document states in the database after the switch; a missing
  record with existing passages now also triggers a re-index.
- **"Listening" when it wasn't.** The server logged "API listening" although the port was already taken
  (Express 5 passes the listen error to the callback). Caught because the health check returned a 404 from a
  different app; the server now exits with a clear error.

## Repository layout

```
api/src/
  index.ts          server, CSRF check, error handling, start-up
  config.ts         environment settings
  db.ts             pool, transactions, schema
  auth.ts           sign up / in / out, account deletion, session middleware
  documents.ts      upload, new version, delete
  chat.ts           ask, history, clear
  ingest/           extract.ts (PDF/DOCX/TXT/MD), chunk.ts, worker.ts
  rag/              retrieve.ts (hybrid search), answer.ts (prompt + citation checks), guard.ts, llm.ts
web/
  proxy.ts          refuses uploads over 25 MB before they reach the API
  app/page.tsx      sign-in or workspace
  components/       DocumentList, Chat, AnswerCard, AuthForm, Modal
scripts/            smoke.mjs (end-to-end checks), make-test-docs.cjs
samples/            synthetic test documents
```
