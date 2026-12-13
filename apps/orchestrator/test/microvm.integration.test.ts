// Boots real Firecracker machines. Needs root, /dev/kvm and the files made by
// engines/firecracker/setup.sh:
//   sudo env "PATH=$PATH" SCB_TEST_FC_DIR=$PWD/data/firecracker npm run test:integration:vm -w apps/orchestrator
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { getProfile, type Execution } from "@securecodebox/shared";
import { MicroVmEngine } from "../src/microvm-engine";

const dir = process.env.SCB_TEST_FC_DIR;
const enabled = Boolean(dir) && existsSync(join(dir ?? "", "rootfs.ext4")) && process.getuid?.() === 0;
const profile = { ...getProfile("python-restricted")!, timeoutMs: 3000 };

const engine = enabled
  ? new MicroVmEngine({
      firecrackerPath: join(dir!, "firecracker"),
      kernelPath: join(dir!, "vmlinux"),
      rootfsPath: join(dir!, "rootfs.ext4"),
      workRoot: mkdtempSync(join(tmpdir(), "scb-vm-")),
    })
  : undefined;

async function run(code: string) {
  const id = randomUUID();
  try {
    return await engine!.execute({ id, sourceCode: code } as Execution, profile, new AbortController().signal);
  } finally {
    await engine!.destroy(id);
  }
}

describe("Firecracker MicroVM", { skip: !enabled && "needs root and SCB_TEST_FC_DIR" }, () => {
  after(() => {
    const left = spawnSync("pgrep", ["-f", "vm.json"], { encoding: "utf8" });
    assert.equal(left.stdout.trim(), "", "no machine may survive");
  });

  test("boots, runs Python as an unprivileged user and measures startup", async () => {
    const r = await run('import os\nprint("hello", os.getuid())');
    assert.equal(r.status, "completed", r.stderr);
    assert.equal(r.stdout, "hello 65534\n");
    assert.ok(r.startupMs! > 0 && r.cpuMs !== null && r.peakMemoryKb! > 0);
    console.log(`  startup ${r.startupMs} ms, total ${r.durationMs} ms`);
  });
  test("an error is reported as a failure", async () => {
    const r = await run("raise SystemExit(3)");
    assert.equal(r.status, "failed");
    assert.equal(r.exitCode, 3);
  });
  test("an infinite loop is stopped by the time limit", async () => {
    const r = await run("while True: pass");
    assert.equal(r.status, "timeout");
  });
  test("there is no network", async () => {
    const r = await run(
      'import os, socket\nprint(sorted(os.listdir("/sys/class/net")))\ntry:\n  socket.create_connection(("1.1.1.1", 53), 1)\n  print("CONNECTED")\nexcept OSError:\n  print("blocked")',
    );
    assert.equal(r.stdout, "['lo']\nblocked\n");
  });
  test("the guest does not see the host", async () => {
    const r = await run('import os\nprint(os.path.exists("/home/wassim"), os.path.exists("/root/.ssh"))');
    assert.equal(r.stdout, "False False\n");
  });
  test("the root disk is read-only", async () => {
    const r = await run('try:\n  open("/etc/evil","w")\n  print("WRITTEN")\nexcept OSError:\n  print("read-only")');
    assert.equal(r.stdout, "read-only\n");
  });
  test("flooding the output is capped", async () => {
    const r = await run('while True: print("x" * 1000)');
    assert.equal(r.truncated, true);
    assert.ok(Buffer.byteLength(r.stdout) <= profile.maxOutputBytes);
  });
  test("memory exhaustion is stopped", async () => {
    const r = await run("x = bytearray(1024 * 1024 * 1024)\nprint(len(x))");
    assert.equal(r.status, "memory_exceeded", `${r.status} ${r.stderr}`);
  });
  test("a fork bomb stays inside the machine", async () => {
    const r = await run("import os\nwhile True:\n  try: os.fork()\n  except OSError: pass");
    assert.ok(["timeout", "failed"].includes(r.status), r.status);
  });
});
