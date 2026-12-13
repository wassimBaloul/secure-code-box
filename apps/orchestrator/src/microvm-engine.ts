import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type EngineResult,
  type Execution,
  type ExecutionEngine,
  type FinalStatus,
  type Profile,
} from "@securecodebox/shared";

export interface MicroVmOptions {
  firecrackerPath: string;
  kernelPath: string;
  rootfsPath: string;
  /** Directory holding one sub-directory per execution. */
  workRoot: string;
}

/** Memory given to the guest kernel, the agent and the Python interpreter, on top of the profile. */
export const GUEST_OVERHEAD_MB = 64;
/** Time allowed to boot the guest. It is not charged to the program. */
export const BOOT_BUDGET_MS = 15_000;
const ID_PATTERN = /^[0-9a-f-]{36}$/;
const SECTOR = 512;

/** The second virtual disk: a one-line header followed by the source code, padded to a sector. */
export function encodeCodeDrive(sourceCode: string, profile: Profile): Buffer {
  const code = Buffer.from(sourceCode, "utf8");
  const header = Buffer.from(
    `SCB1 ${code.length} ${profile.timeoutMs} ${profile.maxOutputBytes} ${profile.maxProcesses}\n`,
  );
  const body = Buffer.concat([header, code]);
  return Buffer.concat([body, Buffer.alloc(Math.ceil(body.length / SECTOR) * SECTOR - body.length)]);
}

/** Pure function: the machine description. Nothing here comes from the client. */
export function buildVmConfig(
  profile: Profile,
  options: MicroVmOptions,
  codeDrivePath: string,
): object {
  return {
    "boot-source": {
      kernel_image_path: options.kernelPath,
      boot_args: "console=ttyS0 reboot=k panic=1 pci=off quiet loglevel=0 init=/init",
    },
    drives: [
      { drive_id: "rootfs", path_on_host: options.rootfsPath, is_root_device: true, is_read_only: true },
      { drive_id: "code", path_on_host: codeDrivePath, is_root_device: false, is_read_only: true },
    ],
    "machine-config": {
      vcpu_count: profile.cpus,
      mem_size_mib: profile.memoryMb + GUEST_OVERHEAD_MB,
      smt: false,
    },
    // No network interface is declared: the guest has no network at all.
  };
}

export interface GuestResult {
  exit: number | null;
  signal: number | null;
  timedOut: boolean;
  truncated: boolean;
  oom: boolean;
  stdout: string;
  stderr: string;
  cpuMs: number;
  peakKb: number;
  runMs: number;
}

/** Understands the lines printed by the guest agent on the serial console. */
export class SerialParser {
  private pending = "";
  private data: string[] = [];
  private dataBytes = 0;
  ready = false;
  ended = false;
  failed = false;
  overflow = false;

  constructor(private readonly maxPayloadBytes: number) {}

  push(chunk: Buffer): void {
    this.pending += chunk.toString("latin1");
    if (this.pending.length > this.maxPayloadBytes + 4096) {
      this.overflow = true;
      this.pending = "";
      return;
    }
    let newline: number;
    while ((newline = this.pending.indexOf("\n")) >= 0) {
      this.line(this.pending.slice(0, newline).replace(/\r$/, ""));
      this.pending = this.pending.slice(newline + 1);
    }
  }

  private line(line: string): void {
    if (this.ended) return; // only the first result counts
    if (line === "SCB-READY") this.ready = true;
    else if (line === "SCB-END") this.ended = true;
    else if (line.startsWith("SCB-ERROR")) this.failed = true;
    else if (line.startsWith("SCB-DATA ")) {
      this.dataBytes += line.length;
      if (this.dataBytes > this.maxPayloadBytes) this.overflow = true;
      else this.data.push(line.slice(9));
    }
  }

  result(): GuestResult | undefined {
    if (!this.ended || this.overflow) return undefined;
    try {
      return JSON.parse(Buffer.from(this.data.join(""), "base64").toString("utf8"));
    } catch {
      return undefined;
    }
  }
}

export class MicroVmEngine implements ExecutionEngine {
  readonly name = "microvm" as const;
  readonly extraTimeMs = BOOT_BUDGET_MS;
  private readonly running = new Map<string, ChildProcess>();

  constructor(private readonly options: MicroVmOptions) {}

  private dir(id: string): string {
    if (!ID_PATTERN.test(id)) throw new Error("Invalid execution id");
    return join(this.options.workRoot, id);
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
    const dir = this.dir(job.id);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const codeDrive = join(dir, "code.img");
    const config = join(dir, "vm.json");
    await writeFile(codeDrive, encodeCodeDrive(job.sourceCode, profile));
    await writeFile(config, JSON.stringify(buildVmConfig(profile, this.options, codeDrive)));

    // Base64 makes the payload a third larger; two streams share the cap.
    const parser = new SerialParser(Math.ceil(profile.maxOutputBytes * 2 * 1.4) + 8192);
    const started = Date.now();
    let readyAt: number | undefined;
    let stderrTail = "";
    // detached: the VMM leads its own process group, so the whole group can be killed.
    const vm = spawn(this.options.firecrackerPath, ["--no-api", "--config-file", config], {
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.running.set(job.id, vm);
    const onAbort = () => this.kill(job.id);
    signal.addEventListener("abort", onAbort, { once: true });

    let guardFired = false;
    const guard = setTimeout(() => {
      guardFired = true;
      this.kill(job.id);
    }, BOOT_BUDGET_MS + profile.timeoutMs + 2000);

    vm.stdout.on("data", (chunk: Buffer) => {
      parser.push(chunk);
      if (parser.ready && readyAt === undefined) readyAt = Date.now();
      // The result has arrived: the machine is no longer needed, no clean shutdown required.
      if (parser.ended || parser.overflow) this.kill(job.id);
    });
    vm.stderr.on("data", (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString("utf8")).slice(-2000);
    });

    const closed = await new Promise<Error | undefined>((resolve) => {
      vm.once("error", resolve);
      vm.once("close", () => resolve(undefined));
    });
    clearTimeout(guard);
    signal.removeEventListener("abort", onAbort);
    this.running.delete(job.id);
    if (closed) throw closed;

    const durationMs = Date.now() - started;
    const startupMs = readyAt === undefined ? null : readyAt - started;
    const guest = parser.result();

    if (!guest) {
      // The VMM log may contain host paths: it is logged, never returned to the user.
      console.error(`MicroVM ${job.id} gave no result. ${stderrTail.trim()}`);
      const timedOut = guardFired && parser.ready;
      return {
        status: timedOut ? "timeout" : "failed",
        stdout: "",
        stderr: timedOut ? "[microvm] Time limit exceeded\n" : "[microvm] The virtual machine gave no result\n",
        exitCode: null,
        durationMs,
        startupMs,
        cpuMs: null,
        peakMemoryKb: null,
        truncated: false,
      };
    }

    const notes: string[] = [];
    let status: FinalStatus;
    if (guest.truncated) {
      status = "failed";
      notes.push("Output limit exceeded");
    } else if (guest.timedOut) {
      status = "timeout";
      notes.push("Time limit exceeded");
    } else if (guest.oom) {
      status = "memory_exceeded";
      notes.push("Memory limit exceeded");
    } else if (guest.exit === 0) {
      status = "completed";
    } else {
      status = "failed";
      if (guest.signal) notes.push(`Terminated by signal ${guest.signal}`);
    }
    return {
      status,
      stdout: Buffer.from(guest.stdout, "base64").toString("utf8"),
      stderr:
        Buffer.from(guest.stderr, "base64").toString("utf8") +
        notes.map((n) => `\n[microvm] ${n}\n`).join(""),
      exitCode: guest.exit,
      durationMs,
      startupMs,
      cpuMs: guest.cpuMs,
      peakMemoryKb: guest.peakKb,
      truncated: guest.truncated,
    };
  }

  /** Idempotent. Stops the machine if it is still running and removes its files. */
  async destroy(executionId: string): Promise<void> {
    if (!ID_PATTERN.test(executionId)) return;
    this.kill(executionId);
    await rm(this.dir(executionId), { recursive: true, force: true });
  }
}
