// Default in-process embedding model: all-MiniLM-L6-v2 (6 layers, ~23 MB quantised, CPU). Chosen
// for indexing speed: on a 241-page PDF it embedded about 4x faster than multilingual-e5-small when
// combined with embedding only the first EMBED_MAX_CHARS of each passage. The cost: it is
// English-only, so meaning-based search in other languages is weak (keyword search still works).
// Set EMBED_MODEL=Xenova/multilingual-e5-small for multilingual documents (slower).
export const LOCAL_EMBED_MODEL = 'Xenova/all-MiniLM-L6-v2';
