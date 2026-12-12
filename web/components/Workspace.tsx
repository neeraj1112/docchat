"use client";

import { useCallback, useEffect, useState } from "react";
import { api, type Doc } from "@/lib/api";
import DocumentList from "./DocumentList";
import Chat from "./Chat";
import Modal from "./Modal";

export default function Workspace({ email, onSignedOut }: { email: string; onSignedOut: () => void }) {
  const [docs, setDocs] = useState<Doc[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [historyVersion, setHistoryVersion] = useState(0);
  const [showDeleteAccount, setShowDeleteAccount] = useState(false);

  const applyDocs = useCallback((list: Doc[]) => {
    setDocs(list);
    setSelected((s) => s.filter((id) => list.some((d) => d.id === id)));
  }, []);

  const loadDocs = useCallback(
    () => api.get<{ documents: Doc[] }>("/documents").then((r) => applyDocs(r.documents)),
    [applyDocs],
  );

  useEffect(() => {
    let alive = true;
    api
      .get<{ documents: Doc[] }>("/documents")
      .then((r) => { if (alive) applyDocs(r.documents); })
      .catch(() => {});
    return () => { alive = false; };
  }, [applyDocs]);

  // Poll while something is being processed.
  const processing = docs.some((d) => d.status === "processing");
  useEffect(() => {
    if (!processing) return;
    const t = setInterval(() => loadDocs().catch(() => {}), 2000);
    return () => clearInterval(t);
  }, [processing, loadDocs]);

  async function signOut() {
    await api.post("/auth/logout").catch(() => {});
    onSignedOut();
  }

  return (
    <div className="flex h-screen flex-col">
      <header className="flex items-center justify-between border-b border-gray-200 bg-white px-5 py-3">
        <div>
          <span className="text-lg font-semibold tracking-tight">DocChat</span>
          <span className="ml-3 hidden text-sm text-gray-500 sm:inline">Answers only from your documents, with sources.</span>
        </div>
        <div className="flex items-center gap-3 text-sm">
          <span className="hidden text-gray-600 sm:inline">{email}</span>
          <button onClick={() => setShowDeleteAccount(true)} className="text-gray-500 hover:text-red-600">
            Delete account
          </button>
          <button onClick={signOut} className="rounded-lg border border-gray-300 px-3 py-1 hover:bg-gray-50">
            Sign out
          </button>
        </div>
      </header>
      <div className="flex min-h-0 flex-1">
        <DocumentList
          docs={docs}
          selected={selected}
          onSelect={setSelected}
          onChanged={async (opts) => {
            await loadDocs();
            // A delete can remove answers from the chat history, so reload it.
            if (opts?.historyChanged) setHistoryVersion((v) => v + 1);
          }}
        />
        <Chat docs={docs} selected={selected} onClearSelection={() => setSelected([])} historyVersion={historyVersion} />
      </div>
      {showDeleteAccount && <DeleteAccount onClose={() => setShowDeleteAccount(false)} onDeleted={onSignedOut} />}
    </div>
  );
}

function DeleteAccount({ onClose, onDeleted }: { onClose: () => void; onDeleted: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <Modal title="Delete your account?" onClose={onClose}>
      <p>This permanently deletes your account, every document and file you uploaded, and your whole chat history.</p>
      <form
        className="mt-3 space-y-3"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError("");
          try {
            await api.del("/auth/account", { password });
            onDeleted();
          } catch (err) {
            setError((err as Error).message);
            setBusy(false);
          }
        }}
      >
        <input
          type="password"
          required
          placeholder="Your password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className="w-full rounded-lg border border-gray-300 px-3 py-2 outline-none focus:border-red-500"
        />
        {error && <p className="text-red-600">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-lg border border-gray-300 px-3 py-1.5">
            Cancel
          </button>
          <button disabled={busy} className="rounded-lg bg-red-600 px-3 py-1.5 font-medium text-white disabled:opacity-60">
            Delete everything
          </button>
        </div>
      </form>
    </Modal>
  );
}
