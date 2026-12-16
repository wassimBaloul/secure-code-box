import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, lstatSync, type Stats } from "node:fs";
import { chmod, lstat, mkdir, readFile, readlink, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  BoundedOutput,
  type EngineResult,
  type Execution,
  type ExecutionEngine,
  type FinalStatus,
  type Profile,
} from "@securecodebox/shared";

export interface SandboxOptions {
  nsjailPath: string;
  /** Directory holding one sub-directory per execution. */
  workRoot: string;
  seccompPolicy: string;
  /** Python interpreter inside the jail (a path of the host, mounted read-only). */
  pythonPath?: string;
  /**
   * Directory used as the root of the jail (the same image as the MicroVM, so both engines run
   * the same Python). When absent, the read-only view of the host system is used instead.
   */
  chrootDir?: string;
  /** GNU time: measures the CPU time and the peak memory of the program. Optional. */
  timePath?: string;
  /** Enforce memory, process and CPU limits with cgroups v2. Always true in production. */
  cgroups: boolean;
}

/** User and group of the jailed program (nobody). */
const JAIL_ID = 65534;
const ID_PATTERN = /^[0-9a-f-]{36}$/;
const SYSTEM_DIRS = ["/usr", "/lib", "/lib64", "/bin", "/sbin"];

/**
 * Inside the jail, root is mapped to an unprivileged user. A directory owned by another
 * user and closed to "others" (such as a home folder, mode 750) cannot be crossed, so
 * the working directory must not live under one. Returns the first such ancestor.
 */
export function findBlockedAncestor(
  path: string,
  stat: (p: string) => Pick<Stats, "uid" | "mode"> | undefined = (p) => {
    try {
      return lstatSync(p);
    } catch {
      return undefined;
    }
  },
): string | undefined {
  for (let dir = dirname(path); ; dir = dirname(dir)) {
    const info = stat(dir);
    if (info && info.uid !== 0 && (info.mode & 0o001) === 0) return dir;
    if (dirname(dir) === dir) return undefined;
  }
}

/** Read-only view of the system. Symbolic links, such as /lib -> usr/lib, are recreated. */
export async function systemMounts(): Promise<string[]> {
  const args: string[] = [];
  for (const dir of SYSTEM_DIRS) {
    const info = await lstat(dir).catch(() => undefined);
    if (!info) continue;
    if (info.isSymbolicLink()) args.push("-s", `${await readlink(dir)}:${dir}`);
    else args.push("-R", dir);
  }
  return args;
}

/** Pure function: builds the nsjail command line. Nothing here comes from the client. */
export function buildArgs(
  profile: Profile,
  options: SandboxOptions,
  paths: { sourceDir: string; logFile: string },
  mounts: string[],
): string[] {
  const args = [
    "-Mo",
    "--log", paths.logFile,
    "--user", String(JAIL_ID),
    "--group", String(JAIL_ID),
    "--hostname", "sandbox",
    "--time_limit", String(Math.ceil(profile.timeoutMs / 1000)),
    "--rlimit_cpu", String(Math.ceil(profile.timeoutMs / 1000) + 1),
    "--rlimit_fsize", String(profile.maxTmpMb),
    "--rlimit_nofile", "64",
    "--rlimit_core", "0",
    "--disable_proc",
    "--cwd", "/tmp",
    // The network namespace is new and empty: nsjail does not disable it.
    ...(options.chrootDir ? ["--chroot", options.chrootDir] : mounts),
    "-R", `${paths.sourceDir}:/work`,
    "-R", "/dev/null",
    "-R", "/dev/urandom",
    "-m", `none:/tmp:tmpfs:size=${profile.maxTmpMb * 1024 * 1024}`,
    "--seccomp_policy", options.seccompPolicy,
    "-E", "PATH=/usr/bin:/bin",
    "-E", "LANG=C.UTF-8",
    "-E", "PYTHONDONTWRITEBYTECODE=1",
  ];
  if (options.cgroups) {
    args.push(
      "--use_cgroupv2",
      "--cgroupv2_mount", "/sys/fs/cgroup",
      "--cgroup_mem_max", String(profile.memoryMb * 1024 * 1024),
      "--cgroup_mem_swap_max", "0",
      "--cgroup_pids_max", String(profile.maxProcesses),
      "--cgroup_cpu_ms_per_sec", String(profile.cpus * 1000),
    );
  }
  args.push("--", options.pythonPath ?? (options.chrootDir ? "/usr/local/bin/python3" : "/usr/bin/python3"), "-I", "-B", "/work/main.py");
  return args;
}

interface Outcome {
  exitCode: number | null;
  signal: string | null;
  limitReached: boolean;
}

/** Reads the exit information that nsjail writes in its own log, outside the jail. */
export function parseLog(log: string): Outcome {
  const exit = /exited with status: (\d+)/.exec(log);
  const signal = /terminated with signal: (\w+)/.exec(log);
  return {
    exitCode: exit ? Number(exit[1]) : null,
    signal: signal?.[1] ?? null,
    limitReached: /run time >= time limit/.test(log),
  };
}

/** Last line of the GNU time report: "<user s> <system s> <peak KB>". */
export function parseUsage(report: string): { cpuMs: number; peakMemoryKb: number } | undefined {
  const last = report.trim().split("\n").at(-1) ?? "";
  const match = /^(\d+(?:\.\d+)?) (\d+(?:\.\d+)?) (\d+)$/.exec(last);
  if (!match) return undefined;
  return {
    cpuMs: Math.round((Number(match[1]) + Number(match[2])) * 1000),
    peakMemoryKb: Number(match[3]),
  };
}

export class SandboxEngine implements ExecutionEngine {
  readonly name = "sandbox" as const;
  private readonly running = new Map<string, ChildProcess>();
  private mounts?: string[];
  private python?: string;

  constructor(private readonly options: SandboxOptions) {}

  private paths(id: string) {
    if (!ID_PATTERN.test(id)) throw new Error("Invalid execution id");
    return {
      sourceDir: join(this.options.workRoot, id),
      logFile: join(this.options.workRoot, `${id}.log`),
      metricsFile: join(this.options.workRoot, `${id}.time`),
    };
  }

  private kill(id: string): void {
    const child = this.running.get(id);
    if (child?.pid) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // already gone
      }
    }
  }

  async execute(job: Execution, profile: Profile, signal: AbortSignal): Promise<EngineResult> {
    const paths = this.paths(job.id);
    if (!this.options.chrootDir) {
      this.mounts ??= await systemMounts();
      // /etc is not visible in the jail, so symbolic links such as /etc/alternatives are resolved here.
      this.python ??= await realpath(this.options.pythonPath ?? "/usr/bin/python3");
    }
    await mkdir(paths.sourceDir, { recursive: true, mode: 0o755 });
    await chmod(paths.sourceDir, 0o755);
    await writeFile(join(paths.sourceDir, "main.py"), job.sourceCode, { mode: 0o644 });

    const jailArgs = buildArgs(
      profile,
      { ...this.options, pythonPath: this.python ?? this.options.pythonPath },
      paths,
      this.mounts ?? [],
    );
    const measure = Boolean(this.options.timePath && existsSync(this.options.timePath));
    // GNU time runs nsjail and reports the CPU time and peak memory of what nsjail waited for.
    const command = measure ? this.options.timePath! : this.options.nsjailPath;
    const args = measure
      ? ["-o", paths.metricsFile, "-f", "%U %S %M", this.options.nsjailPath, ...jailArgs]
      : jailArgs;
    const stdout = new BoundedOutput(profile.maxOutputBytes);
    const stderr = new BoundedOutput(profile.maxOutputBytes);
    const started = Date.now();
    // detached: nsjail leads its own process group, so the whole group can be killed.
    const child = spawn(command, args, {
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.running.set(job.id, child);
    const onAbort = () => this.kill(job.id);
    signal.addEventListener("abort", onAbort, { once: true });

    child.stdout.on("data", (chunk: Buffer) => {
      stdout.push(chunk);
      if (stdout.truncated) this.kill(job.id);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr.push(chunk);
      if (stderr.truncated) this.kill(job.id);
    });

    const closed = await new Promise<{ code: number | null; error?: Error }>((resolve) => {
      child.once("error", (error) => resolve({ code: null, error }));
      child.once("close", (code) => resolve({ code }));
    });
    signal.removeEventListener("abort", onAbort);
    this.running.delete(job.id);
    if (closed.error) throw closed.error;

    const durationMs = Date.now() - started;
    const log = await readFile(paths.logFile, "utf8").catch(() => "");
    const outcome = parseLog(log);
    const usage = measure ? parseUsage(await readFile(paths.metricsFile, "utf8").catch(() => "")) : undefined;
    const startupErrors = log.split("\n").filter((l) => /^\[(E|F)\]/.test(l));
    if (startupErrors.length > 0 && outcome.signal === null && outcome.exitCode !== 0) {
      // Host details stay in the orchestrator log, never in the user-visible result.
      console.error(`nsjail problem on ${job.id}:\n${startupErrors.join("\n")}`);
    }
    const truncated = stdout.truncated || stderr.truncated;
    const notes: string[] = [];
    let status: FinalStatus;

    if (truncated) {
      status = "failed";
      notes.push("Output limit exceeded");
    } else if (outcome.limitReached || durationMs >= profile.timeoutMs + 500) {
      status = "timeout";
      notes.push("Time limit exceeded");
    } else if (outcome.signal === "SIGSYS") {
      status = "failed";
      notes.push("Blocked by the seccomp policy (forbidden system call)");
    } else if (outcome.signal === "SIGKILL" && this.options.cgroups) {
      // Without a time-out or output flood, a SIGKILL comes from the cgroup out-of-memory killer.
      status = "memory_exceeded";
      notes.push("Memory limit exceeded");
    } else if (outcome.exitCode === 0) {
      status = "completed";
    } else {
      status = "failed";
      if (outcome.signal) notes.push(`Terminated by ${outcome.signal}`);
      else if (startupErrors.length > 0) notes.push("The sandbox could not run the program (see the orchestrator log)");
    }

    return {
      status,
      stdout: stdout.toString(),
      stderr: stderr.toString() + notes.map((n) => `\n[sandbox] ${n}\n`).join(""),
      exitCode: outcome.exitCode,
      durationMs,
      startupMs: null,
      cpuMs: usage?.cpuMs ?? null,
      peakMemoryKb: usage?.peakMemoryKb ?? null,
      truncated,
    };
  }

  /** Idempotent. Kills what is still running and removes the working files. */
  async destroy(executionId: string): Promise<void> {
    if (!ID_PATTERN.test(executionId)) return;
    const paths = this.paths(executionId);
    this.kill(executionId);
    await rm(paths.sourceDir, { recursive: true, force: true });
    await rm(paths.logFile, { force: true });
    await rm(paths.metricsFile, { force: true });
  }
}
