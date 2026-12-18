"use client";

import { useState, type FormEvent } from "react";
import { api } from "@/lib/client";

export default function Login({ onSuccess }: { onSuccess: () => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      await api("/session", { method: "POST", body: { username, password } });
      onSuccess();
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="signin">
      <section className="story">
        <h1>Du code inconnu, une frontière claire.</h1>
        <p>
          SecureCodeBox exécute du code Python non fiable dans un sandbox Linux ou dans une MicroVM,
          avec les mêmes limites et les mêmes tests, pour comparer ce que chaque frontière protège.
        </p>
        <div className="boundary">
          <div>
            <strong><i className="dot sandbox" /> Sandbox Linux</strong>
            <span>Namespaces, seccomp et cgroups sur le noyau de l'hôte.</span>
          </div>
          <div>
            <strong><i className="dot microvm" /> MicroVM</strong>
            <span>Une machine virtuelle Firecracker avec son propre noyau.</span>
          </div>
        </div>
      </section>
      <form onSubmit={submit}>
        <h2>Connexion</h2>
        <label className="field">
          Nom d'utilisateur
          <input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoFocus />
        </label>
        <label className="field">
          Mot de passe
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
        </label>
        <button className="btn run" disabled={busy || !username || !password}>Se connecter</button>
        {message && <p className="error" role="alert">{message}</p>}
      </form>
    </main>
  );
}
