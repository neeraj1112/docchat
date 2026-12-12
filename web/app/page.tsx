"use client";

import { useEffect, useState } from "react";
import { api, ApiError } from "@/lib/api";
import AuthForm from "@/components/AuthForm";
import Workspace from "@/components/Workspace";

export default function Home() {
  const [email, setEmail] = useState<string | null>(null);
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    api
      .get<{ email: string }>("/auth/me")
      .then((r) => setEmail(r.email))
      .catch((e) => {
        if (!(e instanceof ApiError && e.status === 401)) console.error(e);
      })
      .finally(() => setChecked(true));
  }, []);

  if (!checked) return <div className="flex h-screen items-center justify-center text-sm text-gray-500">Loading…</div>;
  if (!email) return <AuthForm onSignedIn={setEmail} />;
  return <Workspace email={email} onSignedOut={() => setEmail(null)} />;
}
