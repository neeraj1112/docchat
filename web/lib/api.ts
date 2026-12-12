export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const isForm = typeof FormData !== "undefined" && body instanceof FormData;
  const res = await fetch(`/api${path}`, {
    method,
    credentials: "same-origin",
    headers: {
      "x-requested-with": "docchat",
      ...(body && !isForm ? { "content-type": "application/json" } : {}),
    },
    body: isForm ? (body as FormData) : body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok && !(res.status === 502 && json.answer)) {
    const fallback = res.status >= 500 ? "The server did not answer in time. Please try again." : `Request failed (${res.status})`;
    throw new ApiError(res.status, json.error || fallback);
  }
  return json as T;
}

export const api = {
  get: <T>(p: string) => call<T>("GET", p),
  post: <T>(p: string, body?: unknown) => call<T>("POST", p, body),
  del: <T>(p: string, body?: unknown) => call<T>("DELETE", p, body),
};

export interface Doc {
  id: string;
  title: string;
  version: number;
  filename: string;
  status: "processing" | "ready" | "failed";
  error: string | null;
  page_count: number | null;
  chunk_count: number | null;
  warnings: string[];
  size_bytes: number;
  progress?: number;
  updated_at: string;
}

export interface Citation {
  label: number;
  document_id: string;
  doc_title: string;
  version: number;
  page_start: number | null;
  page_end: number | null;
  excerpt: string;
  suspicious: boolean;
  outdated: boolean;
}

export interface Related {
  document_id: string;
  doc_title: string;
  version: number;
  page_start: number | null;
  page_end: number | null;
  snippet: string;
}

export interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  status: "answered" | "not_found" | "redacted" | "error" | "info";
  flagged?: boolean;
  understood_as?: string | null;
  related?: Related[] | null;
  overview?: boolean;
  created_at: string;
  citations: Citation[];
}
