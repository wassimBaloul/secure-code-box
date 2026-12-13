export const LANGUAGES = ["python"] as const;
export type Language = (typeof LANGUAGES)[number];

export const ENGINES = ["mock", "sandbox", "microvm"] as const;
export type EngineName = (typeof ENGINES)[number];

export type ExecutionStatus =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "timeout"
  | "memory_exceeded"
  | "cancelled";

export type FinalStatus = Exclude<ExecutionStatus, "queued" | "running">;

export interface Profile {
  name: string;
  language: Language;
  timeoutMs: number;
  memoryMb: number;
  cpus: number;
  maxProcesses: number;
  maxOutputBytes: number;
  maxTmpMb: number;
}

export interface Execution {
  id: string;
  ownerId: string;
  language: Language;
  engine: EngineName;
  profile: string;
  sourceCode: string;
  status: ExecutionStatus;
  cancelRequested: boolean;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
}

export interface EngineResult {
  status: FinalStatus;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  durationMs: number;
  startupMs: number | null;
  cpuMs: number | null;
  peakMemoryKb: number | null;
  truncated: boolean;
}

/** Common contract implemented by every isolation engine. */
export interface ExecutionEngine {
  readonly name: EngineName;
  /** Time that is not part of the profile time-out, for example the boot of a virtual machine. */
  readonly extraTimeMs?: number;
  execute(job: Execution, profile: Profile, signal: AbortSignal): Promise<EngineResult>;
  /** Must be idempotent: it is called after success, failure, timeout and cancellation. */
  destroy(executionId: string): Promise<void>;
}
