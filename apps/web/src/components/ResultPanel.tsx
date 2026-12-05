"use client";

import type { Detail, EngineResult } from "@/lib/client";
import StatusBadge from "./StatusBadge";

const value = (n: number | null, unit: string) => (n === null ? "—" : `${n} ${unit}`);

export default function ResultPanel({ job, result }: { job?: Detail; result?: EngineResult }) {
  if (!job) {
    return (
      <section className="card">
        <h2>Résultat</h2>
        <p className="muted">Lancez une exécution ou choisissez-en une dans l'historique.</p>
      </section>
    );
  }
  return (
    <section className="card" aria-live="polite">
      <h2>
        Résultat <StatusBadge status={job.status} />
      </h2>
      <p className="muted">
        {job.engine} · {job.id.slice(0, 8)}
      </p>
      {result && (
        <>
          <dl className="metrics">
            <div><dt>Code de sortie</dt><dd>{result.exitCode ?? "—"}</dd></div>
            <div><dt>Durée</dt><dd>{value(result.durationMs, "ms")}</dd></div>
            <div><dt>Démarrage</dt><dd>{value(result.startupMs, "ms")}</dd></div>
            <div><dt>CPU</dt><dd>{value(result.cpuMs, "ms")}</dd></div>
            <div><dt>Mémoire max</dt><dd>{value(result.peakMemoryKb, "Ko")}</dd></div>
          </dl>
          {/* Program output is untrusted: React renders it as text only. */}
          <h3>stdout</h3>
          <pre>{result.stdout || "(vide)"}</pre>
          <h3>stderr</h3>
          <pre className="stderr">{result.stderr || "(vide)"}</pre>
          {result.truncated && <p className="muted">Sortie tronquée à la limite du profil.</p>}
        </>
      )}
    </section>
  );
}
