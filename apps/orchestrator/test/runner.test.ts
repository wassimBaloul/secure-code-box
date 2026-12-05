import assert from "node:assert/strict";
import { test } from "node:test";
import { Store, submissionSchema, type ExecutionEngine } from "@securecodebox/shared";
import { MockEngine } from "../src/mock-engine";
import { processNext, recover } from "../src/runner";

const engines = { mock: new MockEngine() };
function enqueue(store: Store, sourceCode: string, engine = "mock") {
  return store.enqueue("alice", submissionSchema.parse({ language: "python", engine, sourceCode }));
}

test("a job is executed and its result stored", async () => {
  const store = new Store(":memory:");
  const job = enqueue(store, "print(1)\n# mock:sleep=10");
  assert.equal(await processNext(store, engines), true);
  assert.equal(store.get(job.id, "alice")?.status, "completed");
  assert.match(store.getResult(job.id, "alice")!.stdout, /Aucun code/);
  assert.equal(await processNext(store, engines), false);
});

test("flooded output is truncated and logged", async () => {
  const store = new Store(":memory:");
  const job = enqueue(store, "# mock:flood\n# mock:sleep=10");
  await processNext(store, engines);
  const result = store.getResult(job.id, "alice")!;
  assert.equal(result.truncated, true);
  assert.equal(Buffer.byteLength(result.stdout), 64 * 1024);
  assert.equal(store.listSecurityEvents("alice")[0]?.eventType, "output_truncated");
  assert.equal(store.listSecurityEvents("bob").length, 0);
});

test("a running job can be cancelled", async () => {
  const store = new Store(":memory:");
  const job = enqueue(store, "# mock:sleep=60000");
  const running = processNext(store, engines, { pollMs: 10 });
  setTimeout(() => store.requestCancel(job.id, "alice"), 30);
  await running;
  assert.equal(store.get(job.id, "alice")?.status, "cancelled");
});

test("the watchdog stops an engine that ignores the signal, then destroys it", async () => {
  const store = new Store(":memory:");
  const destroyed: string[] = [];
  const stuck: ExecutionEngine = {
    name: "mock",
    execute: () => new Promise(() => {}),
    destroy: async (id) => void destroyed.push(id),
  };
  const job = enqueue(store, "x");
  // The grace period is negative to shorten the 5 s profile timeout.
  await processNext(store, { mock: stuck }, { graceMs: -4950 });
  assert.equal(store.get(job.id, "alice")?.status, "timeout");
  assert.deepEqual(destroyed, [job.id]);
});

test("engine errors do not leak details, and cleanup failures are logged", async () => {
  const store = new Store(":memory:");
  const broken: ExecutionEngine = {
    name: "mock",
    execute: async () => {
      throw new Error("/secret/host/path");
    },
    destroy: async () => {
      throw new Error("busy");
    },
  };
  const job = enqueue(store, "x");
  await processNext(store, { mock: broken });
  assert.equal(store.getResult(job.id, "alice")?.stderr, "Engine error");
  const types = store.listSecurityEvents("alice").map((e) => e.eventType).sort();
  assert.deepEqual(types, ["cleanup_failed", "engine_error"]);
});

test("an unavailable engine fails the job without running anything", async () => {
  const store = new Store(":memory:");
  const job = enqueue(store, "x", "microvm");
  await processNext(store, engines);
  assert.equal(store.get(job.id, "alice")?.status, "failed");
});

test("recovery fails and cleans up interrupted jobs", async () => {
  const store = new Store(":memory:");
  const job = enqueue(store, "x");
  store.claimNext();
  assert.equal(await recover(store, engines), 1);
  assert.equal(store.get(job.id, "alice")?.status, "failed");
});
