"use client";

import { useState } from "react";
import { api } from "@/lib/api";

export default function AuthForm({ onSignedIn }: { onSignedIn: (email: string) => void }) {
  const [mode, setMode] = useState<"login" | "signup">("signup");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const r = await api.post<{ email: string }>(`/auth/${mode}`, { email, password });
      onSignedIn(r.email);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center px-4">
      <div className="w-full max-w-sm">
        <h1 className="text-2xl font-semibold tracking-tight">DocChat</h1>
        <p className="mt-1 text-sm text-gray-600">
          Upload your documents and ask questions in plain language. Every answer shows where it came from, and if your
          documents don&apos;t say, DocChat tells you so.
        </p>
        <form onSubmit={submit} className="mt-6 space-y-3 rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
          <div className="flex gap-1 rounded-lg bg-gray-100 p-1 text-sm">
            {(["signup", "login"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => { setMode(m); setError(""); }}
                className={`flex-1 rounded-md py-1.5 ${mode === m ? "bg-white font-medium shadow-sm" : "text-gray-600"}`}
              >
                {m === "signup" ? "Create account" : "Sign in"}
              </button>
            ))}
          </div>
          <label className="block text-sm">
            <span className="text-gray-700">Email</span>
            <input
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 outline-none focus:border-indigo-500"
            />
          </label>
          <label className="block text-sm">
            <span className="text-gray-700">Password</span>
            <input
              type="password"
              required
              minLength={8}
              autoComplete={mode === "signup" ? "new-password" : "current-password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 outline-none focus:border-indigo-500"
            />
            {mode === "signup" && <span className="mt-1 block text-xs text-gray-500">At least 8 characters.</span>}
          </label>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <button
            disabled={busy}
            className="w-full rounded-lg bg-indigo-600 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-60"
          >
            {busy ? "Please wait…" : mode === "signup" ? "Create account" : "Sign in"}
          </button>
        </form>
        <p className="mt-4 text-xs text-gray-500">
          Your documents are visible only to you. Deleting a document removes its file, its text and every answer based on it.
        </p>
      </div>
    </main>
  );
}
