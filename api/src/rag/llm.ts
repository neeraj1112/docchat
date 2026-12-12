import OpenAI from 'openai';
import { config } from '../config.js';

// Both clients speak the OpenAI API, which OpenAI, Groq, OpenRouter, Together and a local
// Ollama all offer, so the provider is a matter of three environment variables.
// One retry only: a retried slow request queues up behind itself on a local model server.
export const chatClient = new OpenAI({ baseURL: config.llm.baseUrl, apiKey: config.llm.apiKey, timeout: config.llm.timeoutMs, maxRetries: 1 });
const embedClient = new OpenAI({ baseURL: config.embed.baseUrl, apiKey: config.embed.apiKey, timeout: config.llm.timeoutMs, maxRetries: 1 });

const BATCH = 32;
// Measured on a 241-page PDF in the API container: texts sorted by length in batches of 8 embed
// about 25% faster than unsorted batches of 16 (less padding); more ONNX threads were slower.
const LOCAL_BATCH = 8;

type Extractor = (texts: string[], opts: { pooling: 'mean'; normalize: boolean }) => Promise<{ tolist(): number[][] }>;
let extractor: Promise<Extractor> | null = null;

// The local model is loaded once, on first use (or at start-up via warmUpEmbeddings).
function localExtractor(): Promise<Extractor> {
  if (!extractor) {
    extractor = (async () => {
      const { pipeline, env } = await import('@huggingface/transformers');
      env.cacheDir = config.embed.cacheDir;
      const pipe = await pipeline('feature-extraction', config.embed.model, { dtype: 'q8' });
      return pipe as unknown as Extractor;
    })();
    extractor.catch(() => { extractor = null; }); // allow a retry after a failed download
  }
  return extractor;
}

export async function warmUpEmbeddings(): Promise<void> {
  if (config.embed.provider === 'local') await embed(['warm-up'], 'query');
}

export async function embed(
  texts: string[],
  purpose: 'document' | 'query',
  onProgress?: (done: number, total: number) => Promise<void> | void,
): Promise<number[][]> {
  const prefix = purpose === 'document' ? config.embed.docPrefix : config.embed.queryPrefix;
  const max = purpose === 'document' ? config.embed.maxChars : 0;
  if (max > 0) texts = texts.map((t) => (t.length > max ? t.slice(0, max) : t));
  const local = config.embed.provider === 'local';
  const size = local ? LOCAL_BATCH : BATCH;
  // Work in length order (similar lengths batch with little padding) and put results back in place.
  const order = texts.map((_, i) => i);
  if (local) order.sort((a, b) => texts[a].length - texts[b].length);
  const out: number[][] = new Array(texts.length);
  for (let i = 0; i < order.length; i += size) {
    const idx = order.slice(i, i + size);
    const input = idx.map((k) => prefix + texts[k]);
    let vectors: number[][];
    if (local) {
      const ex = await localExtractor();
      vectors = (await ex(input, { pooling: 'mean', normalize: true })).tolist();
      // Let other requests run between batches of a long document.
      await new Promise((r) => setImmediate(r));
    } else {
      const res = await embedClient.embeddings.create({
        model: config.embed.model,
        input,
        ...(config.embed.sendDimensions ? { dimensions: config.embed.dim } : {}),
      });
      vectors = [...res.data].sort((a, b) => a.index - b.index).map((d) => d.embedding as number[]);
    }
    vectors.forEach((v, j) => {
      if (v.length !== config.embed.dim) {
        throw new Error(`Embedding model returned ${v.length} dimensions, EMBED_DIM is ${config.embed.dim}`);
      }
      out[idx[j]] = v;
    });
    if (onProgress) await onProgress(Math.min(i + size, order.length), order.length);
  }
  return out;
}

export async function complete(system: string, user: string, opts: { model?: string } = {}): Promise<string> {
  const model = opts.model ?? config.llm.model;
  const fallback = config.llm.fallbackModel && config.llm.fallbackModel !== model ? config.llm.fallbackModel : '';
  const request = (m: string, maxRetries: number) =>
    chatClient.chat.completions.create(
      {
        model: m,
        temperature: 0,
        ...(config.llm.reasoningEffort ? { reasoning_effort: config.llm.reasoningEffort } : {}),
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      },
      { maxRetries },
    );
  let res;
  try {
    // With a fallback model, a rate-limited request switches model at once instead of waiting.
    res = await request(model, fallback ? 0 : 1);
  } catch (e) {
    if (!fallback || (e as { status?: number }).status !== 429) throw e;
    res = await request(fallback, 1);
  }
  const text = res.choices[0]?.message?.content ?? '';
  // Reasoning models served through Ollama may prepend their thinking.
  return text.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
}
