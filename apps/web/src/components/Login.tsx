"use client";

import { useState, type FormEvent } from "react";
import { api } from "@/lib/client";

export default function Login({ onSuccess }: { onSuccess: () => void }) {
  const [key, setKey] = useState("");
  const [message, setMessage] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    try {
      await api("/session", { method: "POST", body: { key } });
      onSuccess();
    } catch (error) {
      setMessage((error as Error).message);
    }
  }

  return (
    <main className="login">
      <form className="card" onSubmit={submit}>
        <h1>SecureCodeBox</h1>
        <label htmlFor="key">Clé d'accès (SCB_API_KEY du fichier .env)</label>
        <input id="key" type="password" value={key} onChange={(e) => setKey(e.target.value)} autoFocus />
        <button className="primary" disabled={!key}>Se connecter</button>
        {message && <p className="error" role="alert">{message}</p>}
      </form>
    </main>
  );
}
