// Runs real code in a real jail. Needs root and nsjail:
//   sudo env "PATH=$PATH" SCB_TEST_NSJAIL=$(which nsjail) npm run test:integration -w apps/orchestrator
// Set SCB_NSJAIL_CGROUPS=0 on a host without cgroups v2 (the limit tests are then skipped).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { getProfile, type Execution } from "@securecodebox/shared";
import { SandboxEngine } from "../src/sandbox-engine";

const nsjail = process.env.SCB_TEST_NSJAIL;
const enabled = Boolean(nsjail) && process.getuid?.() === 0;
const cgroups = process.env.SCB_NSJAIL_CGROUPS !== "0";
const root = mkdtempSync(join(tmpdir(), "scb-"));
const profile = { ...getProfile("python-restricted")!, timeoutMs: 2000 };

const engine = enabled
  ? new SandboxEngine({
      nsjailPath: nsjail!,
      workRoot: root,
      seccompPolicy: fileURLToPath(new URL("../../../engines/nsjail/seccomp.policy", import.meta.url)),
      pythonPath: process.env.SCB_PYTHON_PATH,
      cgroups,
    })
  : undefined;

async function run(code: string) {
  const id = randomUUID();
  const job = { id, sourceCode: code } as Execution;
  try {
    return await engine!.execute(job, profile, new AbortController().signal);
  } finally {
    await engine!.destroy(id);
  }
}

describe("nsjail sandbox", { skip: !enabled && "needs root and SCB_TEST_NSJAIL" }, () => {
  after(() => {
    const left = spawnSync("pgrep", ["-f", "/work/main.py"], { encoding: "utf8" });
    assert.equal(left.stdout.trim(), "", "no process may survive");
  });

  test("runs Python and drops privileges", async () => {
    const r = await run('import os\nprint("hello", os.getuid())');
    assert.equal(r.status, "completed");
    assert.equal(r.stdout, "hello 65534\n");
  });

  test("an error is reported as a failure", async () => {
    const r = await run("raise SystemExit(3)");
    assert.equal(r.status, "failed");
    assert.equal(r.exitCode, 3);
  });

  test("an infinite loop is stopped by the time limit", async () => {
    const r = await run("while True: pass");
    assert.equal(r.status, "timeout");
    assert.ok(r.durationMs < profile.timeoutMs + 2500, `took ${r.durationMs} ms`);
  });

  test("the network is unreachable", async () => {
    const r = await run(
      'import socket\ntry:\n  socket.create_connection(("1.1.1.1", 53), 1)\n  print("CONNECTED")\nexcept OSError as e:\n  print("blocked")',
    );
    assert.equal(r.stdout, "blocked\n");
  });

  test("host files are not visible", async () => {
    const r = await run(
      'import os\nprint(os.path.exists("/etc/passwd"), os.path.exists("/home"), os.path.exists("/root"))',
    );
    assert.equal(r.stdout, "False False False\n");
  });

  test("the source directory is read-only", async () => {
    const r = await run(
      'try:\n  open("/work/evil","w")\n  print("WRITTEN")\nexcept OSError:\n  print("read-only")',
    );
    assert.equal(r.stdout, "read-only\n");
  });

  test("a forbidden system call kills the program", async () => {
    const r = await run("import ctypes\nctypes.CDLL(None).mount(None, None, None, 0, None)\nprint('ESCAPED')");
    assert.equal(r.status, "failed");
    assert.doesNotMatch(r.stdout, /ESCAPED/);
    assert.match(r.stderr, /seccomp/);
  });

  test("flooding the output is capped", async () => {
    const r = await run('while True: print("x" * 1000)');
    assert.equal(r.truncated, true);
    assert.ok(Buffer.byteLength(r.stdout) <= profile.maxOutputBytes);
  });

  test("the temporary disk is limited", async () => {
    const r = await run(
      'try:\n  open("/tmp/big","wb").write(b"x" * (64 * 1024 * 1024))\n  print("FILLED")\nexcept OSError:\n  print("full")',
    );
    assert.doesNotMatch(r.stdout, /FILLED/);
  });

  test("memory exhaustion is stopped", { skip: !cgroups && "needs cgroups" }, async () => {
    const r = await run("x = bytearray(1024 * 1024 * 1024)\nprint(len(x))");
    assert.equal(r.status, "memory_exceeded");
  });

  test("a fork bomb is contained", { skip: !cgroups && "needs cgroups" }, async () => {
    const r = await run("import os\nwhile True:\n  try: os.fork()\n  except OSError: pass");
    assert.ok(["timeout", "failed"].includes(r.status));
  });
});
