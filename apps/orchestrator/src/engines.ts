import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { getProfile, type Config } from "@securecodebox/shared";
import { MicroVmEngine } from "./microvm-engine";
import { MockEngine } from "./mock-engine";
import type { Engines } from "./runner";
import { SandboxEngine, findBlockedAncestor, type SandboxOptions } from "./sandbox-engine";

export const SECCOMP_POLICY = fileURLToPath(
  new URL("../../../engines/nsjail/seccomp.policy", import.meta.url),
);

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

/** Runs a trivial program to check that a jail configuration really works. */
async function probe(options: SandboxOptions): Promise<string | undefined> {
  const engine = new SandboxEngine(options);
  const id = "00000000-0000-0000-0000-000000000000";
  const profile = { ...getProfile("python-restricted")!, timeoutMs: 5000 };
  try {
    const result = await engine.execute(
      { id, sourceCode: "import sys\nprint(sys.version.split()[0])" } as never,
      profile,
      new AbortController().signal,
    );
    return result.status === "completed" ? result.stdout.trim() : undefined;
  } finally {
    await engine.destroy(id);
  }
}

/** Builds the engines that the configuration enables. Exits with a clear message if one cannot work. */
export async function createEngines(config: Config): Promise<Engines> {
  const engines: Engines = {};
  if (config.engines.includes("mock")) engines.mock = new MockEngine();

  if (config.engines.includes("sandbox")) {
    if (process.getuid?.() !== 0) fail('Engine "sandbox" requires root: sudo env "PATH=$PATH" npm run orchestrator');
    const blocked = findBlockedAncestor(config.workDir);
    if (blocked) {
      fail(
        `SCB_WORK_DIR (${config.workDir}) is inside ${blocked}, which the jail cannot cross.\n` +
          "Use a folder such as /var/tmp/securecodebox (or remove SCB_WORK_DIR from .env).",
      );
    }
    const base: SandboxOptions = {
      nsjailPath: config.nsjailPath,
      workRoot: config.workDir,
      seccompPolicy: SECCOMP_POLICY,
      pythonPath: config.pythonPath,
      cgroups: config.cgroups,
      timePath: config.timePath,
    };
    let options = base;
    if (existsSync(config.sandboxRootfs)) {
      const withImage = { ...base, chrootDir: config.sandboxRootfs, pythonPath: undefined };
      const version = await probe(withImage).catch(() => undefined);
      if (version) {
        console.log(`Sandbox userland: guest image, Python ${version} (same as the MicroVM).`);
        options = withImage;
      } else {
        console.warn("WARNING: the guest image does not work as a jail root, using the host system instead.");
      }
    }
    if (!options.chrootDir) {
      const version = await probe(options).catch(() => undefined);
      console.log(`Sandbox userland: host system, Python ${version ?? "unknown"}.`);
    }
    if (!existsSync(config.timePath)) console.warn("WARNING: GNU time is missing, no CPU or memory metrics (sudo apt install time).");
    if (!config.cgroups) console.warn("WARNING: cgroup limits are disabled (development only).");
    engines.sandbox = new SandboxEngine(options);
  }

  if (config.engines.includes("microvm")) {
    const paths = {
      firecrackerPath: join(config.firecrackerDir, "firecracker"),
      kernelPath: join(config.firecrackerDir, "vmlinux"),
      rootfsPath: join(config.firecrackerDir, "rootfs.ext4"),
    };
    const missing = Object.values(paths).filter((p) => !existsSync(p));
    if (missing.length > 0 || process.getuid?.() !== 0) {
      fail(
        `Engine "microvm" needs root and these files: ${missing.join(", ") || "(all present)"}.\n` +
          "Prepare them with: bash engines/firecracker/setup.sh",
      );
    }
    engines.microvm = new MicroVmEngine({ ...paths, workRoot: join(config.workDir, "microvm") });
  }
  return engines;
}
