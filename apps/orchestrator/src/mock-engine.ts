import { setTimeout as sleep } from "node:timers/promises";
import {
  BoundedOutput,
  type EngineResult,
  type Execution,
  type ExecutionEngine,
  type Profile,
} from "@securecodebox/shared";

/**
 * Fake engine used to build and test the whole flow. It NEVER runs the
 * submitted code. Comments at the start of a line select the simulated behaviour:
 *   # mock:sleep=<ms>    # mock:fail    # mock:flood
 */
export class MockEngine implements ExecutionEngine {
  readonly name = "mock" as const;

  async execute(job: Execution, profile: Profile, signal: AbortSignal): Promise<EngineResult> {
    const started = Date.now();
    const delay = Number(/^# mock:sleep=(\d{1,7})/m.exec(job.sourceCode)?.[1] ?? 300);
    await sleep(delay, undefined, { signal });

    const out = new BoundedOutput(profile.maxOutputBytes);
    const failed = /^# mock:fail/m.test(job.sourceCode);
    out.push(Buffer.from("[mock] Aucun code n'a été exécuté.\n"));
    out.push(Buffer.from(`[mock] ${Buffer.byteLength(job.sourceCode)} octets reçus.\n`));
    if (/^# mock:flood/m.test(job.sourceCode)) {
      out.push(Buffer.alloc(profile.maxOutputBytes * 2, "x"));
    }

    return {
      status: failed ? "failed" : "completed",
      stdout: out.toString(),
      stderr: failed ? "[mock] Échec simulé.\n" : "",
      exitCode: failed ? 1 : 0,
      durationMs: Date.now() - started,
      startupMs: 0,
      cpuMs: null,
      peakMemoryKb: null,
      truncated: out.truncated,
    };
  }

  async destroy(): Promise<void> {}
}
