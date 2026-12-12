"use client";

import { useState } from "react";
import type { Citation, Message } from "@/lib/api";

// The answer is rendered as plain text (React escapes it); [n] markers become buttons that
// open the matching source. Nothing in an answer is ever rendered as a link or an image.
export default function AnswerCard({ message }: { message: Message }) {
  const [open, setOpen] = useState<number | null>(null);

  if (message.status === "redacted") {
    return <p className="rounded-xl border border-gray-200 bg-gray-50 px-4 py-3 text-sm italic text-gray-500">{message.content}</p>;
  }
  if (message.status === "error") {
    return <p className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{message.content}</p>;
  }
  if (message.status === "not_found") {
    return (
      <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        <p className="font-medium">{message.content}</p>
        <p className="mt-1 text-xs text-amber-800">
          DocChat answers only when your documents support the answer. Try asking about something specific (a topic, term, number
          or section), or ask “Summarize this document” for an overview. Also check that the right document is uploaded and ready.
        </p>
      </div>
    );
  }

  const flagged = !!message.flagged || message.citations.some((c) => c.suspicious);
  const outdated = message.citations.some((c) => c.outdated);
  const parts = message.content.split(/(\[\d+\])/g);

  return (
    <div className="rounded-xl border border-gray-200 bg-white px-4 py-3 text-sm shadow-sm">
      {flagged && (
        <p className="mb-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
          ⚠ Some of the text used to write this answer reads like instructions to an AI. It was treated as plain content, but check
          the sources before relying on this answer.
        </p>
      )}
      {outdated && (
        <p className="mb-2 rounded-lg bg-gray-100 px-3 py-2 text-xs text-gray-700">
          A document this answer used has been replaced by a newer version since. Ask again to get an answer from the current version.
        </p>
      )}
      <p className="whitespace-pre-wrap leading-relaxed">
        {parts.map((p, i) => {
          const m = p.match(/^\[(\d+)\]$/);
          if (!m) return <span key={i}>{p}</span>;
          const n = Number(m[1]);
          return (
            <button
              key={i}
              onClick={() => setOpen(open === n ? null : n)}
              className={`mx-0.5 rounded px-1 align-super text-[10px] font-semibold ${open === n ? "bg-indigo-600 text-white" : "bg-indigo-100 text-indigo-700 hover:bg-indigo-200"}`}
              title="Show source"
            >
              {n}
            </button>
          );
        })}
      </p>
      <div className="mt-3 border-t border-gray-100 pt-2">
        <p className="mb-1 text-xs font-medium uppercase tracking-wide text-gray-500">Sources</p>
        <ul className="space-y-1">
          {message.citations.map((c) => (
            <Source
              key={c.label}
              c={c}
              terms={termsFor(message.content, c.label)}
              open={open === c.label}
              onToggle={() => setOpen(open === c.label ? null : c.label)}
            />
          ))}
        </ul>
      </div>
    </div>
  );
}

const STOP = new Set("this that with from have were been which their there about would could should page document documents".split(" "));

// Words and numbers from the sentences that cite source n; used to point at the lines of the
// passage the answer most likely came from (useful in long table passages).
function termsFor(answer: string, n: number): { numbers: string[]; words: string[] } {
  // Models put markers after the full stop ("... 7500 INR. [1]"); move them inside first.
  const moved = answer.replace(/([.!?])((?:\s*\[\d+\])+)/g, "$2$1");
  const sentences = moved.split(/(?<=[.!?])\s+/).filter((s) => s.includes(`[${n}]`));
  const text = sentences.join(" ").replace(/\[\d+\]/g, " ");
  const numbers = [...new Set(text.match(/\d[\d,.]*\d|\d/g) ?? [])].map((x) => x.replace(/[,.]$/, "")).filter((x) => x.replace(/\D/g, "").length >= 2);
  const words = [...new Set((text.toLowerCase().match(/\p{L}{4,}/gu) ?? []).filter((w) => !STOP.has(w)))];
  return { numbers, words };
}

function highlightLine(line: string, t: { numbers: string[]; words: string[] }): boolean {
  const l = line.toLowerCase();
  const digits = line.replace(/,/g, "");
  const nums = t.numbers.filter((x) => digits.includes(x.replace(/,/g, ""))).length;
  const words = t.words.filter((w) => l.includes(w)).length;
  return nums >= 1 && (words >= 1 || t.words.length === 0) || words >= 3;
}

function Source({
  c,
  terms,
  open,
  onToggle,
}: {
  c: Citation;
  terms: { numbers: string[]; words: string[] };
  open: boolean;
  onToggle: () => void;
}) {
  const pages = c.page_start === null ? "" : c.page_start === c.page_end ? `page ${c.page_start}` : `pages ${c.page_start}–${c.page_end}`;
  return (
    <li className={`rounded-lg border ${open ? "border-indigo-300 bg-indigo-50/40" : "border-gray-100"}`}>
      <button onClick={onToggle} className="flex w-full items-center gap-2 px-2 py-1.5 text-left text-xs">
        <span className="rounded bg-indigo-100 px-1.5 font-semibold text-indigo-700">{c.label}</span>
        <span className="truncate font-medium text-gray-800">{c.doc_title}</span>
        <span className="shrink-0 text-gray-500">
          v{c.version}
          {pages && ` · ${pages}`}
        </span>
        {c.outdated && <span className="shrink-0 rounded bg-gray-200 px-1 text-gray-700">old version</span>}
        {c.suspicious && <span className="shrink-0 rounded bg-amber-100 px-1 text-amber-800">instruction-like text</span>}
        <span className="ml-auto text-gray-400">{open ? "Hide" : "Show"}</span>
      </button>
      {open && (
        <pre className="whitespace-pre-wrap break-words border-t border-gray-100 px-3 py-2 font-sans text-xs text-gray-700">
          {c.excerpt.split("\n").map((line, i) => (
            <span key={i} className={highlightLine(line, terms) ? "rounded bg-yellow-200/70" : undefined}>
              {line}
              {"\n"}
            </span>
          ))}
        </pre>
      )}
    </li>
  );
}
