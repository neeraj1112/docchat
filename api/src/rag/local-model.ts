// Default in-process embedding model: small (about 120 MB quantised), runs on CPU, and covers
// about 100 languages including Hindi, so documents in other languages are searchable too.
// e5 models expect "passage: " / "query: " prefixes.
export const LOCAL_EMBED_MODEL = 'Xenova/multilingual-e5-small';
