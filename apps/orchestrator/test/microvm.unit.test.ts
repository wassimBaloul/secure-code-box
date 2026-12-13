import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { describe, test } from "node:test";
import { getProfile, type Execution } from "@securecodebox/shared";
import {
  GUEST_OVERHEAD_MB,
  MicroVmEngine,
  SerialParser,
  buildVmConfig,
  encodeCodeDrive,
} from "../src/microvm-engine";

const profile = { ...getProfile("python-restricted")!, timeoutMs: 1500 };
const options = { firecrackerPath: "fc", kernelPath: "/k", rootfsPath: "/r", workRoot: "/w" };

test("the code drive has a header, the code and sector padding", () => {
  const drive = encodeCodeDrive("print('é')", profile);
  assert.equal(drive.length % 512, 0);
  const text = drive.toString("utf8");
  assert.match(text, /^SCB1 \d+ 1500 65536 32\n/);
  assert.ok(text.includes("print('é')"));
});

test("the machine has no network and a read-only root disk", () => {
  const config = buildVmConfig(profile, options, "/c.img") as any;
  assert.equal(config["network-interfaces"], undefined);
  assert.equal(config.drives[0].is_read_only, true);
  assert.equal(config.drives[1].is_read_only, true);
  assert.equal(config["machine-config"].mem_size_mib, 128 + GUEST_OVERHEAD_MB);
  assert.equal(config["machine-config"].vcpu_count, 1);
});

describe("serial parser", () => {
  const frame = (obj: object) => {
    const payload = Buffer.from(JSON.stringify(obj)).toString("base64");
    return `SCB-READY\r\nSCB-DATA ${payload}\r\nSCB-END\r\n`;
  };
  test("reads a result split into arbitrary chunks, ignoring kernel noise", () => {
    const parser = new SerialParser(100000);
    const bytes = Buffer.from("[ 0.1] boot\r\n" + frame({ exit: 0 }));
    for (let i = 0; i < bytes.length; i += 7) parser.push(bytes.subarray(i, i + 7));
    assert.equal(parser.ready, true);
    assert.deepEqual(parser.result(), { exit: 0 });
  });
  test("only the first result counts", () => {
    const parser = new SerialParser(100000);
    parser.push(Buffer.from(frame({ exit: 0 }) + frame({ exit: 99 })));
    assert.deepEqual(parser.result(), { exit: 0 });
  });
  test("a payload over the cap is refused", () => {
    const parser = new SerialParser(1000);
    parser.push(Buffer.from("SCB-DATA " + "A".repeat(2000) + "\nSCB-END\n"));
    assert.equal(parser.result(), undefined);
    const noNewline = new SerialParser(1000);
    noNewline.push(Buffer.from("x".repeat(6000)));
    assert.equal(noNewline.overflow, true);
  });
});

// The real guest agent runs on the host, behind a stand-in for Firecracker: it checks
// the whole protocol except the virtual machine itself.
describe("engine with a stand-in VMM", () => {
  const engine = new MicroVmEngine({
    ...options,
    firecrackerPath: fileURLToPath(new URL("./fixtures/fake-firecracker.py", import.meta.url)),
    workRoot: mkdtempSync(join(tmpdir(), "scb-fc-")),
  });
  const run = async (code: string) => {
    const id = randomUUID();
    try {
      return await engine.execute({ id, sourceCode: code } as Execution, profile, new AbortController().signal);
    } finally {
      await engine.destroy(id);
    }
  };

  test("hello world", async () => {
    const r = await run('print("hello")');
    assert.equal(r.status, "completed");
    assert.equal(r.stdout, "hello\n");
    assert.ok(r.startupMs !== null && r.startupMs >= 150);
    assert.ok(r.durationMs < 5000, "the engine must not wait for the machine to stop");
  });
  test("exit code and stderr", async () => {
    const r = await run('import sys\nsys.stderr.write("boom")\nsys.exit(3)');
    assert.equal(r.status, "failed");
    assert.equal(r.exitCode, 3);
    assert.match(r.stderr, /boom/);
  });
  test("time limit is enforced by the agent", async () => {
    const r = await run("while True: pass");
    assert.equal(r.status, "timeout");
  });
  test("output flood is capped", async () => {
    const r = await run('while True: print("x" * 1000)');
    assert.equal(r.truncated, true);
    assert.ok(Buffer.byteLength(r.stdout) <= profile.maxOutputBytes);
  });
  test("output cannot forge a protocol line", async () => {
    const r = await run('print("SCB-DATA AAAA")\nprint("SCB-END")');
    assert.equal(r.status, "completed");
    assert.equal(r.stdout, "SCB-DATA AAAA\nSCB-END\n");
  });
  test("a leftover background process does not block the result", async () => {
    const r = await run('import subprocess\nsubprocess.Popen(["sleep","60"])\nprint("done")');
    assert.equal(r.status, "completed");
    assert.equal(spawnSync("pgrep", ["-f", "sleep 60"]).status, 1, "no process may survive");
  });
  test("a machine that gives no result is a failure, without host details", async () => {
    const broken = new MicroVmEngine({ ...options, firecrackerPath: "/bin/true", workRoot: tmpdir() });
    const id = randomUUID();
    const r = await broken.execute({ id, sourceCode: "x" } as Execution, profile, new AbortController().signal);
    await broken.destroy(id);
    assert.equal(r.status, "failed");
    assert.doesNotMatch(r.stderr, /\/tmp|\/bin/);
  });
});
