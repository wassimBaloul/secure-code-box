"use client";

import type { Detail, EngineResult } from "@/lib/client";
const SHORT = { sandbox: "Sandbox", microvm: "MicroVM", mock: "Factice" } as const;
import StatusBadge from "./StatusBadge";

export interface Run {
  job: Detail;
  result?: EngineResult;
}

const ENGINE_COLOR = { sandbox: "var(--sandbox)", microvm: "var(--microvm)", mock: "var(--mock)" } as const;

function Figure({ label, value, unit }: { label: string; value: number | null | undefined; unit: string }) {
  return (
    <div className="figure">
      <dt>{label}</dt>
      <dd>
        {value === null || value === undefined ? "—" : value.toLocaleString("fr-FR")}
        {value !== null && value !== undefined && <small>{unit}</small>}
      </dd>
    </div>
  );
}

/** Startup and program time on a scale shared by every bar shown together. */
function Timing({ run, scaleMs }: { run: Run; scaleMs: number }) {
  const result = run.result!;
  const startup = Math.min(result.startupMs ?? 0, result.durationMs);
  const program = Math.max(result.durationMs - startup, 0);
  const style = { "--color": ENGINE_COLOR[run.job.engine] } as React.CSSProperties;
  return (
    <div className="timing" style={style}>
      <div className="track" role="img" aria-label={`${result.durationMs} ms au total, dont ${startup} ms de démarrage`}>
        {startup > 0 && <div className="seg startup" style={{ width: `${(startup / scaleMs) * 100}%` }} />}
        <div className="seg program" style={{ width: `${(program / scaleMs) * 100}%` }} />
      </div>
      <div className="legend">
        {startup > 0 && <span><i className="startup" />Démarrage {startup.toLocaleString("fr-FR")} ms</span>}
        <span><i />Programme {program.toLocaleString("fr-FR")} ms</span>
      </div>
    </div>
  );
}

function Details({ run, scaleMs }: { run: Run; scaleMs: number }) {
  const { job, result } = run;
  return (
    <>
      <div className="run-head">
        <div className="run-title">
          <span className="engine"><i className={`dot ${job.engine}`} />{SHORT[job.engine]}</span>
          <StatusBadge status={job.status} />
        </div>
        <span className="run-id">{job.id.slice(0, 8)}</span>
      </div>
      {result ? (
        <>
          <dl className="figures">
            <Figure label="Durée totale" value={result.durationMs} unit="ms" />
            <Figure label="Temps CPU" value={result.cpuMs} unit="ms" />
            <Figure label="Mémoire max" value={result.peakMemoryKb === null ? null : Math.round(result.peakMemoryKb / 1024)} unit="Mo" />
          </dl>
          <Timing run={run} scaleMs={scaleMs} />
          {/* Program output is untrusted: React renders it as text only. */}
          <p className="out-label">Sortie standard{result.exitCode !== null && ` · code de sortie ${result.exitCode}`}</p>
          <pre>{result.stdout || "(vide)"}</pre>
          <p className="out-label">Sortie d'erreur</p>
          <pre className="stderr">{result.stderr || "(vide)"}</pre>
          {result.truncated && <p className="out-label">Sortie tronquée à la limite du profil.</p>}
        </>
      ) : (
        <p className="muted" style={{ margin: "16px 0 0" }}>
          {job.status === "queued" || job.status === "running" ? "Exécution en cours…" : "Aucun résultat pour cette exécution."}
        </p>
      )}
    </>
  );
}

function verdict(a: Run, b: Run): string | undefined {
  if (!a.result || !b.result) return undefined;
  const [fast, slow] = a.result.durationMs <= b.result.durationMs ? [a, b] : [b, a];
  const ratio = slow.result!.durationMs / Math.max(fast.result!.durationMs, 1);
  const name = (r: Run) => SHORT[r.job.engine];
  const ms = (n: number) => `${n.toLocaleString("fr-FR")}\u00a0ms`;
  const outcome = a.job.status === b.job.status ? "Même résultat" : "Résultats différents";
  return `${outcome}. ${name(fast)} termine en ${ms(fast.result!.durationMs)}, ${name(slow)} en ${ms(slow.result!.durationMs)} (${ratio.toFixed(1).replace(".", ",")} fois plus long).`;
}

export default function ResultPanel({ runs }: { runs: Run[] }) {
  if (runs.length === 0) {
    return (
      <section className="panel">
        <header><h2>Résultat</h2></header>
        <div className="empty">
          <strong>Aucune exécution sélectionnée</strong>
          Écrivez du code ou choisissez un exemple, puis lancez-le.
        </div>
      </section>
    );
  }
  const scaleMs = Math.max(1, ...runs.map((r) => r.result?.durationMs ?? 0));
  if (runs.length === 1) {
    return (
      <section className="panel" aria-live="polite">
        <header><h2>Résultat</h2></header>
        <div className="body"><Details run={runs[0]!} scaleMs={scaleMs} /></div>
      </section>
    );
  }
  const [a, b] = runs as [Run, Run];
  const text = verdict(a, b);
  return (
    <section className="panel compare" aria-live="polite">
      <header><h2>Comparaison</h2></header>
      {text && <p className="verdict">{text}</p>}
      <div className="sides">
        <div className="side"><Details run={a} scaleMs={scaleMs} /></div>
        <div className="side"><Details run={b} scaleMs={scaleMs} /></div>
      </div>
    </section>
  );
}
