import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { ENGINES, type EngineName } from "./types";

function findRoot(from: string): string {
  let dir = from;
  for (;;) {
    const manifest = join(dir, "package.json");
    if (existsSync(manifest) && JSON.parse(readFileSync(manifest, "utf8")).workspaces) return dir;
    const parent = dirname(dir);
    if (parent === dir) return from;
    dir = parent;
  }
}

/**
 * Loads the .env file at the repository root, so that the API and the
 * orchestrator share one configuration and one database. Variables already
 * set in the environment take precedence.
 */
export interface Config {
  dbPath: string;
  /** Account created on the first start when no user exists yet. */
  adminUser: string;
  adminPassword: string;
  engines: EngineName[];
  workDir: string;
  nsjailPath: string;
  pythonPath: string;
  /** Directory holding firecracker, vmlinux and rootfs.ext4 (see engines/firecracker/setup.sh). */
  firecrackerDir: string;
  /** Root of the jail, extracted from the guest image by setup.sh (same Python as the MicroVM). */
  sandboxRootfs: string;
  timePath: string;
  /** Set SCB_NSJAIL_CGROUPS=0 only for development on a host without cgroups v2. */
  cgroups: boolean;
}

export function loadConfig(): Config {
  const root = findRoot(process.cwd());
  const envFile = join(root, ".env");
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  return {
    dbPath:
      process.env.SCB_DB_PATH === ":memory:"
        ? ":memory:"
        : resolve(root, process.env.SCB_DB_PATH || "data/securecodebox.db"),
    adminUser: process.env.SCB_ADMIN_USER || "admin",
    adminPassword: process.env.SCB_ADMIN_PASSWORD || "password123",
    engines: (process.env.SCB_ENGINES || "mock")
      .split(",")
      .map((e) => e.trim())
      .filter((e): e is EngineName => (ENGINES as readonly string[]).includes(e)),
    workDir: resolve(root, process.env.SCB_WORK_DIR || "/var/tmp/securecodebox"),
    nsjailPath: process.env.SCB_NSJAIL_PATH || "nsjail",
    pythonPath: process.env.SCB_PYTHON_PATH || "/usr/bin/python3",
    sandboxRootfs: resolve(root, process.env.SCB_SANDBOX_ROOTFS || "/var/lib/securecodebox/rootfs"),
    timePath: process.env.SCB_TIME_PATH || "/usr/bin/time",
    firecrackerDir: resolve(root, process.env.SCB_FC_DIR || "data/firecracker"),
    cgroups: process.env.SCB_NSJAIL_CGROUPS !== "0",
  };
}
