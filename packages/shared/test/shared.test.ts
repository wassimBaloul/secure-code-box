import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BoundedOutput,
  MAX_SOURCE_BYTES,
  Store,
  getProfile,
  submissionSchema,
  type EngineResult,
} from "../src/index";

const valid = { language: "python", engine: "mock", sourceCode: "print(1)" } as const;
const submission = () => submissionSchema.parse(valid);
const result: EngineResult = {
  status: "completed",
  stdout: "1\n",
  stderr: "",
  exitCode: 0,
  durationMs: 12,
  startupMs: 3,
  cpuMs: null,
  peakMemoryKb: null,
  truncated: false,
};

test("a valid submission gets the default profile", () => {
  assert.equal(submission().profile, "python-restricted");
});

test("client-supplied limits are rejected", () => {
  assert.equal(submissionSchema.safeParse({ ...valid, timeoutMs: 999999 }).success, false);
});

test("bad submissions are rejected", () => {
  for (const bad of [
    { ...valid, engine: "docker" },
    { ...valid, language: "bash" },
    { ...valid, profile: "__proto__" },
    { ...valid, sourceCode: "" },
    { ...valid, sourceCode: "a\0b" },
    { ...valid, sourceCode: "é".repeat(MAX_SOURCE_BYTES / 2 + 1) },
  ]) {
    assert.equal(submissionSchema.safeParse(bad).success, false);
  }
});

test("profiles cannot be modified at runtime", () => {
  const profile = getProfile("python-restricted")!;
  assert.throws(() => {
    (profile as { timeoutMs: number }).timeoutMs = 1_000_000;
  }, TypeError);
});

test("output is capped", () => {
  const out = new BoundedOutput(5);
  out.push(Buffer.from("abc"));
  assert.equal(out.truncated, false);
  out.push(Buffer.from("defgh"));
  out.push(Buffer.from("ijk"));
  assert.equal(out.toString(), "abcde");
  assert.equal(out.truncated, true);
});

test("queue is first in, first out, and a job is claimed once", () => {
  const store = new Store(":memory:");
  const a = store.enqueue("alice", submission());
  const b = store.enqueue("alice", submission());
  assert.equal(store.claimNext()?.id, a.id);
  assert.equal(store.claimNext()?.id, b.id);
  assert.equal(store.claimNext(), undefined);
  store.close();
});

test("a result is stored once and only its owner can read it", () => {
  const store = new Store(":memory:");
  const job = store.enqueue("alice", submission());
  assert.equal(store.finish(job.id, result), false, "not running yet");
  store.claimNext();
  assert.equal(store.finish(job.id, result), true);
  assert.equal(store.finish(job.id, result), false);
  assert.deepEqual(store.getResult(job.id, "alice"), result);
  assert.equal(store.getResult(job.id, "bob"), undefined);
  assert.equal(store.get(job.id, "bob"), undefined);
  assert.equal(store.list("bob").length, 0);
  store.close();
});

test("cancellation of queued and running jobs", () => {
  const store = new Store(":memory:");
  const running = store.enqueue("alice", submission());
  store.claimNext();
  const queued = store.enqueue("alice", submission());
  assert.equal(store.requestCancel(queued.id, "bob"), false);
  assert.equal(store.requestCancel(queued.id, "alice"), true);
  assert.equal(store.get(queued.id, "alice")?.status, "cancelled");
  assert.equal(store.requestCancel(running.id, "alice"), true);
  assert.equal(store.get(running.id, "alice")?.status, "running");
  assert.equal(store.isCancelRequested(running.id), true);
  store.close();
});

test("interrupted jobs are failed, not replayed", () => {
  const store = new Store(":memory:");
  const job = store.enqueue("alice", submission());
  store.claimNext();
  assert.deepEqual(store.failInterrupted(), [job.id]);
  assert.equal(store.get(job.id, "alice")?.status, "failed");
  assert.equal(store.claimNext(), undefined);
  store.close();
});
