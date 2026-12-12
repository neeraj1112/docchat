import OpenAI from 'openai';
import { config } from '../config.js';

// Both clients speak the OpenAI API, which OpenAI, Groq, OpenRouter, Together and a local
// Ollama all offer, so the provider is a matter of three environment variables.
// One retry only: a retried slow request queues up behind itself on a local model server.
export const chatClient = new OpenAI({ baseURL: config.llm.baseUrl, apiKey: config.llm.apiKey, timeout: config.llm.timeoutMs, maxRetries: 1 });
const embedClient = new OpenAI({ baseURL: config.embed.baseUrl, apiKey: config.embed.apiKey, timeout: config.llm.timeoutMs, maxRetries: 1 });

const BATCH = 32;
const LOCAL_BATCH = 16;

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

export async function embed(texts: string[], purpose: 'document' | 'query'): Promise<number[][]> {
  const prefix = purpose === 'document' ? config.embed.docPrefix : config.embed.queryPrefix;
  const out: number[][] = [];
  const local = config.embed.provider === 'local';
  const size = local ? LOCAL_BATCH : BATCH;
  for (let i = 0; i < texts.length; i += size) {
    const input = texts.slice(i, i + size).map((t) => prefix + t);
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
    for (const v of vectors) {
      if (v.length !== config.embed.dim) {
        throw new Error(`Embedding model returned ${v.length} dimensions, EMBED_DIM is ${config.embed.dim}`);
      }
    }
    out.push(...vectors);
  }
  return out;
}

export async function complete(system: string, user: string): Promise<string> {
  const res = await chatClient.chat.completions.create({
    model: config.llm.model,
    temperature: 0,
    ...(config.llm.reasoningEffort ? { reasoning_effort: config.llm.reasoningEffort } : {}),
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
  });
  const text = res.choices[0]?.message?.content ?? '';
  // Reasoning models served through Ollama may prepend their thinking.
  return text.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
}
