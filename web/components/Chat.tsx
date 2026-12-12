"use client";

import { useEffect, useRef, useState } from "react";
import { api, type Doc, type Message } from "@/lib/api";
import AnswerCard from "./AnswerCard";

export default function Chat({
  docs,
  selected,
  onClearSelection,
  historyVersion,
}: {
  docs: Doc[];
  selected: string[];
  onClearSelection: () => void;
  historyVersion: number;
}) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [question, setQuestion] = useState("");
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState("");
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => {
    api.get<{ messages: Message[] }>("/chat/messages").then((r) => setMessages(r.messages)).catch(() => {});
  }, [historyVersion]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, asking]);

  const ready = docs.filter((d) => d.status === "ready");
  const processing = docs.filter((d) => d.status === "processing").length;

  async function ask(e?: React.FormEvent, preset?: string) {
    e?.preventDefault();
    const q = (preset ?? question).trim();
    if (!q || asking) return;
    setAsking(true);
    setError("");
    const temp: Message = { id: `tmp-${Date.now()}`, role: "user", content: q, status: "answered", created_at: new Date().toISOString(), citations: [] };
    setMessages((m) => [...m, temp]);
    setQuestion("");
    try {
      const r = await api.post<{ question: Message; answer: Message }>("/chat/ask", {
        question: q,
        ...(selected.length ? { documentIds: selected } : {}),
      });
      setMessages((m) => [...m.filter((x) => x.id !== temp.id), { ...r.question, citations: [] }, r.answer]);
    } catch (err) {
      setMessages((m) => m.filter((x) => x.id !== temp.id));
      setQuestion(q);
      setError((err as Error).message);
    } finally {
      setAsking(false);
    }
  }

  async function clear() {
    await api.del("/chat/messages");
    setMessages([]);
  }

  const scopeNames = selected.map((id) => docs.find((d) => d.id === id)?.title).filter(Boolean);

  return (
    <section className="flex min-w-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6">
        <div className="mx-auto max-w-3xl space-y-5">
          {messages.length === 0 && !asking && (
            <div className="rounded-xl border border-gray-200 bg-white p-6 text-sm text-gray-600">
              <p className="font-medium text-gray-900">Ask a question about your documents.</p>
              <ul className="mt-2 list-disc space-y-1 pl-5">
                <li>Answers come only from the documents you uploaded, and every statement links to its source passage and page.</li>
                <li>If your documents don&apos;t contain the answer, DocChat says so instead of guessing, and shows the closest parts it found.</li>
                <li>Ask in your own words, in English or Hinglish, and follow up on earlier answers.</li>
                <li>Only the latest version of each document is used.</li>
              </ul>
              {ready.length === 0 && <p className="mt-3 text-amber-700">Upload a document on the left to get started.</p>}
            </div>
          )}
          {messages.map((m) =>
            m.role === "user" ? (
              <div key={m.id} className="flex justify-end">
                <p className="max-w-[80%] whitespace-pre-wrap rounded-2xl rounded-br-sm bg-indigo-600 px-4 py-2 text-sm text-white">{m.content}</p>
              </div>
            ) : (
              <AnswerCard key={m.id} message={m} onAsk={(q) => void ask(undefined, q)} />
            ),
          )}
          {asking && (
            <div className="flex items-center gap-2 text-sm text-gray-500">
              <span className="h-2 w-2 animate-pulse rounded-full bg-indigo-500" />
              Searching your documents…
            </div>
          )}
          <div ref={bottom} />
        </div>
      </div>

      <form onSubmit={ask} className="border-t border-gray-200 bg-white px-4 py-3">
        <div className="mx-auto max-w-3xl">
          <div className="mb-2 flex items-center justify-between text-xs text-gray-500">
            <span>
              {scopeNames.length ? (
                <>
                  Asking only: <b>{scopeNames.join(", ")}</b>{" "}
                  <button type="button" onClick={onClearSelection} className="text-indigo-600">
                    (ask all)
                  </button>
                </>
              ) : (
                <>Asking all {ready.length} ready document{ready.length === 1 ? "" : "s"}. Ask in your own words; follow-up questions work too.</>
              )}
              {processing > 0 && (
                <span className="ml-1 text-indigo-600">
                  {processing} document{processing === 1 ? " is" : "s are"} still being processed and not searched yet.
                </span>
              )}
            </span>
            {messages.length > 0 && (
              <button type="button" onClick={clear} className="hover:text-red-600">
                Clear chat
              </button>
            )}
          </div>
          <div className="flex gap-2">
            <textarea
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void ask();
                }
              }}
              rows={2}
              maxLength={2000}
              placeholder="Ask anything about your documents, e.g. “Summarize this document” or “What are the key points?”"
              className="flex-1 resize-none rounded-xl border border-gray-300 px-3 py-2 text-sm outline-none focus:border-indigo-500"
            />
            <button
              disabled={asking || !question.trim()}
              className="self-end rounded-xl bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              Ask
            </button>
          </div>
          {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
        </div>
      </form>
    </section>
  );
}
