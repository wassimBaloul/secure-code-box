// Benchmark: the same programs on each engine, N runs each, engines interleaved.
//   sudo env "PATH=$PATH" SCB_ENGINES=sandbox,microvm npm run benchmark -w apps/orchestrator
// Env: SCB_BENCH_RUNS (default 30), SCB_BENCH_WARMUP (default 3).
// Writes docs/results/benchmark.csv (raw), benchmark.md (summary) and SVG charts.
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { cpus, release, tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import { getProfile, loadConfig, type ExecutionEngine } from "@securecodebox/shared";
import { createEngines } from "../src/engines";

const RUNS = Number(process.env.SCB_BENCH_RUNS ?? 30);
const WARMUP = Number(process.env.SCB_BENCH_WARMUP ?? 3);

interface BenchCase {
  id: string;
  title: string;
  code: string;
}

// Every program stays well inside the profile (5 s, 128 MB, 16 MB /tmp).
const CASES: BenchCase[] = [
  { id: "hello", title: "Startup: print one line", code: 'print("hello")' },
  {
    id: "cpu",
    title: "CPU: integer loop (3M iterations)",
    code: "t = 0\nfor i in range(3_000_000):\n    t += i * i\nprint(t)",
  },
  {
    id: "io",
    title: "I/O: write and read 8 MB in /tmp",
    code:
      "import os\nblock = os.urandom(1024 * 1024)\n" +
      "with open('/tmp/bench.bin', 'wb') as f:\n    for _ in range(8):\n        f.write(block)\n" +
      "n = 0\nwith open('/tmp/bench.bin', 'rb') as f:\n    while chunk := f.read(1024 * 1024):\n        n += len(chunk)\nprint(n)",
  },
  {
    id: "memory",
    title: "Memory: allocate and touch 64 MB",
    code: "b = bytearray(64 * 1024 * 1024)\nfor i in range(0, len(b), 4096):\n    b[i] = 1\nprint(len(b))",
  },
];

const config = loadConfig();
config.engines = config.engines.filter((e) => e !== "mock");
if (config.engines.length === 0) {
  console.error("Set SCB_ENGINES to sandbox, microvm or both.");
  process.exit(1);
}
config.workDir = mkdtempSync(join(tmpdir(), "scb-bench-"));
const profile = getProfile("python-restricted")!;
const engines = (await createEngines(config)) as Record<string, ExecutionEngine>;
const names = Object.keys(engines);

interface Sample {
  engine: string;
  caseId: string;
  run: number;
  status: string;
  wallMs: number;
  reportedMs: number;
  startupMs: number | null;
  cpuMs: number | null;
  peakMemoryKb: number | null;
}

async function once(engine: ExecutionEngine, code: string) {
  const id = randomUUID();
  const t0 = performance.now();
  try {
    const result = await engine.execute({ id, sourceCode: code } as never, profile, new AbortController().signal);
    return { result, wallMs: performance.now() - t0 };
  } finally {
    await engine.destroy(id);
  }
}

const samples: Sample[] = [];
for (const c of CASES) {
  for (let i = -WARMUP; i < RUNS; i++) {
    for (const name of names) {
      const { result, wallMs } = await once(engines[name]!, c.code);
      if (i < 0) continue; // warm-up, discarded
      samples.push({
        engine: name,
        caseId: c.id,
        run: i + 1,
        status: result.status,
        wallMs,
        reportedMs: result.durationMs,
        startupMs: result.startupMs ?? null,
        cpuMs: result.cpuMs ?? null,
        peakMemoryKb: result.peakMemoryKb ?? null,
      });
    }
    if (i >= 0 && (i + 1) % 10 === 0) console.log(`${c.id}: ${i + 1}/${RUNS}`);
  }
}

// ---- statistics ----
const sorted = (v: number[]) => [...v].sort((a, b) => a - b);
const quantile = (v: number[], q: number) => {
  const s = sorted(v);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  return s[lo]! + (s[Math.min(lo + 1, s.length - 1)]! - s[lo]!) * (pos - lo);
};
const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
const stdev = (v: number[]) => {
  const m = mean(v);
  return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(v.length - 1, 1));
};
interface Stat {
  n: number;
  median: number;
  p95: number;
  min: number;
  max: number;
  mean: number;
  stdev: number;
}
function stat(values: number[]): Stat | null {
  if (values.length === 0) return null;
  return {
    n: values.length,
    median: quantile(values, 0.5),
    p95: quantile(values, 0.95),
    min: Math.min(...values),
    max: Math.max(...values),
    mean: mean(values),
    stdev: stdev(values),
  };
}
const pick = (engine: string, caseId: string, f: (s: Sample) => number | null) =>
  samples.filter((s) => s.engine === engine && s.caseId === caseId && s.status === "completed").map(f).filter((v): v is number => v !== null);
const failures = (engine: string, caseId: string) =>
  samples.filter((s) => s.engine === engine && s.caseId === caseId && s.status !== "completed").length;

// Program time = what the engine reports minus startup (the MicroVM includes boot in its duration).
const programMs = (s: Sample) => Math.max(s.reportedMs - (s.startupMs ?? 0), 0);
const metrics: Array<[string, string, (s: Sample) => number | null]> = [
  ["Total wall time (ms)", "ms", (s) => s.wallMs],
  ["Startup (ms)", "ms", (s) => s.startupMs],
  ["Program time (ms)", "ms", programMs],
  ["CPU time (ms)", "ms", (s) => s.cpuMs],
  ["Peak memory (KB)", "KB", (s) => s.peakMemoryKb],
];

// ---- output ----
const outDir = join(process.cwd(), "..", "..", "docs", "results");
mkdirSync(outDir, { recursive: true });

const csv = ["engine,case,run,status,wall_ms,reported_ms,startup_ms,cpu_ms,peak_memory_kb"];
for (const s of samples) {
  csv.push([s.engine, s.caseId, s.run, s.status, s.wallMs.toFixed(1), s.reportedMs, s.startupMs ?? "", s.cpuMs ?? "", s.peakMemoryKb ?? ""].join(","));
}
writeFileSync(join(outDir, "benchmark.csv"), csv.join("\n") + "\n");

const cmd = (c: string, a: string[]) => {
  const o = spawnSync(c, a, { encoding: "utf8" });
  return `${o.stdout ?? ""}`.trim().split("\n")[0] ?? "";
};
const virt = cmd("systemd-detect-virt", []) || "unknown";
const fmt = (v: number) => (v >= 100 ? v.toFixed(0) : v.toFixed(1));

let md = "# Benchmark results\n\n";
md += `- Date: ${new Date().toISOString()}\n- Kernel: ${release()}\n- CPU: ${cpus()[0]?.model ?? "?"} x${cpus().length}, ${(totalmem() / 2 ** 30).toFixed(1)} GB RAM\n`;
md += `- Virtualization of this machine (systemd-detect-virt): ${virt}${virt === "none" ? " (bare metal)" : " (virtualized: if this is a VM, the MicroVM runs nested and its startup is inflated)"}\n`;
md += `- Engines: ${names.join(", ")}; same guest-image Python in both\n- Profile: ${profile.timeoutMs} ms, ${profile.memoryMb} MB, ${profile.maxProcesses} processes\n`;
md += `- Method: ${RUNS} measured runs per case and engine after ${WARMUP} discarded warm-up runs; engines interleaved run by run to cancel drift; each run is a fresh environment destroyed afterwards\n\n`;

for (const c of CASES) {
  md += `## ${c.title}\n\n\`\`\`python\n${c.code}\n\`\`\`\n\n`;
  md += "| Metric | Engine | n | Median | P95 | Min | Max | Mean | Std dev |\n|---|---|--:|--:|--:|--:|--:|--:|--:|\n";
  for (const [label, , f] of metrics) {
    for (const name of names) {
      const st = stat(pick(name, c.id, f));
      md += st
        ? `| ${label} | ${name} | ${st.n} | ${fmt(st.median)} | ${fmt(st.p95)} | ${fmt(st.min)} | ${fmt(st.max)} | ${fmt(st.mean)} | ${fmt(st.stdev)} |\n`
        : `| ${label} | ${name} | 0 | n/a | | | | | |\n`;
    }
  }
  const bad = names.map((n) => `${n}: ${failures(n, c.id)}`).join(", ");
  md += `\nNon-completed runs (excluded from statistics): ${bad}\n\n`;
}

// ---- SVG charts (no dependency) ----
const COLORS: Record<string, string> = { sandbox: "#2f7fd1", microvm: "#d9772b" };
function chart(title: string, unit: string, f: (s: Sample) => number | null, file: string) {
  const W = 720, H = 380, L = 70, B = 60, T = 50, R = 20;
  const groups = CASES.map((c) => ({ c, stats: names.map((n) => ({ n, st: stat(pick(n, c.id, f)) })) }));
  const max = Math.max(1, ...groups.flatMap((g) => g.stats.map((x) => x.st?.p95 ?? 0)));
  const y = (v: number) => H - B - ((H - B - T) * v) / max;
  const gw = (W - L - R) / groups.length;
  const bw = Math.min(40, (gw - 20) / names.length);
  let s = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" font-family="sans-serif" font-size="12"><rect width="${W}" height="${H}" fill="white"/>`;
  s += `<text x="${W / 2}" y="26" text-anchor="middle" font-size="15" font-weight="bold">${title}</text>`;
  for (let i = 0; i <= 4; i++) {
    const v = (max * i) / 4;
    s += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="#ddd"/><text x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${fmt(v)}</text>`;
  }
  s += `<text x="16" y="${H / 2}" transform="rotate(-90 16 ${H / 2})" text-anchor="middle">${unit}</text>`;
  groups.forEach((g, gi) => {
    const x0 = L + gi * gw + (gw - bw * names.length) / 2;
    g.stats.forEach(({ n, st }, ni) => {
      if (!st) return;
      const x = x0 + ni * bw;
      s += `<rect x="${x}" y="${y(st.median)}" width="${bw - 4}" height="${H - B - y(st.median)}" fill="${COLORS[n] ?? "#888"}"/>`;
      s += `<line x1="${x + (bw - 4) / 2}" x2="${x + (bw - 4) / 2}" y1="${y(st.min)}" y2="${y(st.p95)}" stroke="#222"/>`;
      s += `<text x="${x + (bw - 4) / 2}" y="${y(st.p95) - 5}" text-anchor="middle" font-size="11">${fmt(st.median)}</text>`;
    });
    s += `<text x="${L + gi * gw + gw / 2}" y="${H - B + 20}" text-anchor="middle">${g.c.id}</text>`;
  });
  names.forEach((n, i) => {
    s += `<rect x="${L + i * 110}" y="${H - 22}" width="12" height="12" fill="${COLORS[n] ?? "#888"}"/><text x="${L + i * 110 + 18}" y="${H - 12}">${n}</text>`;
  });
  s += `<text x="${W - R}" y="${H - 12}" text-anchor="end" font-size="11" fill="#555">bar = median, whisker = min to P95</text></svg>`;
  writeFileSync(join(outDir, file), s);
}
chart("Total time per run (fresh environment)", "ms", (s) => s.wallMs, "benchmark-total.svg");
chart("Program time (startup excluded)", "ms", programMs, "benchmark-program.svg");
chart("Startup time", "ms", (s) => s.startupMs, "benchmark-startup.svg");
chart("Peak memory", "KB", (s) => s.peakMemoryKb, "benchmark-memory.svg");
md += "## Charts\n\n![total](benchmark-total.svg)\n\n![program](benchmark-program.svg)\n\n![startup](benchmark-startup.svg)\n\n![memory](benchmark-memory.svg)\n";
writeFileSync(join(outDir, "benchmark.md"), md);

rmSync(config.workDir, { recursive: true, force: true });
console.log(`Wrote ${samples.length} samples. See docs/results/benchmark.md`);
