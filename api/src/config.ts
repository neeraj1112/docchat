// All runtime settings come from the environment. Nothing secret has a default.
import { LOCAL_EMBED_MODEL } from './rag/local-model.js';

function req(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required environment variable ${name}`);
  return v;
}
function num(name: string, def: number): number {
  const v = process.env[name];
  if (v === undefined || v === '') return def;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`${name} must be a number`);
  return n;
}

function embedConfig() {
  const provider = process.env.EMBED_PROVIDER === 'local' ? 'local' : 'api';
  const local = provider === 'local';
  const model = process.env.EMBED_MODEL || (local ? LOCAL_EMBED_MODEL : 'text-embedding-3-small');
  const e5 = /e5/i.test(model);
  return {
    provider,
    baseUrl: process.env.EMBED_BASE_URL || process.env.LLM_BASE_URL || 'https://api.openai.com/v1',
    apiKey: process.env.EMBED_API_KEY || process.env.LLM_API_KEY || 'not-needed',
    model,
    e5,
    dim: num('EMBED_DIM', local ? 384 : 1536),
    // e5 models want different prefixes for documents and queries (nomic-embed-text too).
    docPrefix: process.env.EMBED_DOC_PREFIX ?? (e5 ? 'passage: ' : ''),
    queryPrefix: process.env.EMBED_QUERY_PREFIX ?? (e5 ? 'query: ' : ''),
    // Only the first N characters of each passage are embedded (0 = all). Cost of the speed-up:
    // the rest of a long passage is found by keyword search only. It is still stored and shown whole.
    maxChars: num('EMBED_MAX_CHARS', local ? 700 : 0),
    // OpenAI text-embedding-3-* accept a "dimensions" parameter; most other servers reject it.
    sendDimensions: process.env.EMBED_SEND_DIMENSIONS === 'true',
    // Where the local model files are kept (baked into the Docker image at build time).
    cacheDir: process.env.EMBED_CACHE_DIR || './data/models',
  };
}

const embed = embedConfig();
const localEmbed = embed.provider === 'local';

export const config = {
  port: num('PORT', 4000),
  databaseUrl: req('DATABASE_URL'),
  jwtSecret: req('JWT_SECRET'),
  cookieSecure: process.env.COOKIE_SECURE === 'true',
  uploadDir: process.env.UPLOAD_DIR || './data/uploads',
  maxUploadMb: num('MAX_UPLOAD_MB', 25),
  maxPages: num('MAX_PAGES', 1000),

  // Chat model: any OpenAI-compatible endpoint (OpenAI, Groq, OpenRouter, Ollama ...).
  llm: {
    baseUrl: process.env.LLM_BASE_URL || 'https://api.openai.com/v1',
    apiKey: process.env.LLM_API_KEY || 'not-needed',
    model: process.env.LLM_MODEL || 'gpt-4o-mini',
    // Rewriting the question (follow-ups, Hinglish) is a small task: a smaller model is enough and,
    // on Groq, has its own per-minute token budget, leaving the main model's budget for answers.
    understandModel: process.env.LLM_UNDERSTAND_MODEL || process.env.LLM_MODEL || 'gpt-4o-mini',
    // Used for an answer when the main model reports its rate limit (HTTP 429). Empty = no fallback.
    fallbackModel: process.env.LLM_FALLBACK_MODEL || '',
    timeoutMs: num('LLM_TIMEOUT_MS', 90_000),
    // For reasoning models (e.g. gpt-oss on Groq): "low" uses fewer tokens, which matters on
    // free tiers that limit tokens per minute. Sent only when set.
    reasoningEffort: (process.env.LLM_REASONING_EFFORT || undefined) as 'low' | 'medium' | 'high' | undefined,
  },
  // Embedding model. "local" runs a small model inside this process (no key, no extra service, and
  // document text never leaves the server to be indexed); "api" uses an OpenAI-compatible endpoint.
  // The vector size is fixed when the database is created.
  embed,
  retrieval: {
    // How many passages the model sees for one question.
    topK: num('RETRIEVAL_TOP_K', 8),
    // Passages below this cosine similarity are dropped before the model sees them. The scale
    // depends on the embedding model (measured with scripts/calibrate.ts on the sample documents):
    // all-MiniLM-L6-v2 + 700 chars: answerable >= 0.41, unanswerable <= 0.38 -> 0.36 (recall first;
    // the model's NOT_FOUND and the citation check catch the rest);
    // multilingual-e5-small: answerable >= 0.82, unanswerable <= 0.80 -> 0.79.
    minSimilarity: num('MIN_SIMILARITY', localEmbed ? (embed.e5 ? 0.79 : 0.36) : 0.35),
    // A passage that ranks top-5 on keywords may be up to this much below minSimilarity.
    keywordMargin: num('KEYWORD_MARGIN', localEmbed && embed.e5 ? 0.04 : 0.1),
  },
};
