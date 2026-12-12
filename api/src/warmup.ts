// Downloads the local embedding model into the cache and runs it once.
// Used by the Docker build so the first upload does not wait for a download.
// Usage: node dist/warmup.js   (EMBED_MODEL and EMBED_CACHE_DIR are optional)
import { pipeline, env } from '@huggingface/transformers';
import { LOCAL_EMBED_MODEL } from './rag/local-model.js';

const model = process.env.EMBED_MODEL || LOCAL_EMBED_MODEL;
env.cacheDir = process.env.EMBED_CACHE_DIR || './data/models';
const pipe = await pipeline('feature-extraction', model, { dtype: 'q8' });
const out = await pipe(['query: warm-up'], { pooling: 'mean', normalize: true });
console.log(`[warmup] ${model} ready in ${env.cacheDir}, vector size ${out.dims[out.dims.length - 1]}`);
