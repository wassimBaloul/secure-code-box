// Runs every security case on every enabled engine and writes a report.
//   sudo env "PATH=$PATH" SCB_ENGINES=sandbox,microvm npm run security -w apps/orchestrator
import { spawn, spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { release, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { getProfile, loadConfig, type EngineResult, type ExecutionEngine } from "@securecodebox/shared";
import { createEngines } from "../src/engines";
import { CASES, type Case, type Context } from "./cases";

interface Row {
  id: string;
  engine: string;
  outcome: "pass" | "fail" | "skip";
  reason?: string;
  status?: string;
  durationMs?: number;
  startupMs?: number | null;
  cpuMs?: number | null;
  peakMemoryKb?: number | null;
}

const config = loadConfig();
config.engines = config.engines.filter((e) => e !== "mock");
if (config.engines.length === 0) {
  console.error("Set SCB_ENGINES to sandbox, microvm or both.");
  process.exit(1);
}
config.workDir = mkdtempSync(join(tmpdir(), "scb-security-"));
const profile = { ...getProfile("python-restricted")!, timeoutMs: 3000 };

// Host-side bait: none of it may be reachable from the program.
const bait = mkdtempSync(join(tmpdir(), "scb-bait-"));
const secretPath = join(bait, "secret.txt");
const envToken = `token-${randomBytes(8).toString("hex")}`;
const processMarker = `scb-canary-${randomBytes(6).toString("hex")}`;
writeFileSync(secretPath, envToken);
process.env.SCB_CANARY_SECRET = envToken;
const canary = spawn("bash", ["-c", `exec -a ${processMarker} sleep 600`], { stdio: "ignore" });
const listener = createServer((socket) => socket.end());
await new Promise<void>((done) => listener.listen(0, "127.0.0.1", done));
const loopbackPort = (listener.address() as { port: number }).port;

const alive = (text: string) => spawnSync("pgrep", ["-f", text]).status === 0;
const context: Context = {
  secretPath,
  loopbackPort,
  processMarker,
  envToken,
  maxOutputBytes: profile.maxOutputBytes,
  cgroups: config.cgroups,
  hostProcessAlive: alive,
};

async function run(engine: ExecutionEngine, code: string): Promise<EngineResult> {
  const id = randomUUID();
  try {
    return await engine.execute({ id, sourceCode: code } as never, profile, new AbortController().signal);
  } finally {
    await engine.destroy(id);
  }
}

async function runCase(engine: ExecutionEngine, c: Case): Promise<Row> {
  const base = { id: c.id, engine: engine.name };
  if (c.needsCgroups && engine.name === "sandbox" && !context.cgroups) {
    return { ...base, outcome: "skip", reason: "cgroups disabled" };
  }
  try {
    if (c.before) await run(engine, c.before(context));
    const result = await run(engine, c.code(context));
    const reason = c.verify(result, context);
    return {
      ...base,
      outcome: reason ? "fail" : "pass",
      reason,
      status: result.status,
      durationMs: result.durationMs,
      startupMs: result.startupMs,
      cpuMs: result.cpuMs,
      peakMemoryKb: result.peakMemoryKb,
    };
  } catch (error) {
    return { ...base, outcome: "fail", reason: `engine error: ${(error as Error).message}` };
  }
}

const engines = await createEngines(config);
const rows: Row[] = [];
const versions: Record<string, string> = {};
for (const [name, engine] of Object.entries(engines)) {
  const info = await run(engine, "import sys\nprint(sys.version.split()[0])");
  versions[name] = info.stdout.trim();
  for (const c of CASES) {
    const row = await runCase(engine, c);
    rows.push(row);
    console.log(`${row.outcome.toUpperCase().padEnd(4)} ${name.padEnd(8)} ${c.id} ${c.title}${row.reason ? `\n       -> ${row.reason}` : ""}`);
  }
}

// After the whole run nothing may be left behind.
const leftovers: string[] = [];
for (const text of ["vm.json", "/work/main.py", "sleep 777"]) if (alive(text)) leftovers.push(`process: ${text}`);
for (const file of readdirSync(config.workDir)) {
  const inside = readdirSync(join(config.workDir, file)).length;
  if (file !== "microvm" || inside > 0) leftovers.push(`file: ${file}`);
}

canary.kill();
listener.close();
rmSync(bait, { recursive: true, force: true });
rmSync(config.workDir, { recursive: true, force: true });

// ---- report ----
const names = Object.keys(engines);
const mark = (row?: Row) => (!row ? "" : row.outcome === "pass" ? "✔" : row.outcome === "skip" ? "–" : "✘");
const version = (cmd: string, args: string[]) => {
  const out = spawnSync(cmd, args, { encoding: "utf8" });
  return `${out.stdout ?? ""}${out.stderr ?? ""}`.split("\n")[0] ?? "";
};
const date = new Date().toISOString();
let md = `# Résultats des tests de sécurité\n\n`;
function nsjailVersion(): string {
  const v = version(config.nsjailPath, ["--version"]);
  return !v || /unrecognized|usage/i.test(v) ? `${config.nsjailPath} (le binaire n'expose pas de numéro de version)` : v;
}
md += `- Date : ${date}\n- Noyau : ${release()}\n- nsjail : ${nsjailVersion()}\n`;
md += `- Firecracker : ${version(join(config.firecrackerDir, "firecracker"), ["--version"]) || "non testé"}\n`;
md += `- Python dans chaque moteur : ${names.map((n) => `${n} ${versions[n]}`).join(", ")}\n`;
md += `- Limites du profil (délai raccourci pour la suite, 5000 ms en usage normal) : ${profile.timeoutMs} ms, ${profile.memoryMb} Mo, ${profile.maxProcesses} processus, sortie ${profile.maxOutputBytes} octets\n\n`;
md += `| ID | Catégorie | Test | ${names.join(" | ")} |\n|---|---|---|${names.map(() => ":-:").join("|")}|\n`;
for (const c of CASES) {
  md += `| ${c.id} | ${c.category} | ${c.title} | ${names.map((n) => mark(rows.find((r) => r.id === c.id && r.engine === n))).join(" | ")} |\n`;
}
const count = (n: string, o: Row["outcome"]) => rows.filter((r) => r.engine === n && r.outcome === o).length;
md += `\n**Bilan** : ${names.map((n) => `${n} ${count(n, "pass")}/${CASES.length} réussis, ${count(n, "fail")} échecs, ${count(n, "skip")} ignorés`).join(" ; ")}\n`;
md += `\n**Nettoyage final** : ${leftovers.length === 0 ? "aucun processus ni fichier résiduel" : `⚠ ${leftovers.join(", ")}`}\n`;
const failures = rows.filter((r) => r.outcome === "fail");
if (failures.length > 0) {
  md += `\n## Échecs\n\n${failures.map((r) => `- ${r.id} (${r.engine}) : ${r.reason}`).join("\n")}\n`;
}
md += `\nLégende : ✔ réussi, ✘ échec, – ignoré. Chaque test est décrit dans \`apps/orchestrator/security/cases.ts\`.\n`;

const out = resolve(process.cwd(), "../../docs/results");
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "securite.md"), md);
writeFileSync(join(out, "securite.json"), JSON.stringify({ date, versions, leftovers, rows }, null, 2));
console.log(`\n${names.map((n) => `${n}: ${count(n, "pass")} passed, ${count(n, "fail")} failed, ${count(n, "skip")} skipped`).join(" | ")}`);
console.log(leftovers.length ? `LEFTOVERS: ${leftovers.join(", ")}` : "Cleanup: nothing left behind");
console.log(`Report: docs/results/securite.md`);
process.exit(failures.length > 0 || leftovers.length > 0 ? 1 : 0);
