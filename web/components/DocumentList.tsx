"use client";

import { useRef, useState } from "react";
import { api, type Doc } from "@/lib/api";
import Modal from "./Modal";

const ACCEPT = ".pdf,.docx,.txt,.md";
const MAX_MB = 25;

type Pending =
  | { kind: "duplicate"; file: File; existing: Doc }
  | { kind: "version"; file: File; doc: Doc }
  | { kind: "delete"; doc: Doc }
  | null;

export default function DocumentList({
  docs,
  selected,
  onSelect,
  onChanged,
}: {
  docs: Doc[];
  selected: string[];
  onSelect: (ids: string[]) => void;
  onChanged: (opts?: { historyChanged?: boolean }) => Promise<void>;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const versionInput = useRef<HTMLInputElement>(null);
  const [versionTarget, setVersionTarget] = useState<Doc | null>(null);
  const [pending, setPending] = useState<Pending>(null);
  // Files whose name matches an existing document wait here until the user decides, one at a time.
  const [duplicates, setDuplicates] = useState<{ file: File; existing: Doc }[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);

  const tooBig = (f: File) => f.size > MAX_MB * 1024 * 1024;

  async function upload(file: File, versionOf?: Doc) {
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      await api.post(versionOf ? `/documents/${versionOf.id}/versions` : "/documents", fd);
      // A new version marks earlier answers as "old version", so the chat history is reloaded too.
      await onChanged({ historyChanged: !!versionOf });
    } catch (e) {
      setErrors((list) => [...list, `${file.name}: ${(e as Error).message}`]);
    } finally {
      setBusy(false);
    }
  }

  async function pick(list: FileList | null) {
    const files = Array.from(list ?? []);
    if (!files.length) return;
    setErrors([]);
    const fresh: File[] = [];
    const dupes: { file: File; existing: Doc }[] = [];
    for (const file of files) {
      if (tooBig(file)) {
        setErrors((l) => [...l, `${file.name}: files can be at most ${MAX_MB} MB.`]);
        continue;
      }
      const name = file.name.toLowerCase();
      const existing = docs.find((d) => d.title.toLowerCase() === name || d.filename.toLowerCase() === name);
      if (existing) dupes.push({ file, existing });
      else fresh.push(file);
    }
    setDuplicates((q) => [...q, ...dupes]);
    for (const f of fresh) await upload(f); // one after another: the server processes them in order anyway
  }

  // The first waiting duplicate is shown as a dialog; resolving it shows the next one.
  const currentDup = pending === null && duplicates.length ? duplicates[0] : null;
  const resolveDup = (action: "replace" | "both" | "skip") => {
    const d = duplicates[0];
    setDuplicates((q) => q.slice(1));
    if (action === "replace") void upload(d.file, d.existing);
    if (action === "both") void upload(d.file);
  };

  async function remove(doc: Doc) {
    setPending(null);
    setErrors([]);
    try {
      await api.del(`/documents/${doc.id}`);
      await onChanged({ historyChanged: true });
    } catch (e) {
      setErrors([(e as Error).message]);
    }
  }

  const toggle = (id: string) => onSelect(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);

  return (
    <aside className="flex w-80 shrink-0 flex-col border-r border-gray-200 bg-white">
      <div className="p-4">
        <div
          onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => { e.preventDefault(); setDragging(false); void pick(e.dataTransfer.files); }}
          className={`rounded-xl border-2 border-dashed p-4 text-center text-sm ${dragging ? "border-indigo-500 bg-indigo-50" : "border-gray-300"}`}
        >
          <button
            disabled={busy}
            onClick={() => fileInput.current?.click()}
            className="rounded-lg bg-indigo-600 px-3 py-1.5 font-medium text-white hover:bg-indigo-700 disabled:opacity-60"
          >
            {busy ? "Uploading…" : "Upload documents"}
          </button>
          <p className="mt-2 text-xs text-gray-500">or drop files here. PDF, Word (.docx), .txt or .md, up to {MAX_MB} MB each.</p>
          <input
            ref={fileInput}
            type="file"
            accept={ACCEPT}
            multiple
            hidden
            onChange={(e) => { const l = e.target.files; void pick(l).finally(() => { e.target.value = ""; }); }}
          />
          <input
            ref={versionInput}
            type="file"
            accept={ACCEPT}
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (!f || !versionTarget) return;
              setErrors([]);
              if (tooBig(f)) setErrors([`${f.name}: files can be at most ${MAX_MB} MB.`]);
              else setPending({ kind: "version", file: f, doc: versionTarget });
            }}
          />
        </div>
        {errors.length > 0 && (
          <ul className="mt-2 space-y-0.5 text-xs text-red-600">
            {errors.map((e) => <li key={e}>{e}</li>)}
          </ul>
        )}
      </div>

      <div className="flex items-center justify-between px-4 pb-2 text-xs font-medium uppercase tracking-wide text-gray-500">
        <span>Your documents ({docs.length})</span>
        {selected.length > 0 && (
          <button onClick={() => onSelect([])} className="normal-case text-indigo-600">
            Ask all
          </button>
        )}
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {docs.length === 0 && <li className="px-2 py-6 text-center text-sm text-gray-500">No documents yet.</li>}
        {docs.map((d) => (
          <li key={d.id} className="group rounded-lg px-2 py-2 hover:bg-gray-50">
            <div className="flex items-start gap-2">
              <input
                type="checkbox"
                title="Ask only the selected documents"
                checked={selected.includes(d.id)}
                disabled={d.status !== "ready"}
                onChange={() => toggle(d.id)}
                className="mt-1 accent-indigo-600"
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium" title={d.title}>{d.title}</p>
                <p className="text-xs text-gray-500">
                  v{d.version}
                  {d.filename !== d.title && <> · {d.filename}</>}
                  {d.page_count ? <> · {d.page_count} pages</> : null}
                  {" · "}
                  <Status doc={d} />
                </p>
                {d.status === "failed" && d.error && (
                  <p className="mt-1 text-xs text-red-600">{d.error} Use “Upload new version” to try again.</p>
                )}
                {d.status === "ready" && d.warnings?.length > 0 && (
                  <ul className="mt-1 space-y-0.5 text-xs text-amber-700">
                    {d.warnings.map((w) => <li key={w}>⚠ {w}</li>)}
                  </ul>
                )}
                <div className="mt-1 flex gap-3 text-xs">
                  <button
                    onClick={() => { setVersionTarget(d); versionInput.current?.click(); }}
                    className="text-indigo-600 hover:underline"
                  >
                    Upload new version
                  </button>
                  <button onClick={() => setPending({ kind: "delete", doc: d })} className="text-gray-500 hover:text-red-600">
                    Delete
                  </button>
                </div>
              </div>
            </div>
          </li>
        ))}
      </ul>

      {currentDup && (
        <Modal title={`“${currentDup.existing.title}” is already uploaded`} onClose={() => resolveDup("skip")}>
          <p>
            Upload <b>{currentDup.file.name}</b> as <b>version {currentDup.existing.version + 1}</b>? The current version will be
            deleted and will no longer be used for answers.
          </p>
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <button onClick={() => resolveDup("skip")} className="rounded-lg border border-gray-300 px-3 py-1.5">Skip this file</button>
            <button onClick={() => resolveDup("both")} className="rounded-lg border border-gray-300 px-3 py-1.5">Keep both</button>
            <button onClick={() => resolveDup("replace")} className="rounded-lg bg-indigo-600 px-3 py-1.5 font-medium text-white">
              Replace with new version
            </button>
          </div>
        </Modal>
      )}
      {pending?.kind === "version" && (
        <Modal title={`Replace “${pending.doc.title}”?`} onClose={() => setPending(null)}>
          <p>
            <b>{pending.file.name}</b> becomes <b>version {pending.doc.version + 1}</b>. Version {pending.doc.version} is deleted right
            away and will no longer be used for answers, even while the new file is being processed.
          </p>
          <div className="mt-4 flex justify-end gap-2">
            <button onClick={() => setPending(null)} className="rounded-lg border border-gray-300 px-3 py-1.5">Cancel</button>
            <button
              onClick={() => { const p = pending; setPending(null); void upload(p.file, p.doc); }}
              className="rounded-lg bg-indigo-600 px-3 py-1.5 font-medium text-white"
            >
              Replace
            </button>
          </div>
        </Modal>
      )}
      {pending?.kind === "delete" && (
        <Modal title={`Delete “${pending.doc.title}”?`} onClose={() => setPending(null)}>
          <p>The file, all of its versions, its text and every chat answer based on it will be removed. This cannot be undone.</p>
          <div className="mt-4 flex justify-end gap-2">
            <button onClick={() => setPending(null)} className="rounded-lg border border-gray-300 px-3 py-1.5">Cancel</button>
            <button onClick={() => void remove(pending.doc)} className="rounded-lg bg-red-600 px-3 py-1.5 font-medium text-white">
              Delete
            </button>
          </div>
        </Modal>
      )}
    </aside>
  );
}

function Status({ doc }: { doc: Doc }) {
  if (doc.status === "processing") {
    return <span className="text-indigo-600">processing… {doc.progress ? `${doc.progress}%` : ""}</span>;
  }
  if (doc.status === "failed") return <span className="text-red-600">failed</span>;
  return <span className="text-green-700">ready</span>;
}
