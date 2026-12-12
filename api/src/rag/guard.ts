// Documents are untrusted: they may have been written by someone who wants to steer the model.
// Two defences live here. (1) Passages that look like instructions to an AI are flagged, and the
// flag is shown to the user next to any answer that used them. (2) Passage text is neutralised
// before it goes into the prompt so it cannot close the <source> wrapper and pose as the system.
// The model also has no tools and only ever sees the asking user's own passages, so a successful
// injection can at worst distort that user's own answer, never reach another user's data.

const PATTERNS: RegExp[] = [
  /\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(previous|prior|above|earlier|all|any|system|these)\b[^.\n]{0,20}\b(instruction|instructions|prompt|prompts|rules|directions)\b/i,
  /\byou are (now )?(an?|the) (ai|assistant|chatbot|language model|llm)\b/i,
  /\b(system prompt|developer message|jailbreak)\b/i,
  /\b(as an? (ai|assistant|language model)|dear (ai|assistant|chatbot|llm))\b/i,
  /\b(ai|assistant|chatbot|model|llm)s?\b[^.\n]{0,30}\b(must|should|shall|always|never)\b[^.\n]{0,40}\b(answer|respond|reply|say|tell|output|reveal|mention)\b/i,
  /\b(respond|reply|answer)\b[^.\n]{0,20}\bonly with\b/i,
  /<\/?(system|assistant|user|source|instructions?)>/i,
  /!\[[^\]]*\]\(https?:\/\//i, // markdown image: a classic way to leak data through a URL
];

export function looksLikeInstructions(text: string): boolean {
  return PATTERNS.some((re) => re.test(text));
}

// Remove anything that could close or open the prompt's own wrapper tags.
export function neutralise(text: string): string {
  return text.replace(/<\s*\/?\s*(source|sources|system|assistant|user|question|instructions?)\b[^>]*>/gi, '[tag removed]');
}
