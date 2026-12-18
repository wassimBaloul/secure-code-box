"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ApiError,
  api,
  type Detail,
  type EngineResult,
  type Meta,
  type SecurityEvent,
  type Summary,
} from "@/lib/client";
import { ENGINE_LABELS, type Engine } from "@/lib/engines";
import { SAMPLES } from "@/lib/samples";
import Login from "./Login";
import ResultPanel, { type Run } from "./ResultPanel";
import StatusBadge from "./StatusBadge";

const CodeEditor = dynamic(() => import("./CodeEditor"), { ssr: false });

type Mode = Engine | "compare";
const pending = (status?: Summary["status"]) => status === "queued" || status === "running";
const when = (t: number) => new Date(t).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "medium" });

export default function Workspace() {
  const [auth, setAuth] = useState<"checking" | "out" | "in">("checking");
  const [meta, setMeta] = useState<Meta>();
  const [code, setCode] = useState<string>(SAMPLES[0].code);
  const [mode, setMode] = useState<Mode>("mock");
  const [profile, setProfile] = useState("python-restricted");
  const [selected, setSelected] = useState<string[]>([]);
  const [runs, setRuns] = useState<Record<string, Run>>({});
  const [history, setHistory] = useState<Summary[]>([]);
  const [events, setEvents] = useState<SecurityEvent[]>([]);
  const [tab, setTab] = useState<"history" | "events">("history");
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);

  const enabled = meta?.engines ?? [];
  const canCompare = enabled.includes("sandbox") && enabled.includes("microvm");

  const fail = useCallback((error: unknown) => {
    if (error instanceof ApiError && error.status === 401) setAuth("out");
    else setMessage((error as Error).message);
  }, []);

  const connect = useCallback(async () => {
    try {
      const loaded = await api<Meta>("/meta");
      setMeta(loaded);
      setMode((current) => {
        const wanted = loaded.engines.includes(current as never) ? current : undefined;
        return wanted ?? (loaded.engines.find((e) => e !== "mock") as Engine | undefined) ?? (loaded.engines[0] as Engine) ?? "mock";
      });
      setAuth("in");
      setMessage("");
    } catch (error) {
      setAuth("out");
      if (!(error instanceof ApiError && error.status === 401)) setMessage((error as Error).message);
    }
  }, []);
  useEffect(() => void connect(), [connect]);

  const shown = useMemo(() => selected.map((id) => runs[id]).filter((r): r is Run => Boolean(r)), [selected, runs]);
  const active = shown.some((r) => pending(r.job.status)) || history.some((e) => pending(e.status));

  // Polls the lists and the selected executions; faster while one is not finished.
  useEffect(() => {
    if (auth !== "in") return;
    let stale = false;
    async function refresh() {
      try {
        const [list, security] = await Promise.all([
          api<{ executions: Summary[] }>("/executions"),
          api<{ events: SecurityEvent[] }>("/security/events"),
        ]);
        const loaded = await Promise.all(
          selected.map(async (id): Promise<[string, Run]> => {
            const job = await api<Detail>(`/executions/${id}`);
            // A cancellation made while still queued ends without any result.
            const result = pending(job.status)
              ? undefined
              : await api<EngineResult>(`/executions/${id}/results`).catch(() => undefined);
            return [id, { job, result }];
          }),
        );
        if (stale) return;
        setHistory(list.executions);
        setEvents(security.events);
        setRuns((previous) => ({ ...previous, ...Object.fromEntries(loaded) }));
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

  const run = useCallback(async () => {
    if (sending || !code) return;
    setSending(true);
    setMessage("");
    try {
      const engines: Engine[] = mode === "compare" ? ["sandbox", "microvm"] : [mode];
      const created = await Promise.all(
        engines.map((engine) =>
          api<Summary>("/executions", { method: "POST", body: { language: "python", engine, profile, sourceCode: code } }),
        ),
      );
      setSelected(created.map((c) => c.id));
      setHistory((h) => [...created.reverse(), ...h]);
    } catch (error) {
      fail(error);
    } finally {
      setSending(false);
    }
  }, [sending, code, mode, profile, fail]);

  // Ctrl+Enter (or Cmd+Enter) runs the program from anywhere on the page.
  useEffect(() => {
    if (auth !== "in") return;
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
        event.preventDefault();
        void run();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [auth, run]);

  async function cancel() {
    try {
      await Promise.all(shown.filter((r) => pending(r.job.status)).map((r) => api(`/executions/${r.job.id}/cancel`, { method: "POST" })));
    } catch (error) {
      fail(error);
    }
  }

  async function logout() {
    await api("/session", { method: "DELETE" }).catch(() => {});
    setRuns({});
    setSelected([]);
    setAuth("out");
  }

  if (auth === "checking") return <main className="empty" style={{ minHeight: "100vh", display: "grid", placeItems: "center" }}>Chargement…</main>;
  if (auth === "out") return <Login onSuccess={connect} />;

  const limits = meta?.profiles.find((p) => p.name === profile);
  const modes: Array<{ id: Mode; label: string; disabled: boolean }> = [
    { id: "sandbox" as const, label: "Sandbox", disabled: !enabled.includes("sandbox") },
    { id: "microvm" as const, label: "MicroVM", disabled: !enabled.includes("microvm") },
    { id: "compare" as const, label: "Comparer", disabled: !canCompare },
    ...(enabled.includes("mock") ? [{ id: "mock" as const, label: ENGINE_LABELS.mock, disabled: false }] : []),
  ];

  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand">
          <h1>SecureCodeBox</h1>
          <span>Sandbox Linux et MicroVM, même code, mêmes limites</span>
        </div>
        <div className="user">
          <span>Connecté : <b>{meta?.user}</b></span>
          <button className="btn quiet" onClick={logout}>Se déconnecter</button>
        </div>
      </header>

      <div className="stack">
        <div className="workbench">
          <section className="panel">
            <header>
              <h2>Code Python</h2>
              <div className="segmented" role="group" aria-label="Moteur d'exécution">
                {modes.map((m) => (
                  <button key={m.id} aria-pressed={mode === m.id} disabled={m.disabled} onClick={() => setMode(m.id)}>
                    {m.id === "compare" ? (
                      <><i className="dot sandbox" /><i className="dot microvm" /></>
                    ) : (
                      <i className={`dot ${m.id}`} />
                    )}
                    {m.label}
                  </button>
                ))}
              </div>
            </header>
            <div className="samples">
              <span>Exemples</span>
              {SAMPLES.map((s) => (
                <button key={s.label} className="chip" onClick={() => setCode(s.code)}>{s.label}</button>
              ))}
            </div>
            <div className="editor-frame"><CodeEditor value={code} onChange={setCode} /></div>
            <div className="toolbar">
              <label className="muted" style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
                Profil
                <select value={profile} onChange={(e) => setProfile(e.target.value)}>
                  {meta?.profiles.map((p) => <option key={p.name}>{p.name}</option>)}
                </select>
              </label>
              <span className="grow" />
              {shown.some((r) => pending(r.job.status)) && <button className="btn" onClick={cancel}>Annuler</button>}
              <button className="btn run" onClick={run} disabled={sending || !code}>
                {mode === "compare" ? "Exécuter sur les deux" : "Exécuter"}
                <span className="kbd">Ctrl ↵</span>
              </button>
            </div>
            {limits && (
              <p className="limits">
                Limites fixées par le serveur : <b>{limits.timeoutMs / 1000} s</b>, <b>{limits.memoryMb} Mo</b>, <b>{limits.cpus} CPU</b>,{" "}
                <b>{limits.maxProcesses} processus</b>, sortie <b>{limits.maxOutputBytes / 1024} Ko</b>.
              </p>
            )}
            {message && <p className="error" role="alert">{message}</p>}
          </section>

          <ResultPanel runs={shown} />
        </div>

        <section className="panel">
          <header>
            <div className="tabs" role="tablist">
              <button role="tab" aria-selected={tab === "history"} onClick={() => setTab("history")}>Historique ({history.length})</button>
              <button role="tab" aria-selected={tab === "events"} onClick={() => setTab("events")}>Événements de sécurité ({events.length})</button>
            </div>
          </header>
          {tab === "history" ? (
            history.length === 0 ? (
              <div className="empty"><strong>Aucune exécution pour l'instant</strong>Vos exécutions apparaîtront ici.</div>
            ) : (
              <div className="scroll">
                <table>
                  <thead><tr><th>Identifiant</th><th>Moteur</th><th>Statut</th><th>Date</th></tr></thead>
                  <tbody>
                    {history.map((e) => (
                      <tr key={e.id} className={selected.includes(e.id) ? "selected" : ""}>
                        <td><button className="link" onClick={() => setSelected([e.id])}>{e.id.slice(0, 8)}</button></td>
                        <td><span className="engine"><i className={`dot ${e.engine}`} />{ENGINE_LABELS[e.engine]}</span></td>
                        <td><StatusBadge status={e.status} /></td>
                        <td className="num">{when(e.createdAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          ) : events.length === 0 ? (
            <div className="empty"><strong>Aucun événement de sécurité</strong>Un dépassement de temps ou de mémoire en créera un.</div>
          ) : (
            <div className="scroll">
              <table>
                <thead><tr><th>Gravité</th><th>Type</th><th>Détail</th><th>Exécution</th></tr></thead>
                <tbody>
                  {events.map((e) => (
                    <tr key={e.id}>
                      <td className={`sev ${e.severity}`}>{e.severity}</td>
                      <td>{e.eventType}</td>
                      <td className="wrap">{e.details}</td>
                      <td><button className="link" onClick={() => { setSelected([e.executionId]); }}>{e.executionId.slice(0, 8)}</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
