import {
  getProfile,
  type EngineName,
  type EngineResult,
  type Execution,
  type ExecutionEngine,
  type FinalStatus,
  type Store,
} from "@securecodebox/shared";

export type Engines = Partial<Record<EngineName, ExecutionEngine>>;

export interface RunnerOptions {
  pollMs?: number;
  /** Extra time given to an engine to enforce the timeout itself. */
  graceMs?: number;
  shutdown?: AbortSignal;
}

type AbortCause = "timeout" | "cancelled" | "shutdown";

function emptyResult(status: FinalStatus, stderr: string, durationMs: number): EngineResult {
  return {
    status,
    stdout: "",
    stderr,
    exitCode: null,
    durationMs,
    startupMs: null,
    cpuMs: null,
    peakMemoryKb: null,
    truncated: false,
  };
}

async function runJob(
  store: Store,
  job: Execution,
  engine: ExecutionEngine,
  options: RunnerOptions,
): Promise<EngineResult> {
  const profile = getProfile(job.profile);
  if (!profile) return emptyResult("failed", "Unknown profile", 0);

  const { pollMs = 200, graceMs = 1000, shutdown } = options;
  const controller = new AbortController();
  const abort = (cause: AbortCause) => controller.abort(cause);
  const started = Date.now();
  const watchdog = setTimeout(
    () => abort("timeout"),
    profile.timeoutMs + graceMs + (engine.extraTimeMs ?? 0),
  );
  const poll = setInterval(() => {
    if (store.isCancelRequested(job.id)) abort("cancelled");
  }, pollMs);
  const onShutdown = () => abort("shutdown");
  shutdown?.addEventListener("abort", onShutdown);

  try {
    if (store.isCancelRequested(job.id)) abort("cancelled");
    if (shutdown?.aborted) abort("shutdown");
    controller.signal.throwIfAborted();

    // The race protects the queue from an engine that ignores the signal.
    const aborted = new Promise<never>((_, reject) => {
      controller.signal.addEventListener("abort", () => reject(controller.signal.reason), {
        once: true,
      });
    });
    return await Promise.race([engine.execute(job, profile, controller.signal), aborted]);
  } catch (error) {
    const duration = Date.now() - started;
    const cause = controller.signal.aborted ? (controller.signal.reason as AbortCause) : undefined;
    if (cause === "timeout") return emptyResult("timeout", "Time limit exceeded", duration);
    if (cause === "cancelled") return emptyResult("cancelled", "Cancelled by the user", duration);
    if (cause === "shutdown") return emptyResult("failed", "Orchestrator stopped", duration);
    // Internal details stay in the orchestrator log, not in the user-visible result.
    console.error(`Engine error on ${job.id}:`, error);
    store.addSecurityEvent(job.id, "engine_error", "warning", "The engine failed");
    return emptyResult("failed", "Engine error", duration);
  } finally {
    clearTimeout(watchdog);
    clearInterval(poll);
    shutdown?.removeEventListener("abort", onShutdown);
  }
}

async function destroySafely(store: Store, engine: ExecutionEngine, id: string): Promise<void> {
  try {
    await engine.destroy(id);
  } catch (error) {
    console.error(`Cleanup failed for ${id}:`, error);
    store.addSecurityEvent(id, "cleanup_failed", "critical", "Environment cleanup failed");
  }
}

/** Processes the oldest queued job. Returns false when the queue is empty. */
export async function processNext(
  store: Store,
  engines: Engines,
  options: RunnerOptions = {},
): Promise<boolean> {
  const job = store.claimNext();
  if (!job) return false;

  const engine = engines[job.engine];
  if (!engine) {
    store.finish(job.id, emptyResult("failed", `Engine "${job.engine}" is not available`, 0));
    return true;
  }

  let result: EngineResult;
  try {
    result = await runJob(store, job, engine, options);
  } finally {
    await destroySafely(store, engine, job.id);
  }

  if (result.status === "timeout") {
    store.addSecurityEvent(job.id, "timeout", "warning", "Time limit exceeded");
  }
  if (result.status === "memory_exceeded") {
    store.addSecurityEvent(job.id, "memory_limit", "warning", "Memory limit exceeded");
  }
  if (result.truncated) {
    store.addSecurityEvent(job.id, "output_truncated", "info", "Output limit reached");
  }
  store.finish(job.id, result);
  return true;
}

/** Fails and cleans up the jobs left running by a previous crash. */
export async function recover(store: Store, engines: Engines): Promise<number> {
  const ids = store.failInterrupted();
  for (const id of ids) {
    store.addSecurityEvent(id, "interrupted", "warning", "Interrupted by an orchestrator restart");
    for (const engine of Object.values(engines)) await destroySafely(store, engine, id);
  }
  return ids.length;
}
