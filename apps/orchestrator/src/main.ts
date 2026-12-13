import { chownSync, existsSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Store, loadConfig } from "@securecodebox/shared";
import { MockEngine } from "./mock-engine";
import { MicroVmEngine } from "./microvm-engine";
import { processNext, recover, type Engines } from "./runner";
import { SandboxEngine, findBlockedAncestor } from "./sandbox-engine";

// One orchestrator per database: recovery assumes no other instance is running.
const config = loadConfig();
const store = new Store(config.dbPath);

// The sandbox needs root (namespaces, cgroups) while the web server does not.
// Give the database back to the user who ran sudo so that the web server can keep using it.
const owner = Number(process.env.SUDO_UID);
if (process.getuid?.() === 0 && owner > 0) {
  const group = Number(process.env.SUDO_GID) || owner;
  for (const suffix of ["", "-wal", "-shm"]) {
    if (existsSync(config.dbPath + suffix)) chownSync(config.dbPath + suffix, owner, group);
  }
  chownSync(config.dbPath.replace(/[^/]+$/, ""), owner, group);
}

const engines: Engines = {};
if (config.engines.includes("mock")) engines.mock = new MockEngine();
if (config.engines.includes("sandbox")) {
  if (process.getuid?.() !== 0) {
    console.error('Engine "sandbox" requires root: sudo env "PATH=$PATH" npm run orchestrator');
    process.exit(1);
  }
  const blocked = findBlockedAncestor(config.workDir);
  if (blocked) {
    console.error(
      `SCB_WORK_DIR (${config.workDir}) is inside ${blocked}, which the jail cannot cross.\n` +
        "Use a folder such as /var/tmp/securecodebox (or remove SCB_WORK_DIR from .env).",
    );
    process.exit(1);
  }
  engines.sandbox = new SandboxEngine({
    nsjailPath: config.nsjailPath,
    pythonPath: config.pythonPath,
    workRoot: config.workDir,
    seccompPolicy: fileURLToPath(new URL("../../../engines/nsjail/seccomp.policy", import.meta.url)),
    cgroups: config.cgroups,
  });
  if (!config.cgroups) console.warn("WARNING: cgroup limits are disabled (development only).");
}

if (config.engines.includes("microvm")) {
  const paths = {
    firecrackerPath: join(config.firecrackerDir, "firecracker"),
    kernelPath: join(config.firecrackerDir, "vmlinux"),
    rootfsPath: join(config.firecrackerDir, "rootfs.ext4"),
  };
  const missing = Object.values(paths).filter((p) => !existsSync(p));
  if (missing.length > 0 || process.getuid?.() !== 0) {
    console.error(
      `Engine "microvm" needs root and these files: ${missing.join(", ") || "(all present)"}.\n` +
        "Prepare them with: bash engines/firecracker/setup.sh",
    );
    process.exit(1);
  }
  engines.microvm = new MicroVmEngine({ ...paths, workRoot: join(config.workDir, "microvm") });
}

const shutdown = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => shutdown.abort());
}

const recovered = await recover(store, engines);
console.log(
  `Orchestrator ready. Engines: ${Object.keys(engines).join(", ")}. Interrupted jobs: ${recovered}.`,
);

while (!shutdown.signal.aborted) {
  try {
    if (!(await processNext(store, engines, { shutdown: shutdown.signal }))) await sleep(250);
  } catch (error) {
    console.error("Orchestrator error:", error);
    await sleep(1000);
  }
}
store.close();
console.log("Orchestrator stopped.");
