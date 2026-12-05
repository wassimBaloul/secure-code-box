"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useState } from "react";
import {
  ApiError,
  api,
  type Detail,
  type EngineResult,
  type Meta,
  type SecurityEvent,
  type Summary,
} from "@/lib/client";
import Login from "./Login";
import ResultPanel from "./ResultPanel";
import StatusBadge from "./StatusBadge";

const CodeEditor = dynamic(() => import("./CodeEditor"), { ssr: false });

const ENGINE_LABELS = { mock: "Factice (test)", sandbox: "Sandbox Linux", microvm: "MicroVM Firecracker" };
type Engine = keyof typeof ENGINE_LABELS;

const SAMPLE = `print("Hello SecureCodeBox")

# Le moteur factice n'exécute rien. Pour simuler un comportement :
#   # mock:sleep=4000    # mock:fail    # mock:flood
`;

const pending = (status?: Summary["status"]) => status === "queued" || status === "running";

export default function Workspace() {
  const [auth, setAuth] = useState<"checking" | "out" | "in">("checking");
  const [meta, setMeta] = useState<Meta>();
  const [code, setCode] = useState(SAMPLE);
  const [engine, setEngine] = useState<Engine>("mock");
  const [profile, setProfile] = useState("python-restricted");
  const [selected, setSelected] = useState<string>();
  const [job, setJob] = useState<Detail>();
  const [result, setResult] = useState<EngineResult>();
  const [history, setHistory] = useState<Summary[]>([]);
  const [events, setEvents] = useState<SecurityEvent[]>([]);
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);

  const fail = useCallback((error: unknown) => {
    if (error instanceof ApiError && error.status === 401) setAuth("out");
    else setMessage((error as Error).message);
  }, []);

  const connect = useCallback(async () => {
    try {
      setMeta(await api<Meta>("/meta"));
      setAuth("in");
      setMessage("");
    } catch (error) {
      setAuth("out");
      if (!(error instanceof ApiError && error.status === 401)) setMessage((error as Error).message);
    }
  }, []);

  useEffect(() => void connect(), [connect]);

  // Polls the lists and the selected execution; faster while it is not finished.
  const active = pending(job?.status) || history.some((e) => pending(e.status));
  useEffect(() => {
    if (auth !== "in") return;
    let stale = false;
    async function refresh() {
      try {
        const [list, security] = await Promise.all([
          api<{ executions: Summary[] }>("/executions"),
          api<{ events: SecurityEvent[] }>("/security/events"),
        ]);
        const current = selected ? await api<Detail>(`/executions/${selected}`) : undefined;
        // A cancellation made while still queued ends without any result.
        const output =
          current && !pending(current.status)
            ? await api<EngineResult>(`/executions/${selected}/results`).catch(() => undefined)
            : undefined;
        if (stale) return;
        setHistory(list.executions);
        setEvents(security.events);
        setJob(current);
        setResult(output);
      } catch (error) {
        if (!stale) fail(error);
      }
    }
    void refresh();
    const timer = setInterval(refresh, active ? 700 : 4000);
    return () => {
      stale = true;
      clearInterval(timer);
    };
  }, [auth, selected, active, fail]);

  async function run() {
    setSending(true);
    setMessage("");
    try {
      const created = await api<Summary>("/executions", {
        method: "POST",
        body: { language: "python", engine, profile, sourceCode: code },
      });
      setJob(undefined);
      setResult(undefined);
      setSelected(created.id);
      setHistory((h) => [created, ...h]);
    } catch (error) {
      fail(error);
    } finally {
      setSending(false);
    }
  }

  async function cancel() {
    try {
      await api(`/executions/${selected}/cancel`, { method: "POST" });
    } catch (error) {
      fail(error);
    }
  }

  async function logout() {
    await api("/session", { method: "DELETE" }).catch(() => {});
    setAuth("out");
  }

  if (auth === "checking") return <main className="login muted">Chargement…</main>;
  if (auth === "out") {
    return (
      <>
        <Login onSuccess={connect} />
        {message && <p className="error center">{message}</p>}
      </>
    );
  }

  const limits = meta?.profiles.find((p) => p.name === profile);

  return (
    <main>
      <header>
        <h1>SecureCodeBox</h1>
        <button onClick={logout}>Se déconnecter</button>
      </header>

      <div className="columns">
        <section className="card">
          <h2>Code Python</h2>
          <CodeEditor value={code} onChange={setCode} />
          <div className="controls">
            <label>
              Moteur
              <select value={engine} onChange={(e) => setEngine(e.target.value as Engine)}>
                {(Object.keys(ENGINE_LABELS) as Engine[]).map((name) => (
                  <option key={name} value={name} disabled={!meta?.engines.includes(name)}>
                    {ENGINE_LABELS[name]}
                    {meta?.engines.includes(name) ? "" : " (bientôt)"}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Profil
              <select value={profile} onChange={(e) => setProfile(e.target.value)}>
                {meta?.profiles.map((p) => <option key={p.name}>{p.name}</option>)}
              </select>
            </label>
            <button className="primary" onClick={run} disabled={sending || !code}>Exécuter</button>
            {pending(job?.status) && <button onClick={cancel}>Annuler</button>}
          </div>
          {limits && (
            <p className="muted">
              Limites imposées par le serveur : {limits.timeoutMs / 1000} s, {limits.memoryMb} Mo,{" "}
              {limits.cpus} CPU, {limits.maxProcesses} processus, sortie {limits.maxOutputBytes / 1024} Ko.
            </p>
          )}
          {message && <p className="error" role="alert">{message}</p>}
        </section>

        <ResultPanel job={job} result={result} />
      </div>

      <section className="card">
        <h2>Historique</h2>
        {history.length === 0 ? (
          <p className="muted">Aucune exécution.</p>
        ) : (
          <div className="scroll">
            <table>
              <thead><tr><th>Identifiant</th><th>Moteur</th><th>Statut</th><th>Date</th></tr></thead>
              <tbody>
                {history.map((e) => (
                  <tr key={e.id} className={e.id === selected ? "selected" : ""}>
                    <td><button className="link" onClick={() => setSelected(e.id)}>{e.id.slice(0, 8)}</button></td>
                    <td>{ENGINE_LABELS[e.engine]}</td>
                    <td><StatusBadge status={e.status} /></td>
                    <td>{new Date(e.createdAt).toLocaleString("fr-FR")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card">
        <h2>Événements de sécurité</h2>
        {events.length === 0 ? (
          <p className="muted">Aucun événement.</p>
        ) : (
          <div className="scroll">
            <table>
              <thead><tr><th>Gravité</th><th>Type</th><th>Détail</th><th>Exécution</th></tr></thead>
              <tbody>
                {events.map((e) => (
                  <tr key={e.id}>
                    <td className={`severity ${e.severity}`}>{e.severity}</td>
                    <td>{e.eventType}</td>
                    <td>{e.details}</td>
                    <td><button className="link" onClick={() => setSelected(e.executionId)}>{e.executionId.slice(0, 8)}</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  );
}
