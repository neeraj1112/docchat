"use client";

import { useState } from "react";
import type { Citation, Message, Related } from "@/lib/api";

const PART_REMOVED = "(Part of the answer was left out because no source supported it.)";
const SUGGESTIONS = ["Summarize this document", "What topics does it cover?"];

function Suggestions({ onAsk, items = SUGGESTIONS }: { onAsk?: (q: string) => void; items?: string[] }) {
  if (!onAsk) return null;
  return (
    <div className="mt-3 flex flex-wrap gap-2">
      {items.map((s) => (
        <button
          key={s}
          onClick={() => onAsk(s)}
          className="rounded-full border border-indigo-200 bg-white px-3 py-1 text-xs text-indigo-700 hover:bg-indigo-50"
        >
          {s}
        </button>
      ))}
    </div>
  );
}

function UnderstoodAs({ text }: { text?: string | null }) {
  if (!text) return null;
  return (
    <p className="mb-2 text-xs text-gray-500">
      Understood as: <span className="italic text-gray-700">{text}</span>
    </p>
  );
}

// The answer is rendered as plain text (React escapes it); [n] markers become buttons that
// open the matching source. Nothing in an answer is ever rendered as a link or an image.
export default function AnswerCard({ message, onAsk }: { message: Message; onAsk?: (q: string) => void }) {
  const [open, setOpen] = useState<number | null>(null);

  if (message.status === "redacted") {
    return <p className="rounded-xl border border-gray-200 bg-gray-50 px-4 py-3 text-sm italic text-gray-500">{message.content}</p>;
  }
  if (message.status === "error") {
    return (
      <div className="rounded-xl border border-gray-200 bg-white px-4 py-3 text-sm text-gray-700 shadow-sm">
        <p>⏳ {message.content}</p>
      </div>
    );
  }
  if (message.status === "info") {
    return (
      <div className="rounded-xl border border-indigo-100 bg-indigo-50/60 px-4 py-3 text-sm text-gray-800">
        <p>👋 {message.content}</p>
        <Suggestions onAsk={onAsk} />
      </div>
    );
  }
  if (message.status === "not_found") {
    return <NotFound message={message} onAsk={onAsk} />;
  }

  const flagged = !!message.flagged || message.citations.some((c) => c.suspicious);
  const outdated = message.citations.some((c) => c.outdated);
  const partRemoved = message.content.includes(PART_REMOVED);
  const parts = message.content.replace(PART_REMOVED, "").trim().split(/(\[\d+\])/g);

  return (
    <div className="rounded-xl border border-gray-200 bg-white px-4 py-3 text-sm shadow-sm">
      <UnderstoodAs text={message.understood_as} />
      {message.overview && (
        <p className="mb-2 inline-block rounded-full bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600">
          Overview from the document&apos;s opening pages
        </p>
      )}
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
      {partRemoved && (
        <p className="mt-2 text-xs italic text-gray-400">
          ⓘ A part of the model&apos;s reply was left out because none of your documents supported it.
        </p>
      )}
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

// "Not found" is a normal outcome, not an error: say so calmly, show the closest passages so the
// user can look for themselves, and offer next steps.
function NotFound({ message, onAsk }: { message: Message; onAsk?: (q: string) => void }) {
  const [openIdx, setOpenIdx] = useState<number | null>(null);
  const related = message.related ?? [];
  return (
    <div className="rounded-xl border border-gray-200 bg-white px-4 py-3 text-sm shadow-sm">
      <UnderstoodAs text={message.understood_as} />
      <div className="flex items-start gap-3">
        <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-slate-100 text-base" aria-hidden>
          🔍
        </span>
        <div>
          <p className="font-medium text-gray-900">Not in your documents</p>
          <p className="mt-0.5 text-gray-600">
            {message.content === "I couldn't find an answer to this in your documents."
              ? "I searched your documents but couldn't find this. I only answer from what you've uploaded, so I won't guess."
              : message.content}
          </p>
        </div>
      </div>
      {related.length > 0 && (
        <div className="mt-3 border-t border-gray-100 pt-2">
          <p className="mb-1 text-xs font-medium uppercase tracking-wide text-gray-500">Closest parts of your documents (not an answer)</p>
          <ul className="space-y-1">
            {related.map((r, i) => (
              <RelatedItem key={i} r={r} open={openIdx === i} onToggle={() => setOpenIdx(openIdx === i ? null : i)} />
            ))}
          </ul>
        </div>
      )}
      <Suggestions onAsk={onAsk} />
    </div>
  );
}

function RelatedItem({ r, open, onToggle }: { r: Related; open: boolean; onToggle: () => void }) {
  const pages = r.page_start === null ? "" : r.page_start === r.page_end ? `page ${r.page_start}` : `pages ${r.page_start}–${r.page_end}`;
  return (
    <li className={`rounded-lg border ${open ? "border-slate-300 bg-slate-50" : "border-gray-100"}`}>
      <button onClick={onToggle} className="flex w-full items-center gap-2 px-2 py-1.5 text-left text-xs">
        <span className="truncate font-medium text-gray-800">{r.doc_title}</span>
        <span className="shrink-0 text-gray-500">{pages}</span>
        <span className="ml-auto text-gray-400">{open ? "Hide" : "Show"}</span>
      </button>
      {open && <p className="border-t border-gray-100 px-3 py-2 text-xs text-gray-700">{r.snippet}</p>}
    </li>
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

type Terms = { numbers: string[]; words: string[] };

// A passage split into table lines and prose sentences; joining the pieces gives the text back exactly.
function segments(excerpt: string): string[] {
  const out: string[] = [];
  excerpt.split("\n").forEach((line, li, lines) => {
    const parts = line.split(/(?<=[.!?])\s+(?=[A-Z0-9"'(“])/);
    parts.forEach((p, i) => out.push(i < parts.length - 1 ? `${p} ` : p));
    if (li < lines.length - 1) out.push("\n");
  });
  return out;
}

// How well a piece of the passage matches the answer sentences that cite it (numbers weigh most).
function score(seg: string, t: Terms): number {
  const l = seg.toLowerCase();
  const digits = seg.replace(/,/g, "");
  const nums = t.numbers.filter((x) => digits.includes(x.replace(/,/g, ""))).length;
  const words = t.words.filter((w) => l.includes(w)).length;
  return nums * 3 + words;
}

// The pieces to highlight: the best match and any close to it (at most three).
function bestPieces(segs: string[], t: Terms): Set<number> {
  // The "Table (page N) after: ..." line is added by the app, not the document: never pick it.
  const scored = segs
    .map((s, i) => ({ i, s: s === "\n" || /^Table \(page \d+\)/.test(s) ? 0 : score(s, t) }))
    .filter((x) => x.s > 0);
  const max = Math.max(0, ...scored.map((x) => x.s));
  if (max < 2) return new Set();
  return new Set(scored.filter((x) => x.s >= max * 0.7).sort((a, b) => b.s - a.s).slice(0, 3).map((x) => x.i));
}

function Source({ c, terms, open, onToggle }: { c: Citation; terms: Terms; open: boolean; onToggle: () => void }) {
  const pages = c.page_start === null ? "" : c.page_start === c.page_end ? `page ${c.page_start}` : `pages ${c.page_start}–${c.page_end}`;
  const segs = segments(c.excerpt);
  const best = bestPieces(segs, terms);
  // Preview: the best-matching piece, or the first real line of the passage.
  const first = [...best].sort((a, b) => a - b)[0];
  const preview = (first !== undefined ? segs[first] : segs.find((s) => s.trim() && !/^Table \(page/.test(s)) ?? "").trim();
  return (
    <li className={`rounded-lg border ${open ? "border-indigo-300 bg-indigo-50/40" : "border-gray-100"}`}>
      <button onClick={onToggle} className="w-full px-2 py-1.5 text-left text-xs">
        <span className="flex items-center gap-2">
          <span className="rounded bg-indigo-100 px-1.5 font-semibold text-indigo-700">{c.label}</span>
          <span className="truncate font-medium text-gray-800">{c.doc_title}</span>
          <span className="shrink-0 text-gray-500">
            v{c.version}
            {pages && ` · ${pages}`}
          </span>
          {c.outdated && <span className="shrink-0 rounded bg-gray-200 px-1 text-gray-700">old version</span>}
          {c.suspicious && <span className="shrink-0 rounded bg-amber-100 px-1 text-amber-800">instruction-like text</span>}
          <span className="ml-auto shrink-0 text-gray-400">{open ? "Hide" : "Show passage"}</span>
        </span>
        {!open && preview && <span className="mt-0.5 block truncate pl-7 italic text-gray-500">“{preview}”</span>}
      </button>
      {open && (
        <pre className="whitespace-pre-wrap break-words border-t border-gray-100 px-3 py-2 font-sans text-xs text-gray-700">
          {segs.map((s, i) => (
            <span key={i} className={best.has(i) ? "rounded bg-yellow-200/80 text-gray-900" : undefined}>
              {s}
            </span>
          ))}
        </pre>
      )}
    </li>
  );
}
